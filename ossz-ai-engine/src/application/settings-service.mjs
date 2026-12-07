import { query, queryOne } from "../infrastructure/db.mjs";

export async function getAllEngineSettings() {
  const { rows } = await query(
    "SELECT key, value, value_type, description, updated_at FROM ai_engine_settings ORDER BY key",
  );
  const map = {};
  for (const r of rows) {
    map[r.key] = parseSettingValue(r.value, r.value_type);
  }
  return { rows, map };
}

export function parseSettingValue(raw, type) {
  if (type === "integer") {
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : 0;
  }
  if (type === "float") {
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (type === "boolean") {
    return raw === "true" || raw === "1";
  }
  if (type === "json") {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return String(raw ?? "");
}

export async function getEngineSetting(key, fallback) {
  const row = await queryOne(
    "SELECT value, value_type FROM ai_engine_settings WHERE key = $1",
    [key],
  );
  if (!row) return fallback;
  return parseSettingValue(row.value, row.value_type);
}

export async function upsertEngineSetting(key, value, valueType = "string", description = "") {
  const serialized = valueType === "json" && typeof value !== "string" ? JSON.stringify(value) : String(value);
  await query(
    `INSERT INTO ai_engine_settings (key, value, value_type, description, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = NOW()`,
    [key, serialized, valueType, description],
  );
}
