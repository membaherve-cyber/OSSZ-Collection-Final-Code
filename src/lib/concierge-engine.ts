/**
 * OSSZ Storefront ↔ Independent AI Engine (Phase 7).
 *
 * Talks to the engine's documented REST API v1 (`POST /api/v1/chat`) instead of
 * calling any AI provider directly. The engine owns provider selection, key
 * rotation, failover and conversational memory, so swapping Groq for Gemini —
 * or adding a third provider — requires **no change here and none in the UI**.
 *
 * Design rules (Part 4 §12):
 *  - Feature-flagged by `CONCIERGE_ENGINE_URL`. Unset ⇒ this module is inert and
 *    the concierge behaves exactly as it did before Phase 7.
 *  - Fail-open: any timeout, non-2xx, malformed body or missing key returns
 *    `null`, and the caller falls through to the pre-existing Gemini/KB path.
 *    The customer-facing concierge must never break because the engine is down.
 *  - No credentials in client code: the key is read server-side from the
 *    environment and never reaches the browser bundle.
 */

export type EngineOutcome = {
  reply: string;
  escalated: boolean;
  conversationId: string | null;
};

/** Same hand-off heuristic the legacy Gemini path uses, so behaviour matches. */
const ESCALATION_RE = /whatsapp|wa\.me|speak to someone|human|agent|person/i;

const DEFAULT_TIMEOUT_MS = 6000;
const CONVERSATION_TTL_MS = 60 * 60 * 1000;

/**
 * Server-side thread memory: the engine resumes a conversation only when it is
 * given its `conversation_id`, and the storefront's own DB schema is left
 * untouched (Part 4 §12: no changes to business modules). Losing this map
 * (process restart) merely starts a fresh thread — never an error.
 */
const conversationBySession = new Map<string, { id: string; at: number }>();

export function getEngineConfig(): { url: string; key: string; timeoutMs: number; enabled: boolean } {
  const url = (process.env.CONCIERGE_ENGINE_URL ?? "").trim().replace(/\/+$/, "");
  const key = (process.env.CONCIERGE_ENGINE_KEY ?? "").trim();
  const rawTimeout = Number(process.env.CONCIERGE_ENGINE_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TIMEOUT_MS;
  return { url, key, timeoutMs, enabled: url.length > 0 };
}

function rememberConversation(sessionId: string, id: string): void {
  conversationBySession.set(sessionId, { id, at: Date.now() });
  if (conversationBySession.size > 500) {
    const cutoff = Date.now() - CONVERSATION_TTL_MS;
    for (const [k, v] of conversationBySession) {
      if (v.at < cutoff) conversationBySession.delete(k);
    }
  }
}

function recallConversation(sessionId: string): string | null {
  const hit = conversationBySession.get(sessionId);
  if (!hit) return null;
  if (Date.now() - hit.at > CONVERSATION_TTL_MS) {
    conversationBySession.delete(sessionId);
    return null;
  }
  return hit.id;
}

/**
 * Sends one visitor turn to the engine.
 * @returns the normalized reply, or `null` when the engine is disabled or the
 *          call failed — the caller must then use its legacy path.
 */
export async function callEngine(params: {
  message: string;
  locale: string;
  sessionId: string;
}): Promise<EngineOutcome | null> {
  const cfg = getEngineConfig();
  if (!cfg.enabled) return null;

  const conversationId = recallConversation(params.sessionId);

  try {
    const response = await fetch(`${cfg.url}/api/v1/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
        "x-session-id": params.sessionId,
      },
      body: JSON.stringify({
        message: params.message,
        language: params.locale === "fr" ? "fr" : "en",
        session_id: params.sessionId,
        ...(conversationId ? { conversation_id: conversationId } : {}),
        metadata: { source: "ossz-storefront", locale: params.locale },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });

    if (!response.ok) return null;

    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
      message?: unknown;
      conversation_id?: unknown;
      escalated?: unknown;
    } | null;

    const reply = typeof payload?.message === "string" ? payload.message.trim() : "";
    if (!reply || payload?.success === false) return null;

    const nextConversationId = typeof payload?.conversation_id === "string" ? payload.conversation_id : null;
    if (nextConversationId) rememberConversation(params.sessionId, nextConversationId);

    return {
      reply,
      escalated: payload?.escalated === true || ESCALATION_RE.test(reply),
      conversationId: nextConversationId,
    };
  } catch {
    // Timeout, DNS, TLS, malformed JSON — all fail open to the legacy path.
    return null;
  }
}
