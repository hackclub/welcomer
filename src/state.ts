import type pg from "pg";
import { createPool } from "./db.js";

export interface BotState {
  currentChannelNumber: number;
  currentChannelId: string | null;
  currentCount: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_state (
  id integer PRIMARY KEY CHECK (id = 1),
  channel_number integer NOT NULL DEFAULT 1,
  channel_id text,
  count integer NOT NULL DEFAULT 0
);
INSERT INTO bot_state (id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS processed_users (user_id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS pending_guests (user_id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS added_users (
  user_id text PRIMARY KEY,
  channel_id text NOT NULL,
  added_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS added_users_added_at_idx ON added_users (added_at);
`;

// arbitrary constant identifying the channel-rotation advisory lock
const CHANNEL_LOCK_KEY = 7_204_001;

export class PgState {
  private pool = createPool();
  private ready: Promise<void> | undefined;

  private async q<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) {
    // concurrent CREATE TABLE IF NOT EXISTS from cold instances can race;
    // advisory lock keeps the first-run migration single-file
    this.ready ??= this.migrate().catch((e) => {
      this.ready = undefined;
      throw e;
    });
    await this.ready;
    return this.pool.query<R>(text, values);
  }

  private async migrate(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [CHANNEL_LOCK_KEY + 1]);
      await client.query(SCHEMA);
      await client.query("SELECT pg_advisory_unlock($1)", [CHANNEL_LOCK_KEY + 1]);
    } finally {
      client.release();
    }
  }

  async getState(): Promise<BotState> {
    const { rows } = await this.q("SELECT channel_number, channel_id, count FROM bot_state WHERE id = 1");
    const r = rows[0];
    return {
      currentChannelNumber: r.channel_number,
      currentChannelId: r.channel_id || null,
      currentCount: r.count,
    };
  }

  async saveState(state: BotState): Promise<void> {
    await this.q("UPDATE bot_state SET channel_number = $1, channel_id = $2, count = $3 WHERE id = 1", [
      state.currentChannelNumber,
      state.currentChannelId,
      state.currentCount,
    ]);
  }

  async incrementCount(): Promise<number> {
    const { rows } = await this.q("UPDATE bot_state SET count = count + 1 WHERE id = 1 RETURNING count");
    return rows[0].count;
  }

  // true if this call marked the user, false if they were already processed
  async claimUser(userId: string): Promise<boolean> {
    const res = await this.q(
      "INSERT INTO processed_users (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [userId],
    );
    return res.rowCount === 1;
  }

  async isUserProcessed(userId: string): Promise<boolean> {
    const res = await this.q("SELECT 1 FROM processed_users WHERE user_id = $1", [userId]);
    return res.rowCount === 1;
  }

  async addPendingGuest(userId: string): Promise<void> {
    await this.q("INSERT INTO pending_guests (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
  }

  async removePendingGuest(userId: string): Promise<void> {
    await this.q("DELETE FROM pending_guests WHERE user_id = $1", [userId]);
  }

  async isPendingGuest(userId: string): Promise<boolean> {
    const res = await this.q("SELECT 1 FROM pending_guests WHERE user_id = $1", [userId]);
    return res.rowCount === 1;
  }

  async recordUserAdded(userId: string, channelId: string, ts: number): Promise<void> {
    await this.q(
      `INSERT INTO added_users (user_id, channel_id, added_at) VALUES ($1, $2, to_timestamp($3))
       ON CONFLICT (user_id) DO UPDATE SET channel_id = EXCLUDED.channel_id, added_at = EXCLUDED.added_at`,
      [userId, channelId, ts],
    );
  }

  async getExpiredUsers(cutoffTs: number): Promise<[string, string][]> {
    const { rows } = await this.q(
      "SELECT user_id, channel_id FROM added_users WHERE added_at <= to_timestamp($1)",
      [cutoffTs],
    );
    return rows.map((r) => [r.user_id, r.channel_id]);
  }

  async removeTrackedUser(userId: string): Promise<void> {
    await this.q("DELETE FROM added_users WHERE user_id = $1", [userId]);
  }

  // serializes channel creation and rotation across concurrent invocations;
  // a session advisory lock is released by Postgres if the connection dies.
  // Waiters poll and give the connection back, so they can't starve the
  // holder of pool connections.
  async withChannelLock<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 45_000;
    for (;;) {
      await this.q("SELECT 1");
      const client = await this.pool.connect();
      let held = false;
      try {
        const { rows } = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [CHANNEL_LOCK_KEY]);
        held = rows[0].ok;
        if (held) return await fn();
      } finally {
        if (held) await client.query("SELECT pg_advisory_unlock($1)", [CHANNEL_LOCK_KEY]).catch(() => {});
        client.release();
      }
      if (Date.now() > deadline) throw new Error("timed out waiting for channel lock");
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

export function createState(): PgState {
  return new PgState();
}
