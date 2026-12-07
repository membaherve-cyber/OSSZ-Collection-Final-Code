import { config } from "../config/env.mjs";
import { ValidationError } from "../domain/errors.mjs";
import { query } from "../infrastructure/db.mjs";
import { getEngineSetting } from "./settings-service.mjs";
import { detectLanguage } from "./language-detector.mjs";
import { assembleSystemPrompt, getActiveInstructionProfile } from "./prompt-assembler.mjs";
import { getFallbackMessage, retrieveKnowledge } from "./knowledge-service.mjs";
import { executeWithFailover } from "./failover-orchestrator.mjs";
import {
  appendMessage,
  createConversation,
  extractWorkingMemoryPatch,
  getAuthorizedConversation,
  getRecentWindowMessages,
  maybeSummarizeConversation,
} from "./conversation-service.mjs";

const MAX_MESSAGE_CHARS = 4000;

/**
 * High-level reusable Chat Orchestration Use Case powering `POST /api/v1/chat`
 * (supports both standard JSON responses and normalized SSE streaming).
 */
export async function processChatMessage({
  requestId,
  clientApp,
  message,
  conversationId = null,
  sessionId = null,
  externalCustomerId = null,
  languageHint = null,
  preferredModel = null,
  metadata = {},
  stream = false,
  onChunk = null,
}) {
  const cleanMessage = String(message ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

  if (!cleanMessage) {
    throw new ValidationError("message is required and cannot be blank.");
  }
  if (cleanMessage.length > MAX_MESSAGE_CHARS) {
    throw new ValidationError(`message exceeds maximum length of ${MAX_MESSAGE_CHARS} characters.`);
  }

  // 1. Load or create conversation session
  let conversation;
  if (conversationId) {
    conversation = await getAuthorizedConversation({
      conversationId,
      clientAppId: clientApp.id,
      sessionId,
      externalCustomerId,
    });
    if (conversation.status === "expired" || conversation.status === "deleted") {
      conversation = await createConversation({
        clientAppId: clientApp.id,
        sessionId,
        externalCustomerId,
        language: languageHint || conversation.language || clientApp.default_locale || "en",
        metadata,
        parentConversationId: conversation.id,
      });
    }
  } else {
    const initialDetect = detectLanguage(cleanMessage, {
      previousLanguage: languageHint || clientApp.default_locale || "en",
    });
    conversation = await createConversation({
      clientAppId: clientApp.id,
      sessionId,
      externalCustomerId,
      language: initialDetect.language,
      metadata,
    });
  }

  // 2. Bilingual language detection & explicit switch persistence
  const langDetect = detectLanguage(cleanMessage, {
    previousLanguage: conversation.language || languageHint || clientApp.default_locale || "en",
    preferredLanguage: conversation.preferred_language,
  });
  const activeLanguage = langDetect.language;
  const nextPreferred = langDetect.switchedTo ?? conversation.preferred_language;

  // 3. Update structured working memory
  const updatedMemory = extractWorkingMemoryPatch(cleanMessage, conversation.working_memory);
  await query(
    `UPDATE ai_conversations
     SET language = $2, preferred_language = $3, working_memory = $4::jsonb, updated_at = NOW()
     WHERE id = $1`,
    [conversation.id, activeLanguage, nextPreferred, JSON.stringify(updatedMemory)],
  );
  conversation.language = activeLanguage;
  conversation.preferred_language = nextPreferred;
  conversation.working_memory = updatedMemory;

  // 4. Persist incoming user turn
  await appendMessage({
    conversationId: conversation.id,
    requestId,
    role: "user",
    content: cleanMessage,
    language: activeLanguage,
  });

  // 5. Retrieve active instruction profile, recent history, and verified knowledge in parallel
  const historyLimit = Math.max(
    2,
    Number(await getEngineSetting("default_history_limit", config.conversation.defaultHistoryLimit)) || 12,
  );
  const [profile, recentTurns, retrieval, strictGrounding] = await Promise.all([
    getActiveInstructionProfile(clientApp.id),
    getRecentWindowMessages(conversation.id, historyLimit),
    retrieveKnowledge({
      clientAppId: clientApp.id,
      queryText: cleanMessage,
      locale: activeLanguage,
    }),
    getEngineSetting("kb_strict_grounding", true),
  ]);

  const fallback = await getFallbackMessage(
    clientApp.id,
    activeLanguage,
    retrieval.isFactualQuery ? "pricing_availability" : "default",
  );

  // 6. Anti-hallucination guardrail: if strict factual query (price/stock/coupon) has zero KB match,
  //    inject strict fallback instruction (never invent prices or policies).
  const systemPrompt = assembleSystemPrompt({
    profile,
    language: activeLanguage,
    conversationSummary: conversation.summary,
    workingMemory: updatedMemory,
    knowledgeEntries: retrieval.entries,
    fallbackMessage: strictGrounding ? fallback.message : "",
  });

  const maxRespTokens = Math.max(64, Math.min(2048, profile?.max_response_tokens || 650));
  const messagesPayload = recentTurns.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  // 7. Execute through strict GROQ -> GEMINI failover orchestrator
  const completion = await executeWithFailover({
    requestId,
    clientAppId: clientApp.id,
    conversationId: conversation.id,
    endpoint: "/api/v1/chat",
    systemPrompt,
    messages: messagesPayload,
    maxTokens: maxRespTokens,
    preferredModel,
    stream,
    onChunk,
  });

  const sourceRefs = retrieval.entries.map((e) => ({
    id: e.id,
    category: e.category_slug,
    title: e.title,
    score: e.score,
  }));

  // 8. Persist assistant reply & usage metrics
  const assistantMsg = await appendMessage({
    conversationId: conversation.id,
    requestId,
    role: "assistant",
    content: completion.message.content,
    language: activeLanguage,
    providerCode: completion.provider,
    modelIdentifier: completion.model,
    apiKeyId: completion.apiKeyId,
    inputTokens: completion.usage.input_tokens,
    outputTokens: completion.usage.output_tokens,
    latencyMs: completion.latencyMs,
    finishReason: completion.message.finishReason,
    knowledgeSources: sourceRefs,
    failoverUsed: completion.failoverUsed,
  });

  // 9. Trigger rolling summarization when thread exceeds configured limit
  await maybeSummarizeConversation(conversation, requestId).catch(() => {});

  // 10. Return exact provider-independent normalized REST API v1 contract (Part 3 §8)
  return {
    success: true,
    request_id: requestId,
    conversation_id: conversation.id,
    message_id: assistantMsg.id,
    provider: completion.provider,
    model: completion.model,
    message: completion.message.content,
    language: activeLanguage,
    usage: {
      input_tokens: completion.usage.input_tokens,
      output_tokens: completion.usage.output_tokens,
    },
    failover_used: completion.failoverUsed,
    latency_ms: completion.latencyMs,
    sources: sourceRefs,
  };
}
