import path from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, query } from "../infrastructure/db.mjs";
import { logger } from "../infrastructure/logger.mjs";
import { providerRegistry } from "../infrastructure/providers/provider-registry.mjs";
import {
  recoverEligibleKeys,
  selectNextEligibleKey,
} from "../application/key-rotation-service.mjs";
import {
  recordProviderFailure,
  recordProviderSuccess,
} from "../application/circuit-breaker-service.mjs";
import { purgeExpiredData } from "../application/conversation-service.mjs";

/**
 * Executes one background maintenance cycle:
 *   1. Reactivate cooldown & quota_exhausted API keys whose timers expired.
 *   2. Probe OPEN (past cooldown) / HALF_OPEN providers so Groq automatically recovers.
 *   3. Expire stale conversations and purge old logs per retention settings.
 */
export async function runMaintenanceCycle() {
  const keysRecovered = await recoverEligibleKeys();

  const { rows: providersToProbe } = await query(
    `SELECT * FROM ai_providers
     WHERE is_enabled = TRUE
       AND (
         (circuit_state = 'OPEN' AND circuit_cooldown_until <= NOW())
         OR circuit_state = 'HALF_OPEN'
       )
     ORDER BY priority ASC`,
  );

  const probeResults = [];
  for (const p of providersToProbe) {
    const adapter = providerRegistry.get(p.code);
    if (!adapter) continue;
    const key = await selectNextEligibleKey(p.id);
    if (!key) continue;

    if (p.circuit_state === "OPEN") {
      await query(
        "UPDATE ai_providers SET circuit_state = 'HALF_OPEN', half_open_successes = 0, updated_at = NOW() WHERE id = $1",
        [p.id],
      );
    }
    const health = await adapter.checkHealth(key.secret, {
      baseUrl: p.base_url,
      timeoutMs: Math.min(p.timeout_ms || 10_000, 10_000),
    });
    if (health.status === "healthy") {
      await recordProviderSuccess(p.code, {
        latencyMs: health.latencyMs,
        requestId: "worker-probe",
      });
    } else {
      await recordProviderFailure(p.code, {
        errorClass: health.errorClass || "provider_unavailable",
        httpStatus: health.httpStatus,
        message: health.message,
        requestId: "worker-probe",
      });
    }
    probeResults.push({ provider: p.code, status: health.status, latencyMs: health.latencyMs });
  }

  const retention = await purgeExpiredData();
  const summary = { keysRecovered, probeResults, retention, ranAt: new Date().toISOString() };
  logger.info("Maintenance cycle completed", summary);
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const once = process.argv.includes("--once");
  if (once) {
    runMaintenanceCycle()
      .then(async (s) => {
        console.log(JSON.stringify(s, null, 2));
        await closePool();
        process.exit(0);
      })
      .catch(async (err) => {
        console.error("[ai-engine:worker] Failed:", err);
        await closePool();
        process.exit(1);
      });
  } else {
    const intervalMs = Math.max(10_000, Number(process.env.AI_WORKER_INTERVAL_MS || 60_000));
    console.log(`[ai-engine:worker] Polling every ${intervalMs}ms`);
    const loop = () => runMaintenanceCycle().catch((err) => logger.error("Worker error", { error: err.message }));
    void loop();
    const timer = setInterval(loop, intervalMs);
    process.on("SIGTERM", async () => {
      clearInterval(timer);
      await closePool();
      process.exit(0);
    });
  }
}
