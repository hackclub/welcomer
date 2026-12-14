import pg from "pg";
import { config } from "./config.js";

// pg can't parse sslrootcert=system, so drop the ssl params from the URL and
// verify against Node's bundled CA roots instead
function poolConfig(url: string): pg.PoolConfig {
  const u = new URL(url);
  const wantsSsl = u.searchParams.has("sslmode") && u.searchParams.get("sslmode") !== "disable";
  for (const key of ["sslmode", "sslrootcert"]) u.searchParams.delete(key);
  return {
    connectionString: u.toString(),
    ssl: wantsSsl ? { rejectUnauthorized: true } : undefined,
    // one function instance serves several events at once, but Postgres
    // connections are scarce across many instances
    max: 3,
    idleTimeoutMillis: 10_000,
  };
}

export function createPool(): pg.Pool {
  if (!config.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return new pg.Pool(poolConfig(config.DATABASE_URL));
}
