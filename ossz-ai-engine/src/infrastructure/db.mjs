import pg from "pg";
import { config } from "../config/env.mjs";

const { Pool } = pg;

function resolveSsl(url, mode) {
  if (mode === "disable" || mode === "false") return false;
  if (mode === "require" || mode === "true") return { rejectUnauthorized: false };
  const isLocal = /@(localhost|127\.0\.0\.1|::1)[:/]/.test(url);
  return isLocal ? false : { rejectUnauthorized: false };
}

let poolInstance = null;

export function getPool() {
  if (!poolInstance) {
    poolInstance = new Pool({
      connectionString: config.databaseUrl,
      ssl: resolveSsl(config.databaseUrl, config.databaseSsl),
      max: config.databasePoolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
    });
    poolInstance.on("error", (err) => {
      console.error("[ai-engine:db] Unexpected idle client error:", err.message);
    });
  }
  return poolInstance;
}

export async function query(text, params = []) {
  return getPool().query(text, params);
}

export async function queryOne(text, params = []) {
  const res = await getPool().query(text, params);
  return res.rows[0] ?? null;
}

export async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn({
      query: (text, params = []) => client.query(text, params),
      queryOne: async (text, params = []) => {
        const res = await client.query(text, params);
        return res.rows[0] ?? null;
      },
    });
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function pingDatabase() {
  const start = performance.now();
  await query("SELECT 1 AS ok");
  return Math.round(performance.now() - start);
}

export async function closePool() {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}
