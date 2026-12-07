import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "../src/config/env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { Client } = pg;

function sslFor(url) {
  if (config.databaseSsl === "disable") return false;
  if (config.databaseSsl === "require") return { rejectUnauthorized: false };
  return /@(localhost|127\.0\.0\.1|::1)[:/]/.test(url) ? false : { rejectUnauthorized: false };
}

async function ensureDatabaseExists(targetUrl) {
  const parsed = new URL(targetUrl);
  const dbName = parsed.pathname.replace(/^\/+/, "");
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`Unsafe database name: "${dbName}"`);
  }
  const adminUrl = new URL(targetUrl);
  adminUrl.pathname = "/postgres";

  const admin = new Client({ connectionString: adminUrl.href, ssl: sslFor(adminUrl.href) });
  try {
    await admin.connect();
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      console.log(`[ai-engine:migrate] Created independent database "${dbName}"`);
    } else {
      console.log(`[ai-engine:migrate] Database "${dbName}" already exists`);
    }
  } catch (err) {
    // Managed Postgres hosts (Neon/Supabase) often disallow connecting to /postgres
    console.warn(`[ai-engine:migrate] Skipping CREATE DATABASE check: ${err.message}`);
  } finally {
    await admin.end().catch(() => {});
  }
}

export async function runMigrations() {
  await ensureDatabaseExists(config.databaseUrl);
  const schemaPath = path.join(__dirname, "schema.postgres.sql");
  const sql = await fs.readFile(schemaPath, "utf8");

  const client = new Client({
    connectionString: config.databaseUrl,
    ssl: sslFor(config.databaseUrl),
  });
  await client.connect();
  try {
    await client.query(sql);
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'ai_%'",
    );
    console.log(`[ai-engine:migrate] Schema applied successfully (${rows[0].n} ai_* tables ready)`);
    return rows[0].n;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[ai-engine:migrate] Failed:", err);
      process.exit(1);
    });
}
