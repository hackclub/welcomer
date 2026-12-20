import { App } from "@slack/bolt";
import { VercelReceiver } from "@vercel/slack-bolt";
import { config } from "./config.js";
import { channelManager, log, state } from "./services.js";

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
  if (channelId !== config.WELCOME_CHANNEL_ID) return;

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
