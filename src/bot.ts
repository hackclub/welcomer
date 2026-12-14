import { App } from "@slack/bolt";
import { VercelReceiver } from "@vercel/slack-bolt";
import { config, isWelcomeChannelName } from "./config.js";
import { channelManager, client, log, state } from "./services.js";

export const receiver = new VercelReceiver();
const app = new App({
  receiver,
  token: config.SLACK_BOT_TOKEN,
  clientOptions: { rejectRateLimitedCalls: true, retryConfig: { retries: 0 } },
  deferInitialization: true,
});

app.event("team_join", async ({ event }) => {
  if (!config.BOT_ENABLED) return;

  const user = event.user as {
    id?: string;
    is_bot?: boolean;
    is_restricted?: boolean;
    is_ultra_restricted?: boolean;
  };
  if (!user?.id || user.is_bot) return;

  // guests are welcomed once they are promoted to full members
  if (user.is_restricted || user.is_ultra_restricted) {
    await state.addPendingGuest(user.id);
    return;
  }
  try {
    await channelManager.addUserToWelcomeChannel(user.id);
  } catch (e) {
    await log.exception("Error processing team_join", e);
  }
});

app.event("member_joined_channel", async ({ event }) => {
  if (!config.BOT_ENABLED) return;

  const userId = event.user;
  const channelId = event.channel;
  if (!userId || !channelId) return;

  const current = await state.getState();
  let isWelcomeChannel = channelId === current.currentChannelId;

  if (!isWelcomeChannel) {
    try {
      const info = await client.conversations.info({ channel: channelId });
      isWelcomeChannel = isWelcomeChannelName(info.channel?.name ?? "");
    } catch {
      // treat lookup failures as "not a welcome channel"
    }
  }
  if (!isWelcomeChannel) return;

  if (!(await state.isUserProcessed(userId))) {
    try {
      await channelManager.addUserToWelcomeChannel(userId);
    } catch (e) {
      await log.exception("Failed to process new user from channel join", e);
    }
  }
});

app.event("user_change", async ({ event }) => {
  if (!config.BOT_ENABLED) return;

  const user = event.user as {
    id?: string;
    is_restricted?: boolean;
    is_ultra_restricted?: boolean;
  };
  if (!user?.id) return;

  if (!user.is_restricted && !user.is_ultra_restricted && (await state.isPendingGuest(user.id))) {
    try {
      await channelManager.processPromotedGuest(user.id);
    } catch (e) {
      await log.exception("Failed to process promoted guest", e);
    }
  }
});

app.action("optin_join", async ({ ack, body, action }) => {
  await ack();
  const userId = body.user.id;
  const channelId = (action as { value?: string }).value ?? "";
  const where = (body as { channel?: { id?: string } }).channel?.id ?? "";

  const ok = await channelManager.inviteUser(channelId, userId);
  await client.chat.postEphemeral({
    channel: where,
    user: userId,
    text: ok
      ? `You've been added to <#${channelId}>!`
      : `Couldn't add you to <#${channelId}>. Try joining manually.`,
  });
});

app.action("optin_decline", async ({ ack, body }) => {
  await ack();
  await client.chat.postEphemeral({
    channel: (body as { channel?: { id?: string } }).channel?.id ?? "",
    user: body.user.id,
    text: "No problem! You can always join later.",
  });
});

app.command("/helpme", async ({ ack, command }) => {
  await ack();
  await log.info(`Received /helpme command from ${command.user_id}`);

  if (!config.WELCOME_COMMITTEE_CHANNEL) {
    await client.chat.postEphemeral({
      channel: command.channel_id,
      user: command.user_id,
      text: "Help requests aren't configured yet. Ask in a public channel!",
    });
    return;
  }

  await client.chat.postEphemeral({
    channel: command.channel_id,
    user: command.user_id,
    text: "Need help?",
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: ":wave: *Need help getting started?*\n\nClick below and someone from our welcome committee will reach out!",
        },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Ask for Help" },
            style: "primary",
            action_id: "request_help",
          },
        ],
      },
    ],
  });
});

app.action("request_help", async ({ ack, body }) => {
  await ack();
  const userId = body.user.id;
  const where = (body as { channel?: { id?: string } }).channel?.id ?? "";

  if (!config.WELCOME_COMMITTEE_CHANNEL) return;

  try {
    await client.chat.postMessage({
      channel: config.WELCOME_COMMITTEE_CHANNEL,
      text: `<@${userId}> needs help!`,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `:raising_hand: <@${userId}> is looking for help!\n\nCan someone DM them?`,
          },
        },
      ],
    });
    await client.chat.postEphemeral({
      channel: where,
      user: userId,
      text: ":white_check_mark: Request sent! Someone will DM you soon.",
    });
    await log.info(`Help request sent for user ${userId}`);
  } catch (e) {
    await log.error(`Failed to send help request: ${e instanceof Error ? e.message : e}`);
    await client.chat.postEphemeral({
      channel: where,
      user: userId,
      text: "Something went wrong. Try again or ask in a public channel.",
    });
  }
});
