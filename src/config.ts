const env = (key: string, fallback = "") => process.env[key] ?? fallback;
const list = (value: string) =>
  value.split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  SLACK_BOT_TOKEN: env("SLACK_BOT_TOKEN"),
  DATABASE_URL: env("DATABASE_URL"),
  BOT_ENABLED: env("BOT_ENABLED", "true").toLowerCase() === "true",
  WELCOME_CHANNEL_ID: env("WELCOME_CHANNEL_ID"),
  DEFAULT_CHANNELS: list(
    env(
      "DEFAULT_CHANNELS",
      "C0EA9S0A0,C6C026NHJ,C01504DCLVD,C0266FRGT,C05B6DBN802,C01AS1YEM8A,C078Q8PBD4G,C0266FRGV",
    ),
  ),
  LOG_CHANNEL: env("LOG_CHANNEL"),
};
