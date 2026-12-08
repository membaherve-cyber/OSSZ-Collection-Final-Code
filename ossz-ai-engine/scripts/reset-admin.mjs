/**
 * OSSZ AI Engine — one-off admin password reset.
 *
 * Runs on the server via cPanel → Setup Node.js App → Run JS script → `admin:reset`.
 * There is no shell on shared hosting, so this is the supported recovery path
 * when the seeded super_admin password is unknown.
 *
 * What it does:
 *   1. Finds the super_admin account (AI_ADMIN_EMAIL, default ai-admin@osszcollection.com),
 *      creating it if genuinely absent.
 *   2. Generates a strong random password.
 *   3. Stores only the bcrypt hash, re-enables the account and clears lockout counters.
 *   4. Prints the new password ONCE to the script output.
 *
 * It never logs, returns or persists the password anywhere else.
 */
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../src/config/env.mjs";
import { query, queryOne, closePool } from "../src/infrastructure/db.mjs";
import { hashPassword } from "../src/infrastructure/crypto.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function resetAdmin() {
  const email = (process.env.AI_ADMIN_EMAIL || "ai-admin@osszcollection.com").trim().toLowerCase();
  const name = (process.env.AI_ADMIN_NAME || "OSSZ AI Administrator").trim();
  const password = crypto.randomBytes(14).toString("base64url"); // ~19 chars, URL-safe
  const passwordHash = hashPassword(password);

  const existing = await queryOne(
    "SELECT id FROM ai_admin_users WHERE lower(email) = $1 LIMIT 1",
    [email],
  );

  if (existing) {
    await query(
      `UPDATE ai_admin_users
       SET password_hash = $2,
           full_name = COALESCE(NULLIF(full_name, ''), $3),
           role = 'super_admin',
           is_active = TRUE,
           failed_logins = 0,
           locked_until = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [existing.id, passwordHash, name],
    );
    console.log(`[ai-engine:admin-reset] Password reset for super_admin: ${email}`);
  } else {
    await query(
      `INSERT INTO ai_admin_users (email, full_name, password_hash, role, is_active, failed_logins)
       VALUES ($1, $2, $3, 'super_admin', TRUE, 0)`,
      [email, name, passwordHash],
    );
    console.log(`[ai-engine:admin-reset] Created super_admin: ${email}`);
  }

  console.log(`[ai-engine:admin-reset] NEW PASSWORD (copy now, shown once): ${password}`);
  console.log("[ai-engine:admin-reset] Log in at /admin, then keep this password safe.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetAdmin()
    .then(async () => process.exit(0))
    .catch(async (err) => {
      console.error("[ai-engine:admin-reset] Failed:", err);
      await closePool();
      process.exit(1);
    })
    .finally(() => closePool());
}
