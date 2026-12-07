/**
 * Common Provider Abstraction Interface (AiProviderInterface).
 *
 * Every AI provider adapter (Groq, Google Gemini, or any future provider) MUST
 * extend this base contract and implement all 8 standardized capabilities:
 *   1. authenticate(apiKey)            — build safe auth headers/context
 *   2. selectModel(candidates, pref)   — select highest-priority eligible model
 *   3. listModels(apiKey, options)     — fetch available models from provider API
 *   4. verifyModelAvailability(...)    — verify a specific model exists/is active
 *   5. completeChat(params)            — execute chat completion, returning normalized DTO
 *   6. streamChat(params, onChunk)     — stream normalized SSE text deltas
 *   7. extractUsage(rawPayload)        — normalize input/output/total tokens
 *   8. classifyError(errOrResp)        — map vendor failure to canonical ErrorClass + actions
 *   9. testConnection(apiKey, opts)    — lightweight active credential test
 *  10. checkHealth(apiKey, opts)       — structured provider health probe
 *
 * The conversational engine NEVER depends on raw Groq or Gemini response shapes.
 */
export class AiProviderInterface {
  /** @returns {string} */
  get code() {
    throw new Error("AiProviderInterface.code must be implemented");
  }

  /** @returns {string} */
  get displayName() {
    throw new Error("AiProviderInterface.displayName must be implemented");
  }

  /** @returns {boolean} */
  get supportsStreaming() {
    return true;
  }

  /** @param {string} _apiKey */
  authenticate(_apiKey) {
    throw new Error("authenticate() must be implemented");
  }

  /**
   * Default deterministic model selector (priority ASC, skipping unavailable models).
   * @param {Array<{model_identifier:string, priority:number, is_enabled:boolean, unavailable_until?:string|Date|null}>} models
   * @param {string|null} [preferredModel]
   * @param {Set<string>} [excludedModels]
   */
  selectModel(models, preferredModel = null, excludedModels = new Set()) {
    const now = Date.now();
    const eligible = models
      .filter((m) => {
        if (!m.is_enabled) return false;
        if (excludedModels.has(m.model_identifier)) return false;
        if (m.unavailable_until) {
          const until = new Date(m.unavailable_until).getTime();
          if (!Number.isNaN(until) && until > now) return false;
        }
        return true;
      })
      .sort((a, b) => a.priority - b.priority || a.id - b.id);

    if (preferredModel) {
      const hit = eligible.find((m) => m.model_identifier === preferredModel);
      if (hit) return hit;
    }
    return eligible[0] ?? null;
  }

  async listModels(_apiKey, _options) {
    throw new Error("listModels() must be implemented");
  }

  async verifyModelAvailability(_apiKey, _modelId, _options) {
    throw new Error("verifyModelAvailability() must be implemented");
  }

  async completeChat(_params) {
    throw new Error("completeChat() must be implemented");
  }

  async streamChat(_params, _onChunk) {
    throw new Error("streamChat() must be implemented");
  }

  extractUsage(_rawPayload) {
    throw new Error("extractUsage() must be implemented");
  }

  classifyError(_context) {
    throw new Error("classifyError() must be implemented");
  }

  async testConnection(_apiKey, _options) {
    throw new Error("testConnection() must be implemented");
  }

  async checkHealth(_apiKey, _options) {
    throw new Error("checkHealth() must be implemented");
  }
}

/**
 * Normalizes any provider completion into the canonical provider-independent DTO.
 */
export function createNormalizedCompletion({
  provider,
  model,
  content,
  finishReason = "stop",
  inputTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  rateLimits = null,
}) {
  const safeInput = Math.max(0, Math.trunc(Number(inputTokens) || 0));
  const safeOutput = Math.max(0, Math.trunc(Number(outputTokens) || 0));
  return {
    provider: String(provider),
    model: String(model),
    message: {
      role: "assistant",
      content: String(content ?? "").trim(),
      finishReason: String(finishReason || "stop"),
    },
    usage: {
      input_tokens: safeInput,
      output_tokens: safeOutput,
      total_tokens: safeInput + safeOutput,
    },
    latencyMs: Math.max(0, Math.round(Number(latencyMs) || 0)),
    rateLimits: rateLimits || null,
  };
}
