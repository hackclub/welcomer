# Welcome Bot

Assigns new Slack members to welcome channels in rolling batches.

## What it does

- Adds new users to `welcome-1`, `welcome-2`, etc.
- Rotates to next channel when batch size (default 500) is hit
- Posts & pins a welcome message in each channel
- Handles MCG/SCG guests - adds them after they're promoted
- `/helpme` command to ping the welcome committee

## Setup

### 1. Create a Slack App

Go to [api.slack.com/apps](https://api.slack.com/apps) → Create New App → From scratch

### 2. Add Bot Scopes

OAuth & Permissions → Bot Token Scopes:

- `channels:manage`
- `channels:read`
- `channels:join`
- `chat:write`
- `pins:write`
- `commands`
- `users:read`

### 3. Request URLs

Socket Mode stays off. Point Event Subscriptions, Interactivity and the slash command at `https://eps-welcomer-bot.hackclub.dev/api/slack/events`.

### 4. Subscribe to Events

Event Subscriptions → Enable → Subscribe to bot events:

- `team_join`
- `member_joined_channel`
- `user_change`

### 5. Create Slash Command

Slash Commands → Create:

- Command: `/helpme`
- Description: Request help from welcome committee

### 6. Deploy

The bot runs on Vercel Functions via `@vercel/slack-bolt`. `api/slack/events.ts` receives all Slack traffic, and a cron (`vercel.json`, hourly) calls `api/cron/sweep.ts` to remove expired users.

```bash
bun install
vc link --scope hackclub --project welcomer
vc env add DATABASE_URL production   # and the other vars from .env.example
vc deploy --prod
```

## Config

| Variable | Description |
|----------|-------------|
| `BOT_ENABLED` | Kill switch (`true`/`false`) |
| `BATCH_SIZE` | Users per channel before rotating |
| `CHANNEL_PREFIX` | Prefix for channel names |
| `CHANNEL_NAME_FORMAT` | Pattern like `{prefix}-{n}` |
| `WELCOME_MESSAGE` | Message posted in new channels |
| `DEFAULT_CHANNELS` | Comma-separated channel IDs to auto-add |
| `OPTIN_PROMPT_CHANNEL` | Where to send opt-in prompts |
| `WELCOME_COMMITTEE_CHANNEL` | Where help requests go |
| `DATABASE_URL` | Postgres connection URL (required) |

## Persistence

`DATABASE_URL` is required. Serverless invocations share no memory, so processed users, the batch counter, guest tracking and add-times live in Postgres. Tables are created on first use.

## Local Dev

```bash
bun install
vc env pull .env.local
bunx tsc --noEmit
```

Slack needs a public URL, so test against a Vercel preview deployment or a tunnel to `vc dev`.
