import { WELCOME_MESSAGE } from "./messages.js";

const env = (key: string, fallback = "") => process.env[key] ?? fallback;
const list = (value: string) =>
  value.split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  SLACK_BOT_TOKEN: env("SLACK_BOT_TOKEN"),
  DATABASE_URL: env("DATABASE_URL"),
  BOT_ENABLED: env("BOT_ENABLED", "true").toLowerCase() === "true",
  BATCH_SIZE: Number(env("BATCH_SIZE") || "1000"),
  CHANNEL_PREFIX: env("CHANNEL_PREFIX", "welcome"),
  WELCOME_MESSAGE,
  PIN_WELCOME_MESSAGE: env("PIN_WELCOME_MESSAGE", "true").toLowerCase() === "true",
  // 0 disables removal. Sweeps run from the Vercel cron in vercel.json.
  REMOVAL_AFTER_DAYS: Number(env("REMOVAL_AFTER_DAYS") || "0"),
  DEFAULT_CHANNELS: list(
    env(
      "DEFAULT_CHANNELS",
      "C0EA9S0A0,C6C026NHJ,C01504DCLVD,C0266FRGT,C05B6DBN802,C01AS1YEM8A,C078Q8PBD4G,C0266FRGV",
    ),
  ),
  OPTIN_CHANNELS: { C0710J7F4U9: "Would you like to join this channel?" } as Record<string, string>,
  OPTIN_PROMPT_CHANNEL: env("OPTIN_PROMPT_CHANNEL", "C0EA9S0A0"),
  WELCOME_COMMITTEE_CHANNEL: env("WELCOME_COMMITTEE_CHANNEL"),
  LOG_CHANNEL: env("LOG_CHANNEL"),
  WELCOME_CHANNEL_MEMBERS: list(env("WELCOME_CHANNEL_MEMBERS")),
  WELCOME_CHANNEL_GROUPS: list(env("WELCOME_CHANNEL_GROUPS")),
};

export function channelName(number: number): string {
  return number === 1 ? config.CHANNEL_PREFIX : `${config.CHANNEL_PREFIX}-${number - 1}`;
}

export function isWelcomeChannelName(name: string): boolean {
  return name === config.CHANNEL_PREFIX || name.startsWith(`${config.CHANNEL_PREFIX}-`);
}
