import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

/**
 * Managed Postgres providers (Neon, Supabase, Vercel Postgres) require TLS,
 * while the local sandbox database does not. We enable SSL automatically for
 * any non-local host, and accept their certificate chain — these providers
 * terminate TLS with certs that Node does not bundle by default.
 *
 * Set DATABASE_SSL="disable" to force it off (e.g. a self-hosted DB on a
 * private network), or "require" to force it on.
 */
function sslConfig(databaseUrl: string) {
  const mode = process.env.DATABASE_SSL;
  if (mode === "disable") return false;
  if (mode === "require") return { rejectUnauthorized: false };
  const isLocal = /@(localhost|127\.0\.0\.1|::1)[:/]/.test(databaseUrl);
  return isLocal ? false : { rejectUnauthorized: false };
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __arenaNextJsPostgresqlDb?: NodePgDatabase;
};

function getPool(): Pool {
  if (globalForDb.__arenaNextJsPostgresqlPool) {
    return globalForDb.__arenaNextJsPostgresqlPool;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const instance = new Pool({
    connectionString: databaseUrl,
    ssl: sslConfig(databaseUrl),
    // Serverless platforms open many short-lived connections; a small ceiling
    // keeps us within managed-Postgres connection limits.
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  });
  globalForDb.__arenaNextJsPostgresqlPool = instance;
  return instance;
}

function getDb(): NodePgDatabase {
  if (!globalForDb.__arenaNextJsPostgresqlDb) {
    globalForDb.__arenaNextJsPostgresqlDb = drizzle(getPool());
  }
  return globalForDb.__arenaNextJsPostgresqlDb;
}

export const pool: Pool = new Proxy({} as Pool, {
  get(_target, prop, receiver) {
    const instance = getPool();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export const db: NodePgDatabase = new Proxy({} as NodePgDatabase, {
  get(_target, prop, receiver) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});
