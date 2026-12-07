import { CIRCUIT_STATES } from "../domain/constants.mjs";
import { query, queryOne, withTransaction } from "../infrastructure/db.mjs";
import { logger } from "../infrastructure/logger.mjs";

export async function recordFailoverEvent({
  requestId = "system",
  eventType,
  fromProvider = "",
  fromModel = "",
  toProvider = "",
  toModel = "",
  triggerErrorClass = "",
  httpStatus = null,
  keyAlias = "",
  circuitStateBefore = "",
  circuitStateAfter = "",
  latencyMs = null,
  detail = "",
}) {
  await query(
    `INSERT INTO ai_failover_events
      (request_id, event_type, from_provider, from_model, to_provider, to_model,
       trigger_error_class, http_status, key_alias, circuit_state_before,
       circuit_state_after, latency_ms, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      requestId,
      eventType,
      fromProvider,
      fromModel,
      toProvider,
      toModel,
      triggerErrorClass,
      httpStatus,
      keyAlias,
      circuitStateBefore,
      circuitStateAfter,
      latencyMs,
      String(detail ?? "").slice(0, 500),
    ],
  );
}

/**
 * Evaluates a provider's persistent circuit breaker state before dispatching traffic.
 * Atomically transitions OPEN -> HALF_OPEN when cooldown_until expires, acquiring
 * a short probe lease so multiple concurrent requests don't stampede a recovering provider.
 */
export async function evaluateProviderCircuit(providerCode, requestId = "system") {
  return withTransaction(async (tx) => {
    const p = await tx.queryOne(
      "SELECT * FROM ai_providers WHERE code = $1 FOR UPDATE",
      [providerCode],
    );
    if (!p || !p.is_enabled) {
      return { allowed: false, state: p?.circuit_state ?? CIRCUIT_STATES.OPEN, isProbe: false, provider: p };
    }

    const now = Date.now();
    if (p.circuit_state === CIRCUIT_STATES.CLOSED) {
      return { allowed: true, state: CIRCUIT_STATES.CLOSED, isProbe: false, provider: p };
    }

    if (p.circuit_state === CIRCUIT_STATES.OPEN) {
      const until = p.circuit_cooldown_until ? new Date(p.circuit_cooldown_until).getTime() : 0;
      if (until > now) {
        return {
          allowed: false,
          state: CIRCUIT_STATES.OPEN,
          isProbe: false,
          cooldownRemainingSec: Math.max(1, Math.ceil((until - now) / 1000)),
          provider: p,
        };
      }

      // Cooldown elapsed — transition OPEN -> HALF_OPEN and lease a single probe request
      const leaseUntil = new Date(now + Math.max(5000, Math.min(p.timeout_ms || 20000, 30000)));
      const updated = await tx.queryOne(
        `UPDATE ai_providers
         SET
           circuit_state = 'HALF_OPEN',
           half_open_successes = 0,
           half_open_probe_leased_until = $2,
           last_health_status = 'degraded',
           updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [p.id, leaseUntil],
      );

      await tx.query(
        `INSERT INTO ai_failover_events
          (request_id, event_type, from_provider, to_provider, circuit_state_before, circuit_state_after, detail)
         VALUES ($1, 'circuit_half_open', $2, $2, 'OPEN', 'HALF_OPEN', $3)`,
        [requestId, p.code, `Cooldown elapsed; permitting recovery probe for ${p.code}.`],
      );
      logger.info(`Circuit breaker HALF_OPEN for ${p.code}`, { requestId, provider: p.code });
      return { allowed: true, state: CIRCUIT_STATES.HALF_OPEN, isProbe: true, provider: updated };
    }

    // State is HALF_OPEN: allow one probe at a time via lease
    const lease = p.half_open_probe_leased_until
      ? new Date(p.half_open_probe_leased_until).getTime()
      : 0;
    if (lease > now) {
      return { allowed: false, state: CIRCUIT_STATES.HALF_OPEN, isProbe: false, provider: p };
    }
    const nextLease = new Date(now + Math.max(5000, Math.min(p.timeout_ms || 20000, 30000)));
    const updated = await tx.queryOne(
      `UPDATE ai_providers
       SET half_open_probe_leased_until = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [p.id, nextLease],
    );
    return { allowed: true, state: CIRCUIT_STATES.HALF_OPEN, isProbe: true, provider: updated };
  });
}

/**
 * Records a successful provider call.
 * When HALF_OPEN reaches `half_open_success_threshold`, automatically transitions
 * back to CLOSED so Groq immediately resumes as primary provider!
 */
export async function recordProviderSuccess(providerCode, { latencyMs = 0, requestId = "system" } = {}) {
  return withTransaction(async (tx) => {
    const p = await tx.queryOne(
      "SELECT * FROM ai_providers WHERE code = $1 FOR UPDATE",
      [providerCode],
    );
    if (!p) return null;

    if (p.circuit_state === CIRCUIT_STATES.HALF_OPEN) {
      const nextSucc = (p.half_open_successes || 0) + 1;
      const threshold = Math.max(1, p.half_open_success_threshold || 2);
      if (nextSucc >= threshold) {
        const closed = await tx.queryOne(
          `UPDATE ai_providers
           SET
             circuit_state = 'CLOSED',
             consecutive_failures = 0,
             window_failures = 0,
             window_started_at = NULL,
             half_open_successes = 0,
             circuit_opened_at = NULL,
             circuit_cooldown_until = NULL,
             half_open_probe_leased_until = NULL,
             last_health_status = 'healthy',
             last_latency_ms = $2,
             last_success_at = NOW(),
             last_checked_at = NOW(),
             last_error_summary = '',
             updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [p.id, Math.round(latencyMs)],
        );

        await tx.query(
          `INSERT INTO ai_failover_events
            (request_id, event_type, from_provider, to_provider, circuit_state_before, circuit_state_after, latency_ms, detail)
           VALUES ($1, 'provider_recovered', $2, $2, 'HALF_OPEN', 'CLOSED', $3, $4)`,
          [
            requestId,
            p.code,
            Math.round(latencyMs),
            `${p.code} recovered after ${nextSucc} successful probe(s); normal priority restored.`,
          ],
        );
        logger.info(`Provider ${p.code} recovered -> CLOSED`, { requestId, latencyMs });
        return closed;
      }

      return tx.queryOne(
        `UPDATE ai_providers
         SET
           half_open_successes = $2,
           half_open_probe_leased_until = NULL,
           last_health_status = 'degraded',
           last_latency_ms = $3,
           last_success_at = NOW(),
           last_checked_at = NOW(),
           updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [p.id, nextSucc, Math.round(latencyMs)],
      );
    }

    return tx.queryOne(
      `UPDATE ai_providers
       SET
         consecutive_failures = 0,
         window_failures = 0,
         window_started_at = NULL,
         last_health_status = 'healthy',
         last_latency_ms = $2,
         last_success_at = NOW(),
         last_checked_at = NOW(),
         last_error_summary = '',
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [p.id, Math.round(latencyMs)],
    );
  });
}

/**
 * Records a provider-level failure (5xx, timeout, network outage, or exhausted key pool).
 * Transitions CLOSED -> OPEN once sliding-window failure count hits threshold, or
 * immediately re-opens from HALF_OPEN if a recovery probe fails.
 */
export async function recordProviderFailure(
  providerCode,
  { errorClass = "unknown", httpStatus = null, message = "", requestId = "system", forceOpen = false } = {},
) {
  return withTransaction(async (tx) => {
    const p = await tx.queryOne(
      "SELECT * FROM ai_providers WHERE code = $1 FOR UPDATE",
      [providerCode],
    );
    if (!p) return null;

    const now = Date.now();
    const windowMs = Math.max(5, p.failure_window_seconds || 60) * 1000;
    const winStart = p.window_started_at ? new Date(p.window_started_at).getTime() : 0;
    const inWindow = winStart > 0 && now - winStart <= windowMs;
    const nextWindowFailures = inWindow ? (p.window_failures || 0) + 1 : 1;
    const nextConsecutive = (p.consecutive_failures || 0) + 1;
    const threshold = Math.max(1, p.failure_threshold || 5);
    const shouldOpen =
      forceOpen ||
      p.circuit_state === CIRCUIT_STATES.HALF_OPEN ||
      nextWindowFailures >= threshold;

    const safeErr = String(message ?? "").slice(0, 350);

    if (shouldOpen) {
      const cooldownSec = Math.max(1, p.cooldown_seconds || 60);
      const cooldownUntil = new Date(now + cooldownSec * 1000);
      const before = p.circuit_state;
      const opened = await tx.queryOne(
        `UPDATE ai_providers
         SET
           circuit_state = 'OPEN',
           consecutive_failures = $2,
           window_failures = $3,
           window_started_at = $4,
           half_open_successes = 0,
           circuit_opened_at = NOW(),
           circuit_cooldown_until = $5,
           half_open_probe_leased_until = NULL,
           last_health_status = 'unavailable',
           last_failure_at = NOW(),
           last_checked_at = NOW(),
           last_error_summary = $6,
           updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          p.id,
          nextConsecutive,
          nextWindowFailures,
          inWindow ? p.window_started_at : new Date(now),
          cooldownUntil,
          safeErr,
        ],
      );

      if (before !== CIRCUIT_STATES.OPEN) {
        await tx.query(
          `INSERT INTO ai_failover_events
            (request_id, event_type, from_provider, trigger_error_class, http_status,
             circuit_state_before, circuit_state_after, detail)
           VALUES ($1, 'circuit_opened', $2, $3, $4, $5, 'OPEN', $6)`,
          [
            requestId,
            p.code,
            errorClass,
            httpStatus,
            before,
            `Circuit opened for ${cooldownSec}s after ${nextWindowFailures} failure(s): ${safeErr}`,
          ],
        );
        logger.warn(`Circuit breaker OPEN for ${p.code}`, {
          requestId,
          provider: p.code,
          errorClass,
          cooldownSec,
        });
      }
      return opened;
    }

    return tx.queryOne(
      `UPDATE ai_providers
       SET
         consecutive_failures = $2,
         window_failures = $3,
         window_started_at = $4,
         last_health_status = CASE WHEN $3 >= 2 THEN 'degraded' ELSE last_health_status END,
         last_failure_at = NOW(),
         last_checked_at = NOW(),
         last_error_summary = $5,
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        p.id,
        nextConsecutive,
        nextWindowFailures,
        inWindow ? p.window_started_at : new Date(now),
        safeErr,
      ],
    );
  });
}

/** Manual admin circuit breaker reset (CLOSED). */
export async function resetProviderCircuit(providerCode, requestId = "admin") {
  const existing = await queryOne("SELECT id, code, circuit_state FROM ai_providers WHERE code = $1", [
    providerCode,
  ]);
  if (!existing) return null;
  const updated = await queryOne(
    `UPDATE ai_providers
     SET
       circuit_state = 'CLOSED',
       consecutive_failures = 0,
       window_failures = 0,
       window_started_at = NULL,
       half_open_successes = 0,
       circuit_opened_at = NULL,
       circuit_cooldown_until = NULL,
       half_open_probe_leased_until = NULL,
       last_health_status = 'unknown',
       last_error_summary = '',
       updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [existing.id],
  );
  if (existing.circuit_state !== CIRCUIT_STATES.CLOSED) {
    await recordFailoverEvent({
      requestId,
      eventType: "circuit_closed",
      fromProvider: existing.code,
      toProvider: existing.code,
      circuitStateBefore: existing.circuit_state,
      circuitStateAfter: CIRCUIT_STATES.CLOSED,
      detail: "Circuit manually reset to CLOSED by administrator.",
    });
  }
  return updated;
}
