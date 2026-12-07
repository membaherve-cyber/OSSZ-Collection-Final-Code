import { ValidationError } from "../domain/errors.mjs";
import { pingDatabase, query } from "../infrastructure/db.mjs";
import { processChatMessage } from "../application/chat-service.mjs";
import {
  clearConversationMessages,
  createConversation,
  deleteConversation,
  escalateConversation,
  getAuthorizedConversation,
  getConversationMessages,
  listReturningVisitorConversations,
  restartConversation,
  submitFeedback,
} from "../application/conversation-service.mjs";
import { listKnowledgeEntries, retrieveKnowledge } from "../application/knowledge-service.mjs";
import { writeAuditLog } from "../application/analytics-service.mjs";
import { readJsonBody, sendJson } from "./router.mjs";
import {
  enforceSessionRateLimit,
  requireClientApiKey,
  sanitizeString,
} from "./middleware.mjs";

function getVisitorContext(ctx, body = {}) {
  const sessionId = sanitizeString(
    body.session_id ?? ctx.req.headers["x-session-id"] ?? ctx.searchParams.get("session_id") ?? "",
    128,
  );
  const externalCustomerId = sanitizeString(
    body.customer_id ??
      body.external_customer_id ??
      ctx.req.headers["x-customer-id"] ??
      ctx.searchParams.get("customer_id") ??
      "",
    120,
  );
  return {
    sessionId: sessionId || null,
    externalCustomerId: externalCustomerId || null,
  };
}

/**
 * Registers all versioned public/client-app REST API v1 endpoints (Part 3 §8 + Part 2 §6D).
 */
export function registerApiV1Routes(router) {
  // 1. GET /api/v1/health — Sanitized public liveness & high-level readiness (NEVER exposes secrets/hosts)
  router.get("/api/v1/health", async (ctx) => {
    let dbOk = false;
    let dbLatencyMs = null;
    let providersSummary = [];
    try {
      dbLatencyMs = await pingDatabase();
      dbOk = true;
      const { rows } = await query(
        `SELECT
           p.code, p.role, p.is_enabled, p.circuit_state, p.last_health_status,
           count(k.id) FILTER (WHERE k.is_enabled = TRUE AND k.status = 'active')::int AS active_keys
         FROM ai_providers p
         LEFT JOIN ai_api_keys k ON k.provider_id = p.id
         GROUP BY p.id
         ORDER BY p.priority ASC`,
      );
      providersSummary = rows.map((r) => ({
        provider: r.code,
        role: r.role,
        enabled: Boolean(r.is_enabled),
        circuit_state: r.circuit_state,
        status: !r.is_enabled
          ? "disabled"
          : r.circuit_state === "OPEN"
            ? "unavailable"
            : r.active_keys === 0
              ? "unconfigured"
              : r.circuit_state === "HALF_OPEN"
                ? "degraded"
                : "operational",
      }));
    } catch {
      dbOk = false;
    }

    const operationalCount = providersSummary.filter((p) => p.status === "operational").length;
    const statusLabel = !dbOk
      ? "unavailable"
      : operationalCount > 0
        ? "healthy"
        : "degraded";

    sendJson(ctx.res, dbOk ? 200 : 503, {
      success: dbOk,
      request_id: ctx.requestId,
      service: "ossz-ai-engine",
      version: "1.0.0",
      status: statusLabel,
      database: { connected: dbOk, latency_ms: dbLatencyMs },
      providers: providersSummary,
      timestamp: new Date().toISOString(),
    });
  });

  // 2. POST /api/v1/chat — Primary normalized chat completion (supports optional SSE streaming)
  router.post("/api/v1/chat", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "chat:write");
    const body = await readJsonBody(ctx.req);
    const { sessionId, externalCustomerId } = getVisitorContext(ctx, body);
    await enforceSessionRateLimit(ctx, externalCustomerId || sessionId || ctx.ip);

    const wantsStream =
      body.stream === true ||
      String(ctx.req.headers.accept || "").toLowerCase().includes("text/event-stream");

    if (typeof body.message !== "string") {
      throw new ValidationError("message must be a string.");
    }
    const rawClean = body.message.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
    if (!rawClean) {
      throw new ValidationError("message is required.");
    }
    if (rawClean.length > 4000) {
      throw new ValidationError("message exceeds maximum length of 4000 characters.");
    }
    const message = rawClean;

    const commonArgs = {
      requestId: ctx.requestId,
      clientApp: auth.clientApp,
      message,
      conversationId: body.conversation_id ? sanitizeString(body.conversation_id, 64) : null,
      sessionId,
      externalCustomerId,
      languageHint: body.language === "fr" ? "fr" : body.language === "en" ? "en" : null,
      preferredModel: body.model ? sanitizeString(body.model, 160) : null,
      metadata: body.metadata && typeof body.metadata === "object" ? body.metadata : {},
    };

    if (!wantsStream) {
      const result = await processChatMessage(commonArgs);
      sendJson(ctx.res, 200, result);
      return;
    }

    // SSE Streaming response
    ctx.res.statusCode = 200;
    ctx.res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    ctx.res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    ctx.res.setHeader("Connection", "keep-alive");

    const writeEvent = (event, data) => {
      if (ctx.res.writableEnded) return;
      ctx.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await processChatMessage({
        ...commonArgs,
        stream: true,
        onChunk: ({ delta, provider, model }) => {
          writeEvent("delta", { delta, provider, model });
        },
      });
      writeEvent("done", result);
      ctx.res.end();
    } catch (err) {
      writeEvent("error", {
        success: false,
        request_id: ctx.requestId,
        error: {
          code: err.code || "STREAM_ERROR",
          message: err.message || "Streaming failed.",
          retryable: Boolean(err.retryable),
        },
      });
      ctx.res.end();
    }
  });

  // 3. POST /api/v1/conversations — Create a new conversation session
  router.post("/api/v1/conversations", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "chat:write");
    const body = await readJsonBody(ctx.req, { optional: true });
    const { sessionId, externalCustomerId } = getVisitorContext(ctx, body);

    const conv = await createConversation({
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
      language: body.language === "fr" ? "fr" : "en",
      metadata: body.metadata && typeof body.metadata === "object" ? body.metadata : {},
    });

    sendJson(ctx.res, 201, {
      success: true,
      request_id: ctx.requestId,
      conversation_id: conv.id,
      status: conv.status,
      language: conv.language,
      visitor_type: conv.visitor_type,
      expires_at: conv.expires_at,
      created_at: conv.created_at,
    });
  });

  // Companion: GET /api/v1/conversations — Retrieve previous conversations for a returning visitor
  router.get("/api/v1/conversations", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "conversations:read");
    const { sessionId, externalCustomerId } = getVisitorContext(ctx);
    const limit = Number(ctx.searchParams.get("limit") || 10);
    const items = await listReturningVisitorConversations({
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
      limit,
    });
    sendJson(ctx.res, 200, {
      success: true,
      request_id: ctx.requestId,
      conversations: items,
    });
  });

  // 4. GET /api/v1/conversations/{id} — Retrieve conversation metadata & paginated message history
  router.get("/api/v1/conversations/{id}", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "conversations:read");
    const { sessionId, externalCustomerId } = getVisitorContext(ctx);
    const conv = await getAuthorizedConversation({
      conversationId: ctx.params.id,
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
    });
    const limit = Number(ctx.searchParams.get("limit") || 50);
    const offset = Number(ctx.searchParams.get("offset") || 0);
    const messages = await getConversationMessages(conv.id, { limit, offset });

    sendJson(ctx.res, 200, {
      success: true,
      request_id: ctx.requestId,
      conversation: {
        conversation_id: conv.id,
        title: conv.title,
        status: conv.status,
        language: conv.language,
        preferred_language: conv.preferred_language,
        visitor_type: conv.visitor_type,
        message_count: conv.message_count,
        summary: conv.summary,
        last_provider: conv.last_provider,
        last_model: conv.last_model,
        escalated_at: conv.escalated_at,
        expires_at: conv.expires_at,
        created_at: conv.created_at,
        updated_at: conv.updated_at,
      },
      messages,
    });
  });

  // Companion controls from Part 2 §6D: restart, clear, delete conversation
  router.post("/api/v1/conversations/{id}/restart", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "chat:write");
    const body = await readJsonBody(ctx.req, { optional: true });
    const { sessionId, externalCustomerId } = getVisitorContext(ctx, body);
    const nextConv = await restartConversation({
      conversationId: ctx.params.id,
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
    });
    sendJson(ctx.res, 201, {
      success: true,
      request_id: ctx.requestId,
      previous_conversation_id: ctx.params.id,
      conversation_id: nextConv.id,
      language: nextConv.language,
      status: nextConv.status,
    });
  });

  router.delete("/api/v1/conversations/{id}/messages", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "chat:write");
    const { sessionId, externalCustomerId } = getVisitorContext(ctx);
    const result = await clearConversationMessages({
      conversationId: ctx.params.id,
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
    });
    sendJson(ctx.res, 200, { success: true, request_id: ctx.requestId, ...result });
  });

  router.delete("/api/v1/conversations/{id}", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "chat:write");
    const { sessionId, externalCustomerId } = getVisitorContext(ctx);
    const result = await deleteConversation({
      conversationId: ctx.params.id,
      clientAppId: auth.clientApp.id,
      sessionId,
      externalCustomerId,
      hardDelete: false,
    });
    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "client_api",
      actorId: String(auth.keyId),
      actorLabel: auth.clientApp.slug,
      action: "conversation.delete",
      resourceType: "conversation",
      resourceId: result.conversation_id,
      ipAddress: ctx.ip,
    });
    sendJson(ctx.res, 200, { success: true, request_id: ctx.requestId, ...result });
  });

  // 5. POST /api/v1/feedback — Submit message/conversation feedback
  router.post("/api/v1/feedback", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "feedback:write");
    const body = await readJsonBody(ctx.req);
    const { sessionId, externalCustomerId } = getVisitorContext(ctx, body);

    const saved = await submitFeedback({
      conversationId: body.conversation_id,
      clientAppId: auth.clientApp.id,
      messageId: body.message_id ?? null,
      rating: body.rating,
      tags: body.tags ?? [],
      comment: sanitizeString(body.comment ?? "", 1000),
      sessionId,
      externalCustomerId,
    });

    sendJson(ctx.res, 201, {
      success: true,
      request_id: ctx.requestId,
      feedback: {
        id: saved.id,
        conversation_id: saved.conversation_id,
        message_id: saved.message_id,
        rating: saved.rating,
        tags: saved.tags,
        created_at: saved.created_at,
      },
    });
  });

  // 6. POST /api/v1/escalate — Escalate conversation to human assistance
  router.post("/api/v1/escalate", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "escalate:write");
    const body = await readJsonBody(ctx.req);
    const { sessionId, externalCustomerId } = getVisitorContext(ctx, body);

    const res = await escalateConversation({
      conversationId: body.conversation_id,
      clientApp: auth.clientApp,
      reason: sanitizeString(body.reason ?? "", 500),
      sessionId,
      externalCustomerId,
    });

    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "client_api",
      actorId: String(auth.keyId),
      actorLabel: auth.clientApp.slug,
      action: "conversation.escalate",
      resourceType: "conversation",
      resourceId: res.id,
      ipAddress: ctx.ip,
      detail: { reason: res.escalation_reason },
    });

    sendJson(ctx.res, 200, {
      success: true,
      request_id: ctx.requestId,
      conversation_id: res.id,
      status: res.status,
      escalated_at: res.escalated_at,
      summary: res.escalation_summary,
      handoff: res.handoff,
    });
  });

  // 7. GET /api/v1/knowledge — Search / list active verified knowledge entries
  router.get("/api/v1/knowledge", async (ctx) => {
    const auth = await requireClientApiKey(ctx, "knowledge:read");
    const category = ctx.searchParams.get("category") || null;
    const locale = ctx.searchParams.get("locale") || null;
    const q = ctx.searchParams.get("q") || null;
    const mode = ctx.searchParams.get("mode") || "list";
    const limit = Number(ctx.searchParams.get("limit") || 25);
    const offset = Number(ctx.searchParams.get("offset") || 0);

    if (mode === "retrieve" && q && q.trim()) {
      const retrieved = await retrieveKnowledge({
        clientAppId: auth.clientApp.id,
        queryText: sanitizeString(q, 400),
        locale: locale === "fr" ? "fr" : "en",
        category,
        topK: limit,
      });
      sendJson(ctx.res, 200, {
        success: true,
        request_id: ctx.requestId,
        mode: "retrieve",
        top_score: retrieved.topScore,
        items: retrieved.entries,
      });
      return;
    }

    const result = await listKnowledgeEntries({
      clientAppId: auth.clientApp.id,
      category,
      locale,
      q: q ? sanitizeString(q, 120) : null,
      includeInactive: false,
      limit,
      offset,
    });

    sendJson(ctx.res, 200, {
      success: true,
      request_id: ctx.requestId,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      items: result.items.map((item) => ({
        id: item.id,
        category: item.category_slug,
        title: item.title,
        slug: item.slug,
        locale: item.locale,
        summary: item.summary,
        content: item.content,
        structured_data: item.structured_data,
        tags: item.tags,
        updated_at: item.updated_at,
      })),
    });
  });
}
