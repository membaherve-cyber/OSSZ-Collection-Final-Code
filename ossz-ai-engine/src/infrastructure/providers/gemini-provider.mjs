import { PROVIDER_CODES } from "../../domain/constants.mjs";
import { AiProviderInterface, createNormalizedCompletion } from "../../domain/contracts.mjs";
import { classifyProviderError, extractRateLimitHeaders } from "../error-classifier.mjs";
import { redactSecrets } from "../crypto.mjs";

const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

/**
 * Production Google Gemini Provider Adapter (SECONDARY / FAILOVER provider).
 * Sends credentials strictly via `x-goog-api-key` header (never query strings)
 * so keys cannot leak into reverse-proxy URL access logs.
 */
export class GeminiProviderAdapter extends AiProviderInterface {
  get code() {
    return PROVIDER_CODES.GEMINI;
  }

  get displayName() {
    return "Google Gemini";
  }

  get supportsStreaming() {
    return true;
  }

  authenticate(apiKey) {
    const clean = String(apiKey ?? "").trim();
    if (!clean) {
      throw classifyProviderError({
        provider: this.code,
        httpStatus: 401,
        rawBody: "Missing Gemini API key.",
      });
    }
    return {
      "x-goog-api-key": clean,
      "content-type": "application/json",
      accept: "application/json",
    };
  }

  extractUsage(rawPayload) {
    const meta = rawPayload?.usageMetadata ?? {};
    const inputTokens = Math.max(0, Math.trunc(Number(meta.promptTokenCount ?? 0) || 0));
    const outputTokens = Math.max(
      0,
      Math.trunc(Number(meta.candidatesTokenCount ?? 0) || 0),
    );
    return {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens:
        Number(meta.totalTokenCount) > 0
          ? Math.trunc(Number(meta.totalTokenCount))
          : inputTokens + outputTokens,
    };
  }

  classifyError(context) {
    return classifyProviderError({ provider: this.code, ...context });
  }

  buildPayload({ messages, systemPrompt, temperature, maxTokens }) {
    const contents = [];
    for (const msg of messages) {
      if (msg.role === "system") continue;
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: String(msg.content ?? "") }],
      });
    }
    if (contents.length === 0) {
      contents.push({ role: "user", parts: [{ text: "" }] });
    }
    const body = {
      contents,
      generationConfig: {
        temperature: Number(temperature),
        maxOutputTokens: Math.max(16, Math.trunc(Number(maxTokens) || 650)),
      },
    };
    if (systemPrompt && systemPrompt.trim()) {
      // Dedicated Gemini systemInstruction field (isolates instructions from user turns)
      body.systemInstruction = {
        parts: [{ text: systemPrompt.trim() }],
      };
    }
    return body;
  }

  async listModels(apiKey, { baseUrl = DEFAULT_GEMINI_BASE, timeoutMs = 10_000 } = {}) {
    const url = `${String(baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/, "")}/models`;
    const headers = this.authenticate(apiKey);
    const start = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw this.classifyError({ error, latencyMs: Math.round(performance.now() - start) });
    }
    const latencyMs = Math.round(performance.now() - start);
    const rateLimits = extractRateLimitHeaders(res.headers);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw this.classifyError({
        httpStatus: res.status,
        rawBody: text,
        headers: res.headers,
        latencyMs,
      });
    }
    const json = await res.json().catch(() => null);
    if (!json || !Array.isArray(json.models)) {
      throw this.classifyError({
        error: new Error("Invalid Gemini /models response payload."),
        latencyMs,
      });
    }
    return {
      models: json.models.map((m) => {
        const rawName = String(m.name ?? "");
        const id = rawName.replace(/^models\//, "");
        const methods = Array.isArray(m.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        return {
          id,
          active: methods.length === 0 || methods.includes("generateContent"),
          displayName: String(m.displayName ?? id),
          contextWindow: Number(m.inputTokenLimit ?? 0) || null,
        };
      }),
      latencyMs,
      rateLimits,
    };
  }

  async verifyModelAvailability(apiKey, modelId, options = {}) {
    const cleanId = String(modelId ?? "").replace(/^models\//, "");
    const { models, latencyMs, rateLimits } = await this.listModels(apiKey, options);
    const hit = models.find((m) => m.id === cleanId);
    return {
      provider: this.code,
      model: cleanId,
      available: Boolean(hit && hit.active),
      contextWindow: hit?.contextWindow ?? null,
      totalCatalogModels: models.length,
      latencyMs,
      rateLimits,
    };
  }

  async completeChat({
    apiKey,
    model,
    messages,
    systemPrompt = "",
    temperature = 0.35,
    maxTokens = 650,
    baseUrl = DEFAULT_GEMINI_BASE,
    timeoutMs = 20_000,
  }) {
    const cleanModel = String(model ?? "").replace(/^models\//, "");
    const url = `${String(baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/, "")}/models/${encodeURIComponent(cleanModel)}:generateContent`;
    const headers = this.authenticate(apiKey);
    const body = this.buildPayload({ messages, systemPrompt, temperature, maxTokens });

    const start = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw this.classifyError({
        model: cleanModel,
        error,
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const latencyMs = Math.round(performance.now() - start);
    const rateLimits = extractRateLimitHeaders(res.headers);
    const rawText = await res.text().catch(() => "");

    if (!res.ok) {
      throw this.classifyError({
        model: cleanModel,
        httpStatus: res.status,
        rawBody: rawText,
        headers: res.headers,
        latencyMs,
      });
    }

    let json;
    try {
      json = JSON.parse(rawText);
    } catch {
      throw this.classifyError({
        model: cleanModel,
        error: new Error("Gemini returned non-JSON response payload."),
        latencyMs,
      });
    }

    const candidate = json?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const content = parts
      .map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();

    if (!content) {
      throw this.classifyError({
        model: cleanModel,
        error: new Error("Gemini returned empty candidate text."),
        latencyMs,
      });
    }

    const usage = this.extractUsage(json);
    const rawFinish = String(candidate?.finishReason ?? "STOP").toLowerCase();
    return createNormalizedCompletion({
      provider: this.code,
      model: String(json.modelVersion || cleanModel),
      content,
      finishReason: rawFinish === "max_tokens" ? "length" : "stop",
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      latencyMs,
      rateLimits,
    });
  }

  async streamChat(
    {
      apiKey,
      model,
      messages,
      systemPrompt = "",
      temperature = 0.35,
      maxTokens = 650,
      baseUrl = DEFAULT_GEMINI_BASE,
      timeoutMs = 30_000,
    },
    onChunk,
  ) {
    const cleanModel = String(model ?? "").replace(/^models\//, "");
    const url = `${String(baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/, "")}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
    const headers = { ...this.authenticate(apiKey), accept: "text/event-stream" };
    const body = this.buildPayload({ messages, systemPrompt, temperature, maxTokens });

    const start = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw this.classifyError({
        model: cleanModel,
        error,
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const rateLimits = extractRateLimitHeaders(res.headers);
    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      throw this.classifyError({
        model: cleanModel,
        httpStatus: res.status,
        rawBody: rawText,
        headers: res.headers,
        latencyMs: Math.round(performance.now() - start),
      });
    }
    if (!res.body) {
      throw this.classifyError({
        model: cleanModel,
        error: new Error("Gemini SSE stream has no body."),
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let usage = { input_tokens: 0, output_tokens: 0 };
    let finishReason = "stop";

    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        try {
          const parsed = JSON.parse(dataStr);
          const candidate = parsed?.candidates?.[0];
          const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
          const delta = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
          if (delta) {
            fullText += delta;
            if (typeof onChunk === "function") {
              await onChunk({ delta, provider: this.code, model: cleanModel });
            }
          }
          if (candidate?.finishReason) {
            finishReason =
              String(candidate.finishReason).toLowerCase() === "max_tokens" ? "length" : "stop";
          }
          if (parsed.usageMetadata) {
            usage = this.extractUsage(parsed);
          }
        } catch {
          // ignore partial SSE line
        }
      }
    }

    const latencyMs = Math.round(performance.now() - start);
    if (!fullText.trim()) {
      throw this.classifyError({
        model: cleanModel,
        error: new Error("Gemini stream completed with empty text."),
        latencyMs,
      });
    }

    return createNormalizedCompletion({
      provider: this.code,
      model: cleanModel,
      content: fullText,
      finishReason,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      latencyMs,
      rateLimits,
    });
  }

  async testConnection(
    apiKey,
    { baseUrl = DEFAULT_GEMINI_BASE, model = null, timeoutMs = 10_000 } = {},
  ) {
    const start = performance.now();
    try {
      const list = await this.listModels(apiKey, { baseUrl, timeoutMs });
      const cleanModel = model ? String(model).replace(/^models\//, "") : null;
      const modelAvailable = cleanModel
        ? list.models.some((m) => m.id === cleanModel && m.active)
        : null;
      return {
        ok: true,
        provider: this.code,
        latencyMs: list.latencyMs,
        modelsCount: list.models.length,
        modelChecked: cleanModel,
        modelAvailable,
        rateLimits: list.rateLimits,
        errorClass: null,
        httpStatus: 200,
        message: cleanModel
          ? modelAvailable
            ? `Connected to Google Gemini (${list.models.length} models; "${cleanModel}" verified available).`
            : `Connected to Google Gemini (${list.models.length} models), but "${cleanModel}" is not listed.`
          : `Connected to Google Gemini (${list.models.length} models available).`,
      };
    } catch (err) {
      return {
        ok: false,
        provider: this.code,
        latencyMs: err.latencyMs || Math.round(performance.now() - start),
        modelsCount: 0,
        modelChecked: model,
        modelAvailable: false,
        rateLimits: err.rateLimits || null,
        errorClass: err.errorClass || "unknown",
        httpStatus: err.httpStatus ?? null,
        message: redactSecrets(err.message || "Gemini connection test failed."),
      };
    }
  }

  async checkHealth(apiKey, options = {}) {
    const probe = await this.testConnection(apiKey, options);
    return {
      provider: this.code,
      status: probe.ok ? "healthy" : probe.errorClass === "rate_limited" ? "degraded" : "unavailable",
      latencyMs: probe.latencyMs,
      httpStatus: probe.httpStatus,
      errorClass: probe.errorClass,
      message: probe.message,
      checkedAt: new Date().toISOString(),
    };
  }
}
