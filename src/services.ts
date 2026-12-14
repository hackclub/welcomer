import { WebClient } from "@slack/web-api";
import { ChannelManager } from "./channel-manager.js";
import { config } from "./config.js";
import { createLogger } from "./logger.js";
import { createState } from "./state.js";

export const client = new WebClient(config.SLACK_BOT_TOKEN, {
  rejectRateLimitedCalls: true,
  retryConfig: { retries: 0 },
});
export const log = createLogger(client);
export const state = createState();
export const channelManager = new ChannelManager(client, state, log);
