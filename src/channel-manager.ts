import type { WebClient } from "@slack/web-api";
import { channelName, config } from "./config.js";
import type { Logger } from "./logger.js";
import { slackFailure, sleep } from "./slack-errors.js";
import type { BotState, PgState } from "./state.js";

type InviteResult = true | false | "guest";

export class ChannelManager {
  constructor(
    private client: WebClient,
    private state: PgState,
    private log: Logger,
  ) {}

  async addUserToDefaultChannels(userId: string): Promise<void> {
    let added = 0;
    for (const channelId of config.DEFAULT_CHANNELS) {
      const result = await this.inviteUser(channelId, userId);
      if (result && result !== "guest") added++;
    }
    if (added) await this.log.info(`Added ${userId} to ${added} default channels`);
  }

  async sendOptinPrompts(userId: string): Promise<void> {
    for (const [channelId, message] of Object.entries(config.OPTIN_CHANNELS)) {
      try {
        await this.client.chat.postEphemeral({
          channel: config.OPTIN_PROMPT_CHANNEL,
          user: userId,
          text: message,
          blocks: [
            {
              type: "section",
              text: { type: "mrkdwn", text: `*${message}*\n\nJoin <#${channelId}>?` },
            },
            {
              type: "actions",
              elements: [
                {
                  type: "button",
                  text: { type: "plain_text", text: "Yes, join!" },
                  style: "primary",
                  action_id: "optin_join",
                  value: channelId,
                },
                {
                  type: "button",
                  text: { type: "plain_text", text: "No thanks" },
                  action_id: "optin_decline",
                  value: channelId,
                },
              ],
            },
          ],
        });
      } catch (e) {
        await this.log.error(`Failed to send opt-in prompt: ${slackFailure(e)?.error ?? e}`);
      }
    }
  }

  async processPromotedGuest(userId: string): Promise<boolean> {
    if (!(await this.state.isPendingGuest(userId))) return false;
    await this.state.removePendingGuest(userId);
    return this.addUserToWelcomeChannel(userId);
  }

  async addUserToWelcomeChannel(userId: string): Promise<boolean> {
    // atomic claim, so concurrent team_join and member_joined_channel events
    // (or Slack retries) can't both process the same user
    if (!(await this.state.claimUser(userId))) return true;

    await this.addUserToDefaultChannels(userId);
    await this.sendOptinPrompts(userId);

    const current = await this.state.withChannelLock(() => this.pickWelcomeChannel());
    if (!current.currentChannelId) return false;
    const channelId = current.currentChannelId;

    const result = await this.inviteUser(channelId, userId);

    if (result === "guest") {
      await this.log.info("Guest user will be added to welcome channel after promotion");
      return true;
    }

    if (result) {
      const count = await this.state.incrementCount();
      if (config.REMOVAL_AFTER_DAYS > 0) {
        await this.state.recordUserAdded(userId, channelId, Date.now() / 1000);
      }
      await this.sendUserWelcome(channelId, userId);
      await this.log.info(
        `Welcomed ${userId} to channel ${current.currentChannelNumber} (${count}/${config.BATCH_SIZE})`,
      );
    } else {
      await this.log.error(`Failed to invite ${userId} to welcome channel`);
    }

    return result !== false;
  }

  private async pickWelcomeChannel(): Promise<BotState> {
    let current = await this.state.getState();

    if (!current.currentChannelId) {
      current = await this.createOrGetChannel(current);
      if (!current.currentChannelId) {
        await this.log.error("Failed to create or find welcome channel");
        return current;
      }
    }

    if (current.currentCount >= config.BATCH_SIZE) {
      await this.log.info(
        `Rotating to new channel (batch full: ${current.currentCount}/${config.BATCH_SIZE})`,
      );
      current = await this.rotateToNextChannel(current);
      if (!current.currentChannelId) {
        await this.log.error("Failed to create rotated welcome channel");
      }
    }
    return current;
  }

  async removeExpiredUsers(): Promise<number> {
    if (config.REMOVAL_AFTER_DAYS <= 0) return 0;

    const cutoff = Date.now() / 1000 - config.REMOVAL_AFTER_DAYS * 86400;
    const expired = await this.state.getExpiredUsers(cutoff);
    if (expired.length === 0) return 0;

    const { protectedIds, resolved } = await this.protectedUserIds();
    if (!resolved) {
      await this.log.warn("Skipping removal sweep: could not resolve protected group membership");
      return 0;
    }

    let removed = 0;
    for (const [userId, channelId] of expired) {
      if (protectedIds.has(userId)) {
        await this.state.removeTrackedUser(userId);
        continue;
      }
      if (await this.kickUser(channelId, userId)) {
        await this.state.removeTrackedUser(userId);
        removed++;
      }
    }

    if (removed) await this.log.info(`Removed ${removed} expired user(s) from welcome channel(s)`);
    return removed;
  }

  private async protectedUserIds(): Promise<{ protectedIds: Set<string>; resolved: boolean }> {
    const protectedIds = new Set(config.WELCOME_CHANNEL_MEMBERS);
    let resolved = true;
    for (const groupId of config.WELCOME_CHANNEL_GROUPS) {
      try {
        const res = await this.client.usergroups.users.list({ usergroup: groupId });
        for (const u of res.users ?? []) protectedIds.add(u);
      } catch (e) {
        resolved = false;
        await this.log.warn(
          `Failed to resolve protected group ${groupId}: ${slackFailure(e)?.error ?? e}`,
        );
      }
    }
    return { protectedIds, resolved };
  }

  private async kickUser(channelId: string, userId: string): Promise<boolean> {
    if (!channelId) return true;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.client.conversations.kick({ channel: channelId, user: userId });
        await this.log.info(`Removed expired user ${userId} from ${channelId}`);
        return true;
      } catch (e) {
        const f = slackFailure(e);
        if (!f) throw e;

        if (["not_in_channel", "user_not_in_channel", "user_not_found", "channel_not_found"].includes(f.error)) {
          return true;
        }
        if (f.error === "ratelimited") {
          const wait = f.retryAfter ?? 2 ** attempt;
          await this.log.warn(`Rate limited removing user, waiting ${wait}s`);
          await sleep(wait * 1000);
          continue;
        }
        if (["cant_kick_self", "cant_kick_from_general", "restricted_action"].includes(f.error)) {
          await this.log.warn(`Cannot remove user ${userId} from ${channelId}: ${f.error}`);
          return true;
        }
        await this.log.error(`Failed to remove user ${userId} from ${channelId}: ${f.error}`);
        return false;
      }
    }
    await this.log.error(`Failed to remove user ${userId} from ${channelId} after max retries`);
    return false;
  }

  private async createOrGetChannel(state: BotState): Promise<BotState> {
    const name = channelName(state.currentChannelNumber);
    try {
      const res = await this.client.conversations.create({ name, is_private: true });
      const channelId = res.channel!.id!;
      state.currentChannelId = channelId;
      state.currentCount = 0;
      await this.state.saveState(state);
      await this.postWelcomeMessage(channelId);
      await this.addDefaultMembers(channelId);
      await this.log.info(`Created new channel: ${name}`);
    } catch (e) {
      const f = slackFailure(e);
      if (!f) throw e;
      if (f.error === "name_taken") {
        state = await this.findExistingChannel(state, name);
        if (!state.currentChannelId) {
          await this.log.error(`Channel ${name} exists but couldn't be found`);
        }
      } else {
        await this.log.error(`Failed to create channel: ${f.error}`);
      }
    }
    return state;
  }

  private async findExistingChannel(state: BotState, name: string): Promise<BotState> {
    try {
      let cursor: string | undefined;
      do {
        let page: Awaited<ReturnType<WebClient["conversations"]["list"]>> | undefined;
        for (let attempt = 0; attempt < 3 && !page; attempt++) {
          try {
            page = await this.client.conversations.list({
              types: "private_channel",
              exclude_archived: false,
              limit: 200,
              cursor,
            });
          } catch (e) {
            const f = slackFailure(e);
            if (f?.error !== "ratelimited") throw e;
            const wait = f.retryAfter ?? 5;
            await this.log.warn(`Rate limited, waiting ${wait}s`);
            await sleep(wait * 1000);
          }
        }
        if (!page) {
          await this.log.error("Failed to list channels after retries");
          return state;
        }

        for (const channel of page.channels ?? []) {
          if (channel.name !== name) continue;
          const channelId = channel.id!;

          if (channel.is_archived) {
            await this.log.info(`Channel ${name} is archived, unarchiving...`);
            try {
              await this.client.conversations.unarchive({ channel: channelId });
            } catch (e) {
              await this.log.error(`Failed to unarchive: ${slackFailure(e)?.error ?? e}`);
              return state;
            }
          }

          await this.ensureBotInChannel(channelId);
          state.currentChannelId = channelId;
          const info = await this.client.conversations.info({
            channel: channelId,
            include_num_members: true,
          });
          state.currentCount = Math.max(0, (info.channel?.num_members ?? 1) - 1);
          await this.state.saveState(state);
          await this.log.info(`Found existing channel ${name} with ${state.currentCount} members`);
          return state;
        }

        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
    } catch (e) {
      const f = slackFailure(e);
      if (!f) throw e;
      await this.log.error(`Failed to find channel: ${f.error}`);
    }
    return state;
  }

  private async rotateToNextChannel(state: BotState): Promise<BotState> {
    state.currentChannelNumber += 1;
    state.currentChannelId = null;
    state.currentCount = 0;
    return this.createOrGetChannel(state);
  }

  private async ensureBotInChannel(channelId: string): Promise<boolean> {
    try {
      await this.client.conversations.join({ channel: channelId });
      return true;
    } catch (e) {
      const f = slackFailure(e);
      if (!f) throw e;
      if (["already_in_channel", "method_not_supported_for_channel_type"].includes(f.error)) {
        return true;
      }
      await this.log.error(`Bot failed to join channel ${channelId}: ${f.error}`);
      return false;
    }
  }

  async inviteUser(channelId: string, userId: string): Promise<InviteResult> {
    if (!(await this.ensureBotInChannel(channelId))) return false;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.client.conversations.invite({ channel: channelId, users: userId });
        return true;
      } catch (e) {
        const f = slackFailure(e);
        if (!f) throw e;

        if (f.error === "already_in_channel") return true;
        if (f.error === "ratelimited") {
          const wait = f.retryAfter ?? 2 ** attempt;
          await this.log.warn(`Rate limited, waiting ${wait}s`);
          await sleep(wait * 1000);
          continue;
        }
        if (f.error === "user_is_restricted" || f.error === "user_is_ultra_restricted") {
          await this.log.info(`Skipping guest user for channel ${channelId}`);
          return "guest";
        }
        if (["cant_invite_self", "user_not_found", "method_not_supported_for_channel_type"].includes(f.error)) {
          await this.log.info(`Skipping user (${f.error})`);
          return true;
        }
        await this.log.error(`Failed to invite user: ${f.error}`);
        return false;
      }
    }
    await this.log.error("Failed to invite user after max retries");
    return false;
  }

  private async sendUserWelcome(channelId: string, userId: string): Promise<void> {
    try {
      await this.client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text: config.WELCOME_MESSAGE,
      });
    } catch (e) {
      await this.log.error(`Failed to send welcome message: ${slackFailure(e)?.error ?? e}`);
    }
  }

  private async addDefaultMembers(channelId: string): Promise<void> {
    const invite = async (userId: string, label: string) => {
      try {
        await this.client.conversations.invite({ channel: channelId, users: userId });
      } catch (e) {
        const f = slackFailure(e);
        if (f?.error !== "already_in_channel") {
          await this.log.warn(`Failed to add ${label} ${userId}: ${f?.error ?? e}`);
        }
      }
    };

    for (const userId of config.WELCOME_CHANNEL_MEMBERS) await invite(userId, "member");

    for (const groupId of config.WELCOME_CHANNEL_GROUPS) {
      try {
        const res = await this.client.usergroups.users.list({ usergroup: groupId });
        for (const userId of res.users ?? []) await invite(userId, "group member");
      } catch (e) {
        await this.log.warn(`Failed to get group ${groupId} members: ${slackFailure(e)?.error ?? e}`);
      }
    }
  }

  private async postWelcomeMessage(channelId: string): Promise<void> {
    try {
      // chat.postEphemeral requires `user`, so this call always fails with
      // invalid_arguments; kept as-is from the Python version
      const res = await this.client.chat.postEphemeral({
        channel: channelId,
        text: config.WELCOME_MESSAGE,
        unfurl_links: false,
      } as never);
      const ts = (res as { ts?: string }).ts;
      if (config.PIN_WELCOME_MESSAGE && ts) {
        try {
          await this.client.pins.add({ channel: channelId, timestamp: ts });
        } catch (e) {
          await this.log.warn(`Failed to pin message: ${slackFailure(e)?.error ?? e}`);
        }
      }
    } catch (e) {
      await this.log.error(`Failed to post welcome message: ${slackFailure(e)?.error ?? e}`);
    }
  }
}
