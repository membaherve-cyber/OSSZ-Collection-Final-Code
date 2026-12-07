import { query, queryOne } from "../infrastructure/db.mjs";

/**
 * Computes all 13 required Admin Dashboard indicators (Part 3 §9) plus usage breakdowns.
 */
export async function getDashboardOverview({ days = 30 } = {}) {
  const safeDays = Math.max(1, Math.min(365, Math.trunc(Number(days) || 30)));
  const intervalParam = `${safeDays} days`;

  const [
    providersRes,
    keyStats,
    reqStats,
    rotStats,
    failoverStats,
    convStats,
    modelUsageRes,
    dailyUsageRes,
    errorFreqRes,
    kbCount,
  ] = await Promise.all([
    query(
      `SELECT id, code, name, role, priority, is_enabled, circuit_state,
              last_health_status, last_latency_ms, consecutive_failures,
              circuit_cooldown_until, last_success_at, last_failure_at, last_checked_at
       FROM ai_providers
       ORDER BY priority ASC, id ASC`,
    ),
    queryOne(
      `SELECT
         count(*)::int AS total_keys,
         count(*) FILTER (WHERE is_enabled = TRUE AND status = 'active')::int AS active_keys,
         count(*) FILTER (WHERE is_enabled = FALSE OR status = 'disabled')::int AS disabled_keys,
         count(*) FILTER (WHERE status = 'cooldown')::int AS cooldown_keys,
         count(*) FILTER (WHERE status = 'quota_exhausted')::int AS quota_exhausted_keys,
         count(*) FILTER (WHERE status = 'invalid')::int AS invalid_keys
       FROM ai_api_keys`,
    ),
    queryOne(
      `SELECT
         count(*)::int AS total_requests,
         count(*) FILTER (WHERE success = TRUE)::int AS successful_requests,
         count(*) FILTER (WHERE success = FALSE)::int AS failed_requests,
         coalesce(sum(input_tokens), 0)::bigint AS total_input_tokens,
         coalesce(sum(output_tokens), 0)::bigint AS total_output_tokens,
         coalesce(round(avg(latency_ms) FILTER (WHERE success = TRUE)), 0)::int AS avg_latency_ms
       FROM ai_request_logs
       WHERE created_at >= NOW() - $1::interval`,
      [intervalParam],
    ),
    queryOne(
      `SELECT count(*)::int AS total
       FROM ai_key_rotation_events
       WHERE created_at >= NOW() - $1::interval`,
      [intervalParam],
    ),
    queryOne(
      `SELECT
         count(*) FILTER (WHERE event_type = 'provider_failover')::int AS provider_failovers,
         count(*) FILTER (WHERE event_type = 'model_fallback')::int AS model_fallbacks,
         count(*) FILTER (WHERE event_type = 'circuit_opened')::int AS circuits_opened,
         count(*) FILTER (WHERE event_type = 'provider_recovered')::int AS provider_recoveries
       FROM ai_failover_events
       WHERE created_at >= NOW() - $1::interval`,
      [intervalParam],
    ),
    queryOne(
      `SELECT
         count(*) FILTER (WHERE deleted_at IS NULL)::int AS total_conversations,
         count(*) FILTER (WHERE created_at >= NOW() - $1::interval AND deleted_at IS NULL)::int AS window_conversations,
         count(*) FILTER (WHERE status = 'active' AND deleted_at IS NULL)::int AS active_conversations,
         count(*) FILTER (WHERE status = 'escalated' AND deleted_at IS NULL)::int AS escalated_conversations
       FROM ai_conversations`,
      [intervalParam],
    ),
    query(
      `SELECT
         provider_code,
         model_identifier,
         count(*)::int AS requests,
         count(*) FILTER (WHERE success = TRUE)::int AS successes,
         count(*) FILTER (WHERE success = FALSE)::int AS failures,
         coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
         coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
         coalesce(round(avg(latency_ms) FILTER (WHERE success = TRUE)), 0)::int AS avg_latency_ms
       FROM ai_request_logs
       WHERE created_at >= NOW() - $1::interval AND model_identifier <> ''
       GROUP BY provider_code, model_identifier
       ORDER BY requests DESC`,
      [intervalParam],
    ),
    query(
      `SELECT
         to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
         count(*) FILTER (WHERE success = TRUE)::int AS successes,
         count(*) FILTER (WHERE success = FALSE)::int AS failures,
         coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens
       FROM ai_request_logs
       WHERE created_at >= NOW() - INTERVAL '14 days'
       GROUP BY 1
       ORDER BY 1 ASC`,
    ),
    query(
      `SELECT
         error_class,
         provider_code,
         count(*)::int AS count,
         max(created_at) AS last_seen
       FROM ai_request_logs
       WHERE success = FALSE AND created_at >= NOW() - $1::interval
       GROUP BY error_class, provider_code
       ORDER BY count DESC`,
      [intervalParam],
    ),
    queryOne("SELECT count(*) FILTER (WHERE is_active = TRUE)::int AS active FROM ai_knowledge_entries"),
  ]);

  const providers = providersRes.rows;
  const primary = providers.find((p) => p.role === "primary") || providers[0] || null;
  const secondary = providers.find((p) => p.role === "secondary") || providers[1] || null;

  const totalReq = Number(reqStats?.total_requests ?? 0);
  const failedReq = Number(reqStats?.failed_requests ?? 0);
  const inTok = Number(reqStats?.total_input_tokens ?? 0);
  const outTok = Number(reqStats?.total_output_tokens ?? 0);

  return {
    window_days: safeDays,
    primary_provider: primary,
    secondary_provider: secondary,
    providers,
    indicators: {
      primary_provider_code: primary?.code ?? "groq",
      secondary_provider_code: secondary?.code ?? "gemini",
      active_api_keys: Number(keyStats?.active_keys ?? 0),
      disabled_api_keys: Number(keyStats?.disabled_keys ?? 0),
      cooldown_api_keys: Number(keyStats?.cooldown_keys ?? 0),
      quota_exhausted_keys: Number(keyStats?.quota_exhausted_keys ?? 0),
      invalid_api_keys: Number(keyStats?.invalid_keys ?? 0),
      total_api_keys: Number(keyStats?.total_keys ?? 0),
      total_requests: totalReq,
      successful_requests: Number(reqStats?.successful_requests ?? 0),
      failed_requests: failedReq,
      error_rate_pct: totalReq > 0 ? Math.round((failedReq / totalReq) * 1000) / 10 : 0,
      avg_latency_ms: Number(reqStats?.avg_latency_ms ?? 0),
      key_rotation_events: Number(rotStats?.total ?? 0),
      provider_failover_events: Number(failoverStats?.provider_failovers ?? 0),
      model_fallback_events: Number(failoverStats?.model_fallbacks ?? 0),
      circuits_opened: Number(failoverStats?.circuits_opened ?? 0),
      provider_recoveries: Number(failoverStats?.provider_recoveries ?? 0),
      input_tokens: inTok,
      output_tokens: outTok,
      total_tokens: inTok + outTok,
      total_conversations: Number(convStats?.total_conversations ?? 0),
      window_conversations: Number(convStats?.window_conversations ?? 0),
      active_conversations: Number(convStats?.active_conversations ?? 0),
      escalated_conversations: Number(convStats?.escalated_conversations ?? 0),
      active_knowledge_entries: Number(kbCount?.active ?? 0),
    },
    model_usage: modelUsageRes.rows.map((r) => ({
      ...r,
      input_tokens: Number(r.input_tokens ?? 0),
      output_tokens: Number(r.output_tokens ?? 0),
      total_tokens: Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0),
    })),
    daily_usage: dailyUsageRes.rows.map((r) => ({ ...r, tokens: Number(r.tokens ?? 0) })),
    error_frequency: errorFreqRes.rows,
  };
}

export async function listRotationEvents(limit = 60) {
  const { rows } = await query(
    "SELECT * FROM ai_key_rotation_events ORDER BY id DESC LIMIT $1",
    [Math.max(1, Math.min(200, limit))],
  );
  return rows;
}

export async function listFailoverEvents(limit = 60) {
  const { rows } = await query(
    "SELECT * FROM ai_failover_events ORDER BY id DESC LIMIT $1",
    [Math.max(1, Math.min(200, limit))],
  );
  return rows;
}

export async function listErrorLogs({ provider = null, errorClass = null, limit = 80 } = {}) {
  const conds = ["success = FALSE"];
  const params = [];
  if (provider) {
    params.push(String(provider).toLowerCase());
    conds.push(`provider_code = $${params.length}`);
  }
  if (errorClass) {
    params.push(String(errorClass).toLowerCase());
    conds.push(`error_class = $${params.length}`);
  }
  params.push(Math.max(1, Math.min(300, limit)));
  const { rows } = await query(
    `SELECT id, request_id, endpoint, provider_code, model_identifier, api_key_alias,
            attempt_number, http_status, error_class, error_message, latency_ms,
            failover_from, created_at
     FROM ai_request_logs
     WHERE ${conds.join(" AND ")}
     ORDER BY id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function listAuditLogs(limit = 80) {
  const { rows } = await query(
    "SELECT * FROM ai_audit_logs ORDER BY id DESC LIMIT $1",
    [Math.max(1, Math.min(300, limit))],
  );
  return rows;
}

export async function writeAuditLog({
  requestId = "",
  actorType = "admin",
  actorId = "",
  actorLabel = "",
  action,
  resourceType = "",
  resourceId = "",
  ipAddress = "",
  detail = {},
}) {
  try {
    await query(
      `INSERT INTO ai_audit_logs
        (request_id, actor_type, actor_id, actor_label, action, resource_type, resource_id, ip_address, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
      [
        String(requestId).slice(0, 64),
        actorType,
        String(actorId).slice(0, 120),
        String(actorLabel).slice(0, 190),
        String(action).slice(0, 100),
        String(resourceType).slice(0, 60),
        String(resourceId).slice(0, 100),
        String(ipAddress).slice(0, 64),
        JSON.stringify(detail ?? {}),
      ],
    );
  } catch {
    // non-fatal
  }
}
