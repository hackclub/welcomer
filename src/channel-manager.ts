import type { WebClient } from "@slack/web-api";
import { config } from "./config.js";
import type { Logger } from "./logger.js";
import { slackFailure, sleep } from "./slack-errors.js";
import type { PgState } from "./state.js";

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

    const channelId = config.WELCOME_CHANNEL_ID;
    if (!channelId) {
      await this.log.error("WELCOME_CHANNEL_ID is not configured");
      return false;
    }

    const result = await this.inviteUser(channelId, userId);

    if (result === "guest") {
      await this.log.info("Guest user will be added to welcome channel after promotion");
      return true;
    }

    if (result) {
      await this.log.info(`Welcomed ${userId} to channel ${channelId}`);
    } else {
      await this.log.error(`Failed to invite ${userId} to welcome channel`);
    }

    return result !== false;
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
}
