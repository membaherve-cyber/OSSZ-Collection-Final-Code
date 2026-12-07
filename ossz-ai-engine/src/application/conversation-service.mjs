import crypto from "node:crypto";
import { config } from "../config/env.mjs";
import { CONVERSATION_STATUSES } from "../domain/constants.mjs";
import { ForbiddenError, NotFoundError, ValidationError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import { hashOpaqueToken } from "../infrastructure/crypto.mjs";
import { getEngineSetting } from "./settings-service.mjs";
import { executeWithFailover } from "./failover-orchestrator.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidUuid(id, label = "conversation_id") {
  const clean = String(id ?? "").trim();
  if (!UUID_RE.test(clean)) {
    throw new ValidationError(`Invalid ${label} format (UUID required).`);
  }
  return clean.toLowerCase();
}

/**
 * Extracts deterministic structured working-memory hints (size, budget, name,
 * city, occasion, colour) from user turns so the assistant avoids asking twice.
 */
export function extractWorkingMemoryPatch(message, existing = {}) {
  const text = String(message ?? "");
  const patch = { ...(existing || {}) };

  const sizeMatch = text.match(/\b(?:size|taille)\s*(?:is|est|:)?\s*(XXS|XS|S|M|L|XL|XXL|XXXL|\d{2})\b/i);
  if (sizeMatch) patch.stated_size = sizeMatch[1].toUpperCase();

  const budgetMatch = text.match(/\b(?:budget|under|below|max|moins de|maximum)\s*(?:of|is|de|:)?\s*(\d[\d\s,.]{2,})\s*(?:xaf|fcfa)?\b/i);
  if (budgetMatch) {
    const cleanNum = budgetMatch[1].replace(/[^\d]/g, "");
    if (cleanNum.length >= 4 && cleanNum.length <= 8) patch.budget_xaf = Number(cleanNum);
  }

  const nameMatch = text.match(/\b(?:my name is|i am|je m'appelle|je suis)\s+([A-ZÀ-ÖØ-Ý][a-zà-öø-ÿ'-]{1,24})\b/i);
  if (nameMatch && !/looking|interested|client|here|back|un|une|en/i.test(nameMatch[1])) {
    patch.visitor_name = nameMatch[1];
  }

  const cityMatch = text.match(/\b(Douala|Yaound[eé]|Bafoussam|Bamenda|Limbe|Buea|Kribi|Garoua|Maroua)\b/i);
  if (cityMatch) patch.city = cityMatch[1];

  const occasionMatch = text.match(/\b(wedding|mariage|gala|evening|soir[eé]e|office|bureau|graduation|ceremony|c[eé]r[eé]monie|birthday|anniversaire)\b/i);
  if (occasionMatch) patch.occasion = occasionMatch[1].toLowerCase();

  const orderMatch = text.match(/\b(OSZ-[A-Z0-9]{4,12})\b/i);
  if (orderMatch) patch.order_reference = orderMatch[1].toUpperCase();

  return patch;
}

export async function createConversation({
  clientAppId,
  sessionId = null,
  externalCustomerId = null,
  language = "en",
  metadata = {},
  parentConversationId = null,
}) {
  const ttlDays = Math.max(
    1,
    Number(await getEngineSetting("conversation_ttl_days", config.conversation.ttlDays)) || 30,
  );
  const id = crypto.randomUUID();
  const cleanSession = sessionId ? String(sessionId).trim().slice(0, 128) : "";
  const cleanCustomer = externalCustomerId ? String(externalCustomerId).trim().slice(0, 120) : "";
  const visitorType = cleanCustomer ? "authenticated" : "anonymous";
  const sessionHash = cleanSession ? hashOpaqueToken(cleanSession) : "";
  const safeLang = language === "fr" ? "fr" : "en";
  const expiresAt = new Date(Date.now() + ttlDays * 86400_000);
  const safeMeta = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};

  return queryOne(
    `INSERT INTO ai_conversations
      (id, client_app_id, session_token_hash, external_customer_id, visitor_type,
       visitor_metadata, language, status, parent_conversation_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'active',$8,$9)
     RETURNING *`,
    [
      id,
      clientAppId,
      sessionHash,
      cleanCustomer,
      visitorType,
      JSON.stringify(safeMeta),
      safeLang,
      parentConversationId,
      expiresAt,
    ],
  );
}

/**
 * Loads a conversation, enforcing multi-tenant isolation & optional session/customer ownership.
 */
export async function getAuthorizedConversation({
  conversationId,
  clientAppId,
  sessionId = null,
  externalCustomerId = null,
  allowAdmin = false,
}) {
  const id = assertValidUuid(conversationId);
  const conv = await queryOne(
    "SELECT * FROM ai_conversations WHERE id = $1 AND deleted_at IS NULL",
    [id],
  );
  if (!conv || (!allowAdmin && conv.client_app_id !== clientAppId)) {
    throw new NotFoundError("Conversation not found.");
  }

  // Mark expired conversations lazily
  if (
    conv.status === CONVERSATION_STATUSES.ACTIVE &&
    conv.expires_at &&
    new Date(conv.expires_at).getTime() <= Date.now()
  ) {
    await query("UPDATE ai_conversations SET status = 'expired', updated_at = NOW() WHERE id = $1", [
      conv.id,
    ]);
    conv.status = CONVERSATION_STATUSES.EXPIRED;
  }

  if (!allowAdmin) {
    const cleanCust = externalCustomerId ? String(externalCustomerId).trim() : "";
    const cleanSessHash = sessionId ? hashOpaqueToken(String(sessionId).trim()) : "";

    // Enforce ownership when conversation is bound to a customer or session token
    if (conv.external_customer_id && cleanCust && conv.external_customer_id !== cleanCust) {
      throw new ForbiddenError("You do not have access to this conversation.");
    }
    if (
      conv.session_token_hash &&
      cleanSessHash &&
      conv.session_token_hash !== cleanSessHash &&
      (!cleanCust || conv.external_customer_id !== cleanCust)
    ) {
      throw new ForbiddenError("Session does not own this conversation.");
    }
    // Promote anonymous session to authenticated when same sessionId supplies externalCustomerId
    if (!conv.external_customer_id && cleanCust && (!conv.session_token_hash || conv.session_token_hash === cleanSessHash)) {
      await query(
        `UPDATE ai_conversations
         SET external_customer_id = $2, visitor_type = 'authenticated', updated_at = NOW()
         WHERE id = $1`,
        [conv.id, cleanCust],
      );
      conv.external_customer_id = cleanCust;
      conv.visitor_type = "authenticated";
    }
  }

  return conv;
}

export async function getConversationMessages(conversationId, { limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const { rows } = await query(
    `SELECT id, conversation_id, request_id, role, content, language,
            provider_code, model_identifier, input_tokens, output_tokens,
            latency_ms, finish_reason, knowledge_sources, failover_used,
            is_fallback_reply, is_summarized, created_at
     FROM ai_messages
     WHERE conversation_id = $1
     ORDER BY id ASC
     LIMIT $2 OFFSET $3`,
    [conversationId, safeLimit, safeOffset],
  );
  return rows;
}

export async function getRecentWindowMessages(conversationId, limit = 12) {
  const safeLimit = Math.max(2, Math.min(60, Math.trunc(Number(limit) || 12)));
  const { rows } = await query(
    `SELECT id, role, content, language, created_at
     FROM (
       SELECT id, role, content, language, created_at
       FROM ai_messages
       WHERE conversation_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [conversationId, safeLimit],
  );
  return rows;
}

export async function appendMessage({
  conversationId,
  requestId = "",
  role,
  content,
  language = "en",
  providerCode = "",
  modelIdentifier = "",
  apiKeyId = null,
  inputTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  finishReason = "",
  knowledgeSources = [],
  failoverUsed = false,
  isFallbackReply = false,
}) {
  const row = await queryOne(
    `INSERT INTO ai_messages
      (conversation_id, request_id, role, content, language, provider_code, model_identifier,
       api_key_id, input_tokens, output_tokens, latency_ms, finish_reason, knowledge_sources,
       failover_used, is_fallback_reply)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15)
     RETURNING *`,
    [
      conversationId,
      requestId,
      role,
      String(content ?? ""),
      language === "fr" ? "fr" : "en",
      providerCode,
      modelIdentifier,
      apiKeyId,
      Math.max(0, Math.trunc(inputTokens || 0)),
      Math.max(0, Math.trunc(outputTokens || 0)),
      Math.max(0, Math.round(latencyMs || 0)),
      finishReason,
      JSON.stringify(knowledgeSources || []),
      Boolean(failoverUsed),
      Boolean(isFallbackReply),
    ],
  );

  const ttlDays = Math.max(
    1,
    Number(await getEngineSetting("conversation_ttl_days", config.conversation.ttlDays)) || 30,
  );
  await query(
    `UPDATE ai_conversations
     SET
       message_count = message_count + 1,
       last_message_at = NOW(),
       expires_at = NOW() + ($2 || ' days')::interval,
       title = CASE WHEN title = '' AND $3 = 'user' THEN left($4, 90) ELSE title END,
       last_provider = CASE WHEN $5 <> '' THEN $5 ELSE last_provider END,
       last_model = CASE WHEN $6 <> '' THEN $6 ELSE last_model END,
       updated_at = NOW()
     WHERE id = $1`,
    [conversationId, String(ttlDays), role, String(content ?? "").trim(), providerCode, modelIdentifier],
  );

  return row;
}

/**
 * Automatically summarizes older messages once a conversation exceeds
 * `summarize_after_messages`, preserving a compact rolling summary with deterministic
 * fallback when no provider key is available.
 */
export async function maybeSummarizeConversation(conversation, requestId = "summarize") {
  const [historyLimit, threshold] = await Promise.all([
    getEngineSetting("default_history_limit", config.conversation.defaultHistoryLimit),
    getEngineSetting("summarize_after_messages", config.conversation.summarizeAfterMessages),
  ]);
  const keepRecent = Math.max(4, Math.trunc(Number(historyLimit) || 12));
  const triggerAt = Math.max(keepRecent + 2, Math.trunc(Number(threshold) || 16));

  const { rows: unsummarized } = await query(
    `SELECT id, role, content
     FROM ai_messages
     WHERE conversation_id = $1 AND is_summarized = FALSE
     ORDER BY id ASC`,
    [conversation.id],
  );
  if (unsummarized.length < triggerAt) return false;

  const toCompress = unsummarized.slice(0, unsummarized.length - keepRecent);
  if (toCompress.length < 2) return false;

  const transcript = toCompress
    .map((m) => `${m.role === "assistant" ? "Assistant" : "Visitor"}: ${m.content.slice(0, 400)}`)
    .join("\n");

  let nextSummary = "";
  try {
    const out = await executeWithFailover({
      requestId: `${requestId}-sum`,
      clientAppId: conversation.client_app_id,
      conversationId: conversation.id,
      endpoint: "internal/summarize",
      systemPrompt:
        "Produce a crisp 3-5 sentence factual summary capturing the visitor's preferences, questions already asked, answers given, sizes/budget/references mentioned, and unresolved needs. Omit filler.",
      messages: [
        {
          role: "user",
          content: conversation.summary
            ? `Existing summary:\n${conversation.summary}\n\nNew turns to incorporate:\n${transcript}`
            : `Summarize these conversation turns:\n${transcript}`,
        },
      ],
      maxTokens: 220,
      temperature: 0.2,
      summarization: true,
      maxAttemptsOverride: 2,
    });
    nextSummary = out.message.content.slice(0, 2000);
  } catch {
    // Deterministic extractive fallback if providers are unreachable
    const snippet = toCompress
      .filter((m) => m.role === "user")
      .map((m) => m.content.trim().slice(0, 140))
      .join(" | ");
    nextSummary = [conversation.summary, `Earlier visitor topics: ${snippet}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 2000);
  }

  const ids = toCompress.map((m) => m.id);
  await query("UPDATE ai_messages SET is_summarized = TRUE WHERE id = ANY($1::int[])", [ids]);
  await query(
    `UPDATE ai_conversations
     SET summary = $2, summary_message_count = summary_message_count + $3, updated_at = NOW()
     WHERE id = $1`,
    [conversation.id, nextSummary, ids.length],
  );
  return true;
}

export async function restartConversation({ conversationId, clientAppId, sessionId, externalCustomerId }) {
  const prev = await getAuthorizedConversation({
    conversationId,
    clientAppId,
    sessionId,
    externalCustomerId,
  });
  await query(
    "UPDATE ai_conversations SET status = 'restarted', updated_at = NOW() WHERE id = $1",
    [prev.id],
  );
  return createConversation({
    clientAppId: prev.client_app_id,
    sessionId,
    externalCustomerId: externalCustomerId || prev.external_customer_id || null,
    language: prev.preferred_language || prev.language || "en",
    metadata: prev.visitor_metadata ?? {},
    parentConversationId: prev.id,
  });
}

export async function clearConversationMessages({ conversationId, clientAppId, sessionId, externalCustomerId }) {
  const conv = await getAuthorizedConversation({
    conversationId,
    clientAppId,
    sessionId,
    externalCustomerId,
  });
  await query("DELETE FROM ai_messages WHERE conversation_id = $1", [conv.id]);
  await query(
    `UPDATE ai_conversations
     SET summary = '', summary_message_count = 0, working_memory = '{}'::jsonb,
         message_count = 0, title = '', updated_at = NOW()
     WHERE id = $1`,
    [conv.id],
  );
  return { conversation_id: conv.id, cleared: true };
}

export async function deleteConversation({
  conversationId,
  clientAppId,
  sessionId = null,
  externalCustomerId = null,
  hardDelete = false,
  allowAdmin = false,
}) {
  const conv = await getAuthorizedConversation({
    conversationId,
    clientAppId,
    sessionId,
    externalCustomerId,
    allowAdmin,
  });
  if (hardDelete) {
    await query("DELETE FROM ai_conversations WHERE id = $1", [conv.id]);
  } else {
    await query(
      "UPDATE ai_conversations SET status = 'deleted', deleted_at = NOW(), updated_at = NOW() WHERE id = $1",
      [conv.id],
    );
  }
  return { conversation_id: conv.id, deleted: true, hard: hardDelete };
}

export async function submitFeedback({
  conversationId,
  clientAppId,
  messageId = null,
  rating,
  tags = [],
  comment = "",
  sessionId = null,
  externalCustomerId = null,
}) {
  const conv = await getAuthorizedConversation({
    conversationId,
    clientAppId,
    sessionId,
    externalCustomerId,
  });
  const normRating = String(rating ?? "").trim().toLowerCase();
  if (!["positive", "negative", "1", "2", "3", "4", "5"].includes(normRating)) {
    throw new ValidationError('rating must be "positive", "negative", or "1".."5".');
  }

  let msgRow = null;
  if (messageId) {
    msgRow = await queryOne(
      "SELECT id, provider_code, model_identifier FROM ai_messages WHERE id = $1 AND conversation_id = $2",
      [Math.trunc(Number(messageId)), conv.id],
    );
  }
  const cleanTags = Array.isArray(tags)
    ? tags.map((t) => String(t ?? "").trim().slice(0, 40)).filter(Boolean).slice(0, 10)
    : [];

  return queryOne(
    `INSERT INTO ai_feedback
      (conversation_id, message_id, rating, tags, comment, provider_code, model_identifier)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)
     RETURNING *`,
    [
      conv.id,
      msgRow?.id ?? null,
      normRating,
      JSON.stringify(cleanTags),
      String(comment ?? "").trim().slice(0, 1000),
      msgRow?.provider_code || conv.last_provider || "",
      msgRow?.model_identifier || conv.last_model || "",
    ],
  );
}

export async function escalateConversation({
  conversationId,
  clientApp,
  reason = "",
  sessionId = null,
  externalCustomerId = null,
}) {
  const conv = await getAuthorizedConversation({
    conversationId,
    clientAppId: clientApp.id,
    sessionId,
    externalCustomerId,
  });
  const recent = await getRecentWindowMessages(conv.id, 6);
  const userTopics = recent
    .filter((m) => m.role === "user")
    .map((m) => m.content.trim().slice(0, 160))
    .join(" | ");
  const cleanReason = String(reason ?? "").trim().slice(0, 500) || "Visitor requested human assistance.";
  const handoffSummary = [
    conv.summary ? `Summary: ${conv.summary.slice(0, 350)}` : null,
    userTopics ? `Recent inquiries: ${userTopics}` : null,
    `Reason: ${cleanReason}`,
    `Language: ${conv.language}`,
  ]
    .filter(Boolean)
    .join("\n");

  const updated = await queryOne(
    `UPDATE ai_conversations
     SET
       status = 'escalated',
       escalated_at = COALESCE(escalated_at, NOW()),
       escalation_reason = $2,
       escalation_summary = $3,
       updated_at = NOW()
     WHERE id = $1
     RETURNING id, status, language, escalated_at, escalation_reason, escalation_summary`,
    [conv.id, cleanReason, handoffSummary],
  );

  const esc = clientApp.escalation_config ?? {};
  const waNum = String(esc.whatsapp_primary || "+237694068219").replace(/[^0-9]/g, "");
  return {
    ...updated,
    handoff: {
      channel: esc.channel || "whatsapp",
      whatsapp_primary: esc.whatsapp_primary || "+237694068219",
      whatsapp_url: waNum
        ? `https://wa.me/${waNum}?text=${encodeURIComponent(
            `Hello OSSZ Collection, continuing conversation ${conv.id.slice(0, 8)}. ${cleanReason}`,
          )}`
        : null,
      email: esc.email || "info@osszcollection.com",
    },
  };
}

export async function listReturningVisitorConversations({
  clientAppId,
  sessionId = null,
  externalCustomerId = null,
  limit = 10,
}) {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 10)));
  const cleanCust = externalCustomerId ? String(externalCustomerId).trim() : "";
  const cleanSessHash = sessionId ? hashOpaqueToken(String(sessionId).trim()) : "";
  if (!cleanCust && !cleanSessHash) return [];

  const conds = ["client_app_id = $1", "deleted_at IS NULL", "status <> 'deleted'"];
  const params = [clientAppId];
  if (cleanCust && cleanSessHash) {
    params.push(cleanCust, cleanSessHash);
    conds.push(`(external_customer_id = $2 OR session_token_hash = $3)`);
  } else if (cleanCust) {
    params.push(cleanCust);
    conds.push(`external_customer_id = $2`);
  } else {
    params.push(cleanSessHash);
    conds.push(`session_token_hash = $2`);
  }

  const { rows } = await query(
    `SELECT id, title, language, status, message_count, last_provider, last_model,
            last_message_at, expires_at, created_at
     FROM ai_conversations
     WHERE ${conds.join(" AND ")}
     ORDER BY last_message_at DESC
     LIMIT $${params.length + 1}`,
    [...params, safeLimit],
  );
  return rows;
}

export async function purgeExpiredData() {
  const logDays = Math.max(
    1,
    Number(await getEngineSetting("log_retention_days", config.conversation.logRetentionDays)) || 90,
  );
  const expired = await query(
    `UPDATE ai_conversations
     SET status = 'expired', updated_at = NOW()
     WHERE status = 'active' AND expires_at <= NOW()`,
  );
  const purgedSoftDeleted = await query(
    `DELETE FROM ai_conversations
     WHERE (status = 'deleted' AND deleted_at <= NOW() - INTERVAL '30 days')
        OR (status = 'expired' AND expires_at <= NOW() - INTERVAL '60 days')`,
  );
  const purgedLogs = await query(
    `DELETE FROM ai_request_logs WHERE created_at <= NOW() - ($1 || ' days')::interval`,
    [String(logDays)],
  );
  return {
    expiredMarked: expired.rowCount ?? 0,
    conversationsPurged: purgedSoftDeleted.rowCount ?? 0,
    logsPurged: purgedLogs.rowCount ?? 0,
  };
}
