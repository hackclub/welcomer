import type pg from "pg";
import { createPool } from "./db.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS processed_users (user_id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS pending_guests (user_id text PRIMARY KEY);
`;

// arbitrary constant identifying the schema migration advisory lock
const MIGRATION_LOCK_KEY = 7_204_002;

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
      await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
      await client.query(SCHEMA);
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    } finally {
      client.release();
    }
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
}

export function createState(): PgState {
  return new PgState();
}
