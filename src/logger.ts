import type { WebClient } from "@slack/web-api";
import { config } from "./config.js";

type Level = "info" | "warn" | "error";

const SKIP = /Rate limited, waiting/;
const EMOJI: Record<Level, string> = {
  info: ":information_source:",
  warn: ":warning:",
  error: ":x:",
};

// Mirrors log lines to LOG_CHANNEL, so callers must await it inside the
// request lifecycle (the function may freeze once the handler resolves).
export function createLogger(client: WebClient) {
  async function log(level: Level, message: string): Promise<void> {
    const upper = level.toUpperCase();
    console[level === "warn" ? "warn" : level === "error" ? "error" : "log"](`${upper} ${message}`);
    if (!config.LOG_CHANNEL) return;
    if (level === "info" && SKIP.test(message)) return;
    try {
      await client.chat.postMessage({
        channel: config.LOG_CHANNEL,
        text: `${EMOJI[level]} \`${upper}\` ${message}`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `${EMOJI[level]} *${upper}*\n\`\`\`${message}\`\`\``,
            },
          },
        ],
      });
    } catch {
      // logging must never break event handling
    }
  }

  return {
    info: (m: string) => log("info", m),
    warn: (m: string) => log("warn", m),
    error: (m: string) => log("error", m),
    exception: (m: string, e: unknown) =>
      log("error", `${m}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`),
  };
}

export type Logger = ReturnType<typeof createLogger>;
