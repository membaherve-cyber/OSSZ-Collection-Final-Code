import { config } from "../config/env.mjs";
import { API_SCOPES, KNOWLEDGE_CATEGORIES, PROVIDER_CODES } from "../domain/constants.mjs";
import { AuthError, NotFoundError, RateLimitError, ValidationError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import {
  createAdminSessionToken,
  formatMaskedKey,
  generateClientApiKey,
  hashPassword,
  verifyPassword,
} from "../infrastructure/crypto.mjs";
import { checkRateLimit } from "../infrastructure/rate-limiter.mjs";
import { providerRegistry } from "../infrastructure/providers/provider-registry.mjs";
import {
  addApiKey,
  deleteApiKey,
  listApiKeys,
  recoverEligibleKeys,
  selectNextEligibleKey,
  testRegisteredApiKey,
  updateApiKey,
} from "../application/key-rotation-service.mjs";
import {
  recordProviderFailure,
  recordProviderSuccess,
  resetProviderCircuit,
} from "../application/circuit-breaker-service.mjs";
import {
  createModel,
  deleteModel,
  listModels,
  updateModel,
  verifyModelViaProviderApi,
} from "../application/model-service.mjs";
import {
  createKnowledgeEntry,
  deleteKnowledgeDocument,
  deleteKnowledgeEntry,
  ingestKnowledgeDocument,
  listFallbacks,
  listKnowledgeDocuments,
  listKnowledgeEntries,
  retrieveKnowledge,
  saveFallback,
  updateKnowledgeEntry,
} from "../application/knowledge-service.mjs";
import { listInstructionProfiles } from "../application/prompt-assembler.mjs";
import {
  deleteConversation,
  getConversationMessages,
  purgeExpiredData,
} from "../application/conversation-service.mjs";
import {
  getDashboardOverview,
  listAuditLogs,
  listErrorLogs,
  listFailoverEvents,
  listRotationEvents,
  writeAuditLog,
} from "../application/analytics-service.mjs";
import { getAllEngineSettings, upsertEngineSetting } from "../application/settings-service.mjs";
import { runMaintenanceCycle } from "../jobs/worker.mjs";
import { readJsonBody, readMultipartBody, sendCsv, sendJson } from "./router.mjs";
import {
  buildAdminCookieHeader,
  requireAdminSession,
  sanitizeString,
} from "./middleware.mjs";

export function registerAdminApiRoutes(router) {
  /* --------------------- Auth & Session --------------------- */
  router.post("/admin/api/auth/login", async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const email = sanitizeString(body.email, 190).toLowerCase();
    const password = String(body.password ?? "");
    if (!email || !password) {
      throw new ValidationError("Email and password are required.");
    }

    const rl = checkRateLimit(
      "admin-login",
      `${ctx.ip}:${email}`,
      config.rateLimits.adminLoginPer15Min,
      15 * 60_000,
    );
    if (!rl.allowed) {
      throw new RateLimitError(rl.retryAfterSec, "Too many failed login attempts. Wait before retrying.");
    }

    const user = await queryOne("SELECT * FROM ai_admin_users WHERE lower(email) = $1 LIMIT 1", [email]);
    if (!user || !user.is_active) {
      throw new AuthError("Invalid email or password.");
    }
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      throw new AuthError("Account temporarily locked due to repeated failed sign-ins.", 423, "ACCOUNT_LOCKED");
    }

    if (!verifyPassword(password, user.password_hash)) {
      const nextFails = (user.failed_logins || 0) + 1;
      const lockUntil = nextFails >= 6 ? new Date(Date.now() + 15 * 60_000) : null;
      await query(
        "UPDATE ai_admin_users SET failed_logins = $2, locked_until = $3, updated_at = NOW() WHERE id = $1",
        [user.id, nextFails, lockUntil],
      );
      await writeAuditLog({
        requestId: ctx.requestId,
        actorType: "anonymous",
        actorLabel: email,
        action: "admin.login_failed",
        ipAddress: ctx.ip,
      });
      throw new AuthError("Invalid email or password.");
    }

    await query(
      "UPDATE ai_admin_users SET failed_logins = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1",
      [user.id],
    );

    const { token, csrf, exp } = createAdminSessionToken(user.id);
    ctx.res.setHeader("Set-Cookie", buildAdminCookieHeader(ctx.req, token, 60 * 60 * 12));

    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "admin",
      actorId: String(user.id),
      actorLabel: user.email,
      action: "admin.login",
      ipAddress: ctx.ip,
    });

    sendJson(ctx.res, 200, {
      success: true,
      csrf_token: csrf,
      expires_at: new Date(exp * 1000).toISOString(),
      admin: { id: user.id, email: user.email, full_name: user.full_name, role: user.role },
    });
  });

  router.post("/admin/api/auth/logout", async (ctx) => {
    ctx.res.setHeader("Set-Cookie", buildAdminCookieHeader(ctx.req, "", 0));
    sendJson(ctx.res, 200, { success: true });
  });

  router.get("/admin/api/auth/me", async (ctx) => {
    const { admin, csrf } = await requireAdminSession(ctx, "viewer");
    sendJson(ctx.res, 200, { success: true, admin, csrf_token: csrf });
  });

  /* --------------------- 1. Dashboard Overview --------------------- */
  router.get("/admin/api/dashboard", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const days = Number(ctx.searchParams.get("days") || 30);
    const data = await getDashboardOverview({ days });
    sendJson(ctx.res, 200, { success: true, ...data });
  });

  /* --------------------- 2 & 6. Providers & Health --------------------- */
  router.get("/admin/api/providers", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const { rows } = await query(
      `SELECT p.*,
         count(k.id)::int AS total_keys,
         count(k.id) FILTER (WHERE k.is_enabled AND k.status = 'active')::int AS active_keys,
         count(k.id) FILTER (WHERE k.status = 'cooldown')::int AS cooldown_keys,
         count(k.id) FILTER (WHERE k.status = 'quota_exhausted')::int AS quota_exhausted_keys,
         count(k.id) FILTER (WHERE k.status = 'invalid')::int AS invalid_keys,
         (SELECT count(*)::int FROM ai_models m WHERE m.provider_id = p.id AND m.is_enabled) AS enabled_models
       FROM ai_providers p
       LEFT JOIN ai_api_keys k ON k.provider_id = p.id
       GROUP BY p.id
       ORDER BY p.priority ASC, p.id ASC`,
    );
    sendJson(ctx.res, 200, {
      success: true,
      providers: rows,
      registered_adapters: providerRegistry.listCodes(),
    });
  });

  router.patch("/admin/api/providers/{code}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const code = sanitizeString(ctx.params.code, 40).toLowerCase();
    const existing = await queryOne("SELECT * FROM ai_providers WHERE code = $1", [code]);
    if (!existing) throw new NotFoundError("Provider not found.");

    const body = await readJsonBody(ctx.req);
    const baseUrl =
      body.base_url !== undefined ? sanitizeString(body.base_url, 400).replace(/\/+$/, "") : existing.base_url;
    if (!/^https?:\/\/.+/i.test(baseUrl)) {
      throw new ValidationError("base_url must be a valid http(s) URL.");
    }

    // Preserve strict Groq primary / Gemini secondary rule (Part 1 §3)
    const enforcedRole =
      code === PROVIDER_CODES.GROQ ? "primary" : code === PROVIDER_CODES.GEMINI ? "secondary" : existing.role;
    const enforcedPriority =
      code === PROVIDER_CODES.GROQ ? 1 : code === PROVIDER_CODES.GEMINI ? 2 : Math.max(3, Number(body.priority ?? existing.priority));

    const updated = await queryOne(
      `UPDATE ai_providers
       SET
         name = $2,
         role = $3,
         priority = $4,
         base_url = $5,
         timeout_ms = $6,
         max_retries = $7,
         supports_streaming = $8,
         is_enabled = $9,
         failure_threshold = $10,
         failure_window_seconds = $11,
         cooldown_seconds = $12,
         half_open_success_threshold = $13,
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        existing.id,
        body.name !== undefined ? sanitizeString(body.name, 120) || existing.name : existing.name,
        enforcedRole,
        enforcedPriority,
        baseUrl,
        Math.max(500, Math.min(120_000, Math.trunc(Number(body.timeout_ms ?? existing.timeout_ms)))),
        Math.max(0, Math.min(6, Math.trunc(Number(body.max_retries ?? existing.max_retries)))),
        body.supports_streaming !== undefined ? Boolean(body.supports_streaming) : existing.supports_streaming,
        body.is_enabled !== undefined ? Boolean(body.is_enabled) : existing.is_enabled,
        Math.max(1, Math.min(50, Math.trunc(Number(body.failure_threshold ?? existing.failure_threshold)))),
        Math.max(5, Math.min(3600, Math.trunc(Number(body.failure_window_seconds ?? existing.failure_window_seconds)))),
        Math.max(1, Math.min(3600, Math.trunc(Number(body.cooldown_seconds ?? existing.cooldown_seconds)))),
        Math.max(1, Math.min(10, Math.trunc(Number(body.half_open_success_threshold ?? existing.half_open_success_threshold)))),
      ],
    );

    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "provider.update",
      resourceType: "provider",
      resourceId: code,
      ipAddress: ctx.ip,
      detail: { is_enabled: updated.is_enabled, timeout_ms: updated.timeout_ms },
    });

    sendJson(ctx.res, 200, { success: true, provider: updated });
  });

  router.post("/admin/api/providers/{code}/test", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const code = sanitizeString(ctx.params.code, 40).toLowerCase();
    const p = await queryOne("SELECT * FROM ai_providers WHERE code = $1", [code]);
    if (!p) throw new NotFoundError("Provider not found.");
    const adapter = providerRegistry.get(code);
    if (!adapter) throw new ValidationError(`No adapter registered for "${code}".`);

    const key = await selectNextEligibleKey(p.id);
    if (!key) {
      sendJson(ctx.res, 200, {
        success: true,
        result: {
          ok: false,
          provider: code,
          status: "unconfigured",
          message: `No active API key available in ${code} key pool. Add or reactivate a key first.`,
        },
      });
      return;
    }

    const topModel = await queryOne(
      "SELECT model_identifier FROM ai_models WHERE provider_id = $1 AND is_enabled = TRUE ORDER BY priority ASC LIMIT 1",
      [p.id],
    );
    const probe = await adapter.testConnection(key.secret, {
      baseUrl: p.base_url,
      model: topModel?.model_identifier ?? null,
      timeoutMs: Math.min(p.timeout_ms || 12_000, 15_000),
    });

    if (probe.ok) {
      await recordProviderSuccess(code, { latencyMs: probe.latencyMs, requestId: ctx.requestId });
    } else if (["provider_unavailable", "provider_internal", "timeout", "network_error"].includes(probe.errorClass)) {
      await recordProviderFailure(code, {
        errorClass: probe.errorClass,
        httpStatus: probe.httpStatus,
        message: probe.message,
        requestId: ctx.requestId,
      });
    }

    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "provider.test",
      resourceType: "provider",
      resourceId: code,
      ipAddress: ctx.ip,
      detail: { ok: probe.ok, latencyMs: probe.latencyMs, keyAlias: key.label },
    });

    sendJson(ctx.res, 200, { success: true, result: { ...probe, tested_key_alias: key.label } });
  });

  router.post("/admin/api/providers/{code}/reset-circuit", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const code = sanitizeString(ctx.params.code, 40).toLowerCase();
    const updated = await resetProviderCircuit(code, ctx.requestId);
    if (!updated) throw new NotFoundError("Provider not found.");
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "provider.circuit_reset",
      resourceType: "provider",
      resourceId: code,
      ipAddress: ctx.ip,
    });
    sendJson(ctx.res, 200, { success: true, provider: updated });
  });

  /* --------------------- 3. API Key Management (Masked) --------------------- */
  router.get("/admin/api/keys", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const provider = ctx.searchParams.get("provider") || null;
    const keys = await listApiKeys(provider);
    sendJson(ctx.res, 200, { success: true, keys });
  });

  router.post("/admin/api/keys", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const body = await readJsonBody(ctx.req);
    const created = await addApiKey({
      providerCode: body.provider_code,
      label: body.label,
      apiKey: body.api_key,
      priority: body.priority ?? 10,
      isEnabled: body.is_enabled !== false,
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "api_key.create",
      resourceType: "ai_api_key",
      resourceId: String(created.id),
      ipAddress: ctx.ip,
      detail: { provider: created.provider_code, label: created.label, masked: created.masked_key },
    });
    sendJson(ctx.res, 201, { success: true, key: created });
  });

  router.patch("/admin/api/keys/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const body = await readJsonBody(ctx.req);
    const updated = await updateApiKey(ctx.params.id, {
      label: body.label,
      priority: body.priority,
      isEnabled: body.is_enabled,
      apiKey: body.api_key,
      reactivate: Boolean(body.reactivate),
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "api_key.update",
      resourceType: "ai_api_key",
      resourceId: String(updated.id),
      ipAddress: ctx.ip,
      detail: { label: updated.label, status: updated.status, replaced_secret: Boolean(body.api_key) },
    });
    sendJson(ctx.res, 200, { success: true, key: updated });
  });

  router.delete("/admin/api/keys/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const removed = await deleteApiKey(ctx.params.id);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "api_key.delete",
      resourceType: "ai_api_key",
      resourceId: String(removed.id),
      ipAddress: ctx.ip,
      detail: { label: removed.label, masked: removed.masked_key },
    });
    sendJson(ctx.res, 200, { success: true, removed });
  });

  router.post("/admin/api/keys/{id}/test", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const result = await testRegisteredApiKey(ctx.params.id);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "api_key.test",
      resourceType: "ai_api_key",
      resourceId: String(ctx.params.id),
      ipAddress: ctx.ip,
      detail: { ok: result.ok, provider: result.provider, latencyMs: result.latencyMs },
    });
    sendJson(ctx.res, 200, { success: true, result });
  });

  router.post("/admin/api/keys/recover", async (ctx) => {
    await requireAdminSession(ctx, "ai_operator");
    const recovered = await recoverEligibleKeys();
    sendJson(ctx.res, 200, { success: true, recovered });
  });

  /* --------------------- 4. Model Configuration --------------------- */
  router.get("/admin/api/models", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const models = await listModels(ctx.searchParams.get("provider") || null);
    sendJson(ctx.res, 200, { success: true, models });
  });

  router.post("/admin/api/models", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const body = await readJsonBody(ctx.req);
    const out = await createModel({
      providerCode: body.provider_code,
      modelIdentifier: body.model_identifier,
      displayName: body.display_name,
      priority: body.priority,
      maxContextTokens: body.max_context_tokens,
      maxOutputTokens: body.max_output_tokens,
      defaultTemperature: body.default_temperature,
      useForSummarization: body.use_for_summarization,
      isEnabled: body.is_enabled !== false,
      verifyBeforeActivate: Boolean(body.verify_before_activate),
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "model.create",
      resourceType: "ai_model",
      resourceId: String(out.model.id),
      ipAddress: ctx.ip,
      detail: { model: out.model.model_identifier },
    });
    sendJson(ctx.res, 201, { success: true, ...out });
  });

  router.patch("/admin/api/models/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const body = await readJsonBody(ctx.req);
    const out = await updateModel(ctx.params.id, body);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "model.update",
      resourceType: "ai_model",
      resourceId: String(out.model.id),
      ipAddress: ctx.ip,
      detail: { priority: out.model.priority, is_enabled: out.model.is_enabled },
    });
    sendJson(ctx.res, 200, { success: true, ...out });
  });

  router.post("/admin/api/models/{id}/verify", async (ctx) => {
    await requireAdminSession(ctx, "ai_operator");
    const result = await verifyModelViaProviderApi(ctx.params.id);
    sendJson(ctx.res, 200, { success: true, result });
  });

  router.delete("/admin/api/models/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const removed = await deleteModel(ctx.params.id);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "model.delete",
      resourceType: "ai_model",
      resourceId: String(removed.id),
      ipAddress: ctx.ip,
      detail: { model: removed.model_identifier },
    });
    sendJson(ctx.res, 200, { success: true, removed });
  });

  /* --------------------- 5, 7, 11, 12. Monitoring & Logs --------------------- */
  router.get("/admin/api/rotations", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const [keys, events] = await Promise.all([
      listApiKeys(),
      listRotationEvents(Number(ctx.searchParams.get("limit") || 80)),
    ]);
    sendJson(ctx.res, 200, { success: true, keys, events });
  });

  router.get("/admin/api/failovers", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const events = await listFailoverEvents(Number(ctx.searchParams.get("limit") || 80));
    sendJson(ctx.res, 200, { success: true, events });
  });

  router.get("/admin/api/errors", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const logs = await listErrorLogs({
      provider: ctx.searchParams.get("provider") || null,
      errorClass: ctx.searchParams.get("error_class") || null,
      limit: Number(ctx.searchParams.get("limit") || 100),
    });
    sendJson(ctx.res, 200, { success: true, logs });
  });

  router.get("/admin/api/usage/export", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const days = Math.max(1, Math.min(365, Number(ctx.searchParams.get("days") || 30)));
    const { rows } = await query(
      `SELECT request_id, endpoint, provider_code, model_identifier, api_key_alias,
              attempt_number, success, http_status, error_class, input_tokens,
              output_tokens, latency_ms, failover_from, created_at
       FROM ai_request_logs
       WHERE created_at >= NOW() - ($1 || ' days')::interval
       ORDER BY id DESC LIMIT 5000`,
      [String(days)],
    );
    sendCsv(
      ctx.res,
      `ossz-ai-usage-${days}d.csv`,
      rows,
      ["request_id", "endpoint", "provider_code", "model_identifier", "api_key_alias", "attempt_number", "success", "http_status", "error_class", "input_tokens", "output_tokens", "latency_ms", "failover_from", "created_at"],
    );
  });

  /* --------------------- 8. Conversations --------------------- */
  router.get("/admin/api/conversations", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const q = sanitizeString(ctx.searchParams.get("q") || "", 120);
    const status = sanitizeString(ctx.searchParams.get("status") || "", 20);
    const limit = Math.max(1, Math.min(100, Number(ctx.searchParams.get("limit") || 40)));
    const conds = ["c.deleted_at IS NULL"];
    const params = [];
    if (status && status !== "all") {
      params.push(status);
      conds.push(`c.status = $${params.length}`);
    }
    if (q) {
      params.push(`%${q}%`);
      const idx = params.length;
      conds.push(`(c.title ILIKE $${idx} OR c.external_customer_id ILIKE $${idx} OR c.id::text ILIKE $${idx})`);
    }
    params.push(limit);
    const { rows } = await query(
      `SELECT c.id, c.title, c.visitor_type, c.external_customer_id, c.language,
              c.status, c.message_count, c.last_provider, c.last_model,
              c.escalated_at, c.last_message_at, c.expires_at, c.created_at,
              a.name AS client_name,
              (SELECT count(*)::int FROM ai_feedback f WHERE f.conversation_id = c.id) AS feedback_count
       FROM ai_conversations c
       INNER JOIN ai_client_apps a ON a.id = c.client_app_id
       WHERE ${conds.join(" AND ")}
       ORDER BY c.last_message_at DESC
       LIMIT $${params.length}`,
      params,
    );
    sendJson(ctx.res, 200, { success: true, conversations: rows });
  });

  router.get("/admin/api/conversations/{id}", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const conv = await queryOne(
      "SELECT * FROM ai_conversations WHERE id = $1 AND deleted_at IS NULL",
      [ctx.params.id],
    );
    if (!conv) throw new NotFoundError("Conversation not found.");
    const [messages, fb] = await Promise.all([
      getConversationMessages(conv.id, { limit: 200 }),
      query("SELECT * FROM ai_feedback WHERE conversation_id = $1 ORDER BY id DESC", [conv.id]),
    ]);
    sendJson(ctx.res, 200, { success: true, conversation: conv, messages, feedback: fb.rows });
  });

  router.delete("/admin/api/conversations/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const hard = ctx.searchParams.get("hard") === "1";
    const result = await deleteConversation({
      conversationId: ctx.params.id,
      clientAppId: 0,
      hardDelete: hard,
      allowAdmin: true,
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "admin.conversation_delete",
      resourceType: "conversation",
      resourceId: ctx.params.id,
      ipAddress: ctx.ip,
      detail: { hard },
    });
    sendJson(ctx.res, 200, { success: true, ...result });
  });

  /* --------------------- 9. Knowledge Base --------------------- */
  async function defaultClientId(raw) {
    const n = Math.trunc(Number(raw || 0));
    if (n > 0) return n;
    const first = await queryOne("SELECT id FROM ai_client_apps ORDER BY id ASC LIMIT 1");
    return first?.id ?? 1;
  }

  router.get("/admin/api/knowledge", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const clientAppId = await defaultClientId(ctx.searchParams.get("client_app_id"));
    const [entries, documents, fallbacks] = await Promise.all([
      listKnowledgeEntries({
        clientAppId,
        category: ctx.searchParams.get("category") || null,
        locale: ctx.searchParams.get("locale") || null,
        q: ctx.searchParams.get("q") || null,
        includeInactive: true,
        limit: Number(ctx.searchParams.get("limit") || 100),
      }),
      listKnowledgeDocuments(clientAppId),
      listFallbacks(clientAppId),
    ]);
    sendJson(ctx.res, 200, {
      success: true,
      categories: KNOWLEDGE_CATEGORIES,
      ...entries,
      documents,
      fallbacks,
    });
  });

  router.post("/admin/api/knowledge", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const body = await readJsonBody(ctx.req);
    const clientAppId = await defaultClientId(body.client_app_id);
    const entry = await createKnowledgeEntry({
      clientAppId,
      categorySlug: body.category_slug,
      title: body.title,
      locale: body.locale,
      summary: body.summary,
      content: body.content,
      structuredData: body.structured_data,
      tags: body.tags,
      sourceType: body.source_type || "manual",
      priorityWeight: body.priority_weight,
      isActive: body.is_active !== false,
      effectiveFrom: body.effective_from || null,
      effectiveUntil: body.effective_until || null,
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "knowledge.create",
      resourceType: "knowledge_entry",
      resourceId: String(entry.id),
      ipAddress: ctx.ip,
      detail: { title: entry.title, category: entry.category_slug },
    });
    sendJson(ctx.res, 201, { success: true, entry });
  });

  router.patch("/admin/api/knowledge/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const body = await readJsonBody(ctx.req);
    const entry = await updateKnowledgeEntry(ctx.params.id, body);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "knowledge.update",
      resourceType: "knowledge_entry",
      resourceId: String(entry.id),
      ipAddress: ctx.ip,
      detail: { title: entry.title },
    });
    sendJson(ctx.res, 200, { success: true, entry });
  });

  router.delete("/admin/api/knowledge/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const removed = await deleteKnowledgeEntry(ctx.params.id);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "knowledge.delete",
      resourceType: "knowledge_entry",
      resourceId: String(removed.id),
      ipAddress: ctx.ip,
      detail: { title: removed.title },
    });
    sendJson(ctx.res, 200, { success: true, removed });
  });

  router.post("/admin/api/knowledge/documents", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const { fields, files } = await readMultipartBody(ctx.req);
    const file = files.file;
    if (!file) throw new ValidationError("file upload field is required.");
    const clientAppId = await defaultClientId(fields.client_app_id);
    const doc = await ingestKnowledgeDocument({
      clientAppId,
      originalName: file.filename,
      mimeType: file.mimeType,
      buffer: file.buffer,
      categorySlug: fields.category_slug || "document",
      locale: fields.locale || "both",
      tags: fields.tags || "",
      uploadedBy: admin.id,
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "knowledge.document_upload",
      resourceType: "knowledge_document",
      resourceId: String(doc.id),
      ipAddress: ctx.ip,
      detail: { name: doc.original_name, chunks: doc.chunk_count },
    });
    sendJson(ctx.res, 201, { success: true, document: doc });
  });

  router.delete("/admin/api/knowledge/documents/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const removed = await deleteKnowledgeDocument(ctx.params.id);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "knowledge.document_delete",
      resourceType: "knowledge_document",
      resourceId: String(removed.id),
      ipAddress: ctx.ip,
    });
    sendJson(ctx.res, 200, { success: true, removed });
  });

  router.post("/admin/api/knowledge/test-retrieval", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const body = await readJsonBody(ctx.req);
    const clientAppId = await defaultClientId(body.client_app_id);
    const res = await retrieveKnowledge({
      clientAppId,
      queryText: sanitizeString(body.query, 400),
      locale: body.locale === "fr" ? "fr" : "en",
      category: body.category || null,
      topK: Number(body.top_k || 5),
    });
    sendJson(ctx.res, 200, { success: true, ...res });
  });

  router.post("/admin/api/knowledge/fallbacks", async (ctx) => {
    await requireAdminSession(ctx, "knowledge_editor");
    const body = await readJsonBody(ctx.req);
    const clientAppId = await defaultClientId(body.client_app_id);
    const saved = await saveFallback({
      clientAppId,
      intentKey: body.intent_key || "default",
      locale: body.locale === "fr" ? "fr" : "en",
      message: body.message,
      suggestEscalation: body.suggest_escalation !== false,
      isActive: body.is_active !== false,
    });
    sendJson(ctx.res, 200, { success: true, fallback: saved });
  });

  /* --------------------- 10. System Instructions --------------------- */
  router.get("/admin/api/instructions", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const profiles = await listInstructionProfiles();
    sendJson(ctx.res, 200, { success: true, profiles });
  });

  router.post("/admin/api/instructions", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const body = await readJsonBody(ctx.req);
    const clientAppId = await defaultClientId(body.client_app_id);
    const maxVer = await queryOne(
      "SELECT coalesce(max(version), 0)::int AS v FROM ai_instruction_profiles WHERE client_app_id = $1",
      [clientAppId],
    );
    const nextVer = (maxVer?.v ?? 0) + 1;
    const activate = body.is_active !== false;
    if (activate) {
      await query("UPDATE ai_instruction_profiles SET is_active = FALSE WHERE client_app_id = $1", [
        clientAppId,
      ]);
    }
    const created = await queryOne(
      `INSERT INTO ai_instruction_profiles (
        client_app_id, name, version, is_active, personality, tone, response_length,
        max_response_tokens, language_behaviour, business_instructions,
        knowledge_retrieval_behaviour, escalation_rules, restricted_topics,
        response_formatting, updated_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING *`,
      [
        clientAppId,
        sanitizeString(body.name || `Profile v${nextVer}`, 140),
        nextVer,
        activate,
        sanitizeString(body.personality, 2000),
        sanitizeString(body.tone, 1500),
        ["concise", "balanced", "detailed"].includes(body.response_length)
          ? body.response_length
          : "balanced",
        Math.max(64, Math.min(2048, Math.trunc(Number(body.max_response_tokens || 650)))),
        sanitizeString(body.language_behaviour, 1500),
        sanitizeString(body.business_instructions, 3000),
        sanitizeString(body.knowledge_retrieval_behaviour, 2000),
        sanitizeString(body.escalation_rules, 2000),
        sanitizeString(body.restricted_topics, 2000),
        sanitizeString(body.response_formatting, 1500),
        admin.id,
      ],
    );
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "instructions.save",
      resourceType: "instruction_profile",
      resourceId: String(created.id),
      ipAddress: ctx.ip,
      detail: { version: nextVer, active: activate },
    });
    sendJson(ctx.res, 201, { success: true, profile: created });
  });

  router.post("/admin/api/instructions/{id}/activate", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "knowledge_editor");
    const target = await queryOne("SELECT id, client_app_id, version FROM ai_instruction_profiles WHERE id = $1", [
      Math.trunc(Number(ctx.params.id)),
    ]);
    if (!target) throw new NotFoundError("Instruction profile not found.");
    await query("UPDATE ai_instruction_profiles SET is_active = FALSE WHERE client_app_id = $1", [
      target.client_app_id,
    ]);
    await query("UPDATE ai_instruction_profiles SET is_active = TRUE, updated_at = NOW() WHERE id = $1", [
      target.id,
    ]);
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "instructions.activate",
      resourceType: "instruction_profile",
      resourceId: String(target.id),
      ipAddress: ctx.ip,
      detail: { version: target.version },
    });
    sendJson(ctx.res, 200, { success: true });
  });

  /* --------------------- 13. API Configuration & Client Apps --------------------- */
  router.get("/admin/api/clients", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const [appsRes, keysRes, settingsRes] = await Promise.all([
      query("SELECT * FROM ai_client_apps ORDER BY id ASC"),
      query(
        `SELECT k.id, k.client_app_id, k.label, k.key_prefix, k.key_last4, k.scopes,
                k.is_active, k.last_used_at, k.expires_at, k.created_at,
                a.slug AS app_slug, a.name AS app_name
         FROM ai_client_api_keys k
         INNER JOIN ai_client_apps a ON a.id = k.client_app_id
         ORDER BY k.id DESC`,
      ),
      getAllEngineSettings(),
    ]);
    sendJson(ctx.res, 200, {
      success: true,
      apps: appsRes.rows,
      keys: keysRes.rows.map((k) => ({
        ...k,
        masked_key: formatMaskedKey(k.key_prefix, k.key_last4),
      })),
      available_scopes: API_SCOPES,
      settings: settingsRes.rows,
    });
  });

  router.post("/admin/api/clients", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "super_admin");
    const body = await readJsonBody(ctx.req);
    const name = sanitizeString(body.name, 160);
    const slug = sanitizeString(body.slug || name, 80)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!name || !slug) throw new ValidationError("Client application name and slug are required.");

    const app = await queryOne(
      `INSERT INTO ai_client_apps (slug, name, description, rate_limit_per_min, default_locale, is_active)
       VALUES ($1,$2,$3,$4,$5,true)
       RETURNING *`,
      [
        slug,
        name,
        sanitizeString(body.description || "", 500),
        Math.max(10, Math.min(10_000, Math.trunc(Number(body.rate_limit_per_min || 120)))),
        body.default_locale === "fr" ? "fr" : "en",
      ],
    );
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "client_app.create",
      resourceType: "client_app",
      resourceId: String(app.id),
      ipAddress: ctx.ip,
      detail: { slug },
    });
    sendJson(ctx.res, 201, { success: true, app });
  });

  router.post("/admin/api/clients/{id}/keys", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "super_admin");
    const appId = Math.trunc(Number(ctx.params.id));
    const app = await queryOne("SELECT id, slug FROM ai_client_apps WHERE id = $1", [appId]);
    if (!app) throw new NotFoundError("Client application not found.");

    const body = await readJsonBody(ctx.req);
    const label = sanitizeString(body.label || "API Key", 120);
    const scopes = Array.isArray(body.scopes) && body.scopes.length > 0
      ? body.scopes.filter((s) => API_SCOPES.includes(s))
      : ["chat:write", "conversations:read", "feedback:write", "escalate:write", "knowledge:read"];

    const gen = generateClientApiKey();
    const row = await queryOne(
      `INSERT INTO ai_client_api_keys (client_app_id, label, key_prefix, key_last4, key_hash, scopes, created_by, is_active)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,true)
       RETURNING id, client_app_id, label, key_prefix, key_last4, scopes, is_active, created_at`,
      [app.id, label, gen.prefix, gen.last4, gen.hash, JSON.stringify(scopes), admin.id],
    );
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "client_key.create",
      resourceType: "client_api_key",
      resourceId: String(row.id),
      ipAddress: ctx.ip,
      detail: { app: app.slug, label },
    });
    // Plaintext token returned ONCE immediately upon creation
    sendJson(ctx.res, 201, {
      success: true,
      key: { ...row, masked_key: formatMaskedKey(row.key_prefix, row.key_last4) },
      plaintext_key_once: gen.plaintext,
    });
  });

  router.delete("/admin/api/clients/keys/{id}", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "super_admin");
    const row = await queryOne(
      "UPDATE ai_client_api_keys SET is_active = FALSE WHERE id = $1 RETURNING id, label",
      [Math.trunc(Number(ctx.params.id))],
    );
    if (!row) throw new NotFoundError("Client API key not found.");
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "client_key.revoke",
      resourceType: "client_api_key",
      resourceId: String(row.id),
      ipAddress: ctx.ip,
    });
    sendJson(ctx.res, 200, { success: true, revoked: row });
  });

  router.patch("/admin/api/settings", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const body = await readJsonBody(ctx.req);
    const allowed = {
      max_attempts_per_request: "integer",
      request_timeout_ms: "integer",
      total_deadline_ms: "integer",
      backoff_base_ms: "integer",
      backoff_cap_ms: "integer",
      default_history_limit: "integer",
      summarize_after_messages: "integer",
      conversation_ttl_days: "integer",
      log_retention_days: "integer",
      kb_top_k: "integer",
      kb_max_context_chars: "integer",
      kb_strict_grounding: "boolean",
      cors_allowed_origins: "json",
      rate_limit_ip_per_min: "integer",
      rate_limit_session_per_min: "integer",
    };
    const updatedKeys = [];
    for (const [k, type] of Object.entries(allowed)) {
      if (body[k] === undefined) continue;
      await upsertEngineSetting(k, body[k], type);
      updatedKeys.push(k);
    }
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "settings.update",
      resourceType: "engine_settings",
      ipAddress: ctx.ip,
      detail: { keys: updatedKeys },
    });
    const all = await getAllEngineSettings();
    sendJson(ctx.res, 200, { success: true, settings: all.rows });
  });

  /* --------------------- 14. Security Settings & Maintenance --------------------- */
  router.get("/admin/api/security", async (ctx) => {
    await requireAdminSession(ctx, "viewer");
    const [adminsRes, audits] = await Promise.all([
      query(
        `SELECT id, email, full_name, role, is_active, failed_logins, locked_until, last_login_at, created_at
         FROM ai_admin_users ORDER BY id ASC`,
      ),
      listAuditLogs(100),
    ]);
    sendJson(ctx.res, 200, {
      success: true,
      posture: {
        encryption_cipher: "AES-256-GCM (authenticated)",
        encryption_key_from_env: config.encryptionKeyConfigured,
        session_secret_from_env: config.sessionSecretConfigured,
        node_env: config.nodeEnv,
        secret_log_redaction: true,
        csrf_protection: true,
        cookie_httponly: true,
        cookie_samesite: "Lax",
        independent_database: true,
      },
      admins: adminsRes.rows,
      audit_logs: audits,
    });
  });

  router.post("/admin/api/security/admins", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "super_admin");
    const body = await readJsonBody(ctx.req);
    const email = sanitizeString(body.email, 190).toLowerCase();
    const fullName = sanitizeString(body.full_name, 160);
    const password = String(body.password ?? "");
    const role = ["super_admin", "ai_operator", "knowledge_editor", "viewer"].includes(body.role)
      ? body.role
      : "viewer";
    if (!email || !email.includes("@")) throw new ValidationError("Valid email is required.");
    if (password.length < 10) throw new ValidationError("Password must be at least 10 characters.");

    const created = await queryOne(
      `INSERT INTO ai_admin_users (email, full_name, password_hash, role, is_active)
       VALUES ($1,$2,$3,$4,true)
       RETURNING id, email, full_name, role, is_active, created_at`,
      [email, fullName || email, hashPassword(password), role],
    );
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "admin_user.create",
      resourceType: "admin_user",
      resourceId: String(created.id),
      ipAddress: ctx.ip,
      detail: { email, role },
    });
    sendJson(ctx.res, 201, { success: true, admin: created });
  });

  router.post("/admin/api/security/maintenance", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "ai_operator");
    const summary = await runMaintenanceCycle();
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "maintenance.run",
      ipAddress: ctx.ip,
      detail: summary,
    });
    sendJson(ctx.res, 200, { success: true, summary });
  });

  router.post("/admin/api/security/purge", async (ctx) => {
    const { admin } = await requireAdminSession(ctx, "super_admin");
    const summary = await purgeExpiredData();
    await writeAuditLog({
      requestId: ctx.requestId,
      actorId: String(admin.id),
      actorLabel: admin.email,
      action: "retention.purge",
      ipAddress: ctx.ip,
      detail: summary,
    });
    sendJson(ctx.res, 200, { success: true, summary });
  });
}
