# Welcome Bot

Adds new Slack members to a single welcome channel and default channels.

## What it does

- Invites new users to the welcome channel configured by `WELCOME_CHANNEL_ID`
- Adds new users to the channels in `DEFAULT_CHANNELS`
- Holds MCG/SCG guests until they're promoted, then welcomes them
- Processes users who join the welcome channel manually
- Ensures each user is only processed once
- Mirrors bot logs to `LOG_CHANNEL` when configured

## Setup

### 1. Create a Slack App

Go to [api.slack.com/apps](https://api.slack.com/apps) → Create New App → From scratch

### 2. Add Bot Scopes

OAuth & Permissions → Bot Token Scopes:

- `channels:join`
- `channels:manage`
- `groups:write`
- `chat:write`
- `users:read`

### 3. Request URLs

Socket Mode stays off. Point Event Subscriptions at `https://eps-welcomer-bot.hackclub.dev/api/slack/events`.

### 4. Subscribe to Events

Event Subscriptions → Enable → Subscribe to bot events:

- `team_join`
- `member_joined_channel`
- `user_change`

Add the bot to the welcome channel before deploying so it can invite users there.

### 5. Deploy

The bot runs on Vercel Functions via `@vercel/slack-bolt`. `api/slack/events.ts` receives all Slack traffic.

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
| `WELCOME_CHANNEL_ID` | Slack channel ID for the welcome channel |
| `DEFAULT_CHANNELS` | Comma-separated channel IDs to auto-add |
| `LOG_CHANNEL` | Slack channel ID for bot logs |
| `DATABASE_URL` | Postgres connection URL (required) |

## Persistence

`DATABASE_URL` is required. Serverless invocations share no memory, so processed users and pending guests live in Postgres. Tables are created on first use.

## Local Dev

```bash
bun install
vc env pull .env.local
bunx tsc --noEmit
```

Slack needs a public URL, so test against a Vercel preview deployment or a tunnel to `vc dev`.
