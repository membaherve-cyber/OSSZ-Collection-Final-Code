import { PROVIDER_CODES } from "../../domain/constants.mjs";
import { AiProviderInterface, createNormalizedCompletion } from "../../domain/contracts.mjs";
import { classifyProviderError, extractRateLimitHeaders } from "../error-classifier.mjs";
import { redactSecrets } from "../crypto.mjs";

const DEFAULT_GROQ_BASE = "https://api.groq.com/openai/v1";

/**
 * Production Groq Cloud Provider Adapter (PRIMARY provider).
 * Communicates with Groq's OpenAI-compatible REST API without exposing raw
 * vendor payloads to the conversational core.
 */
export class GroqProviderAdapter extends AiProviderInterface {
  get code() {
    return PROVIDER_CODES.GROQ;
  }

  get displayName() {
    return "Groq Cloud";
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
        rawBody: "Missing Groq API key.",
      });
    }
    return {
      authorization: `Bearer ${clean}`,
      "content-type": "application/json",
      accept: "application/json",
    };
  }

  extractUsage(rawPayload) {
    const u = rawPayload?.usage ?? rawPayload?.x_groq?.usage ?? {};
    const inputTokens = Math.max(0, Math.trunc(Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0));
    const outputTokens = Math.max(
      0,
      Math.trunc(Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0),
    );
    return {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    };
  }

  classifyError(context) {
    return classifyProviderError({ provider: this.code, ...context });
  }

  async listModels(apiKey, { baseUrl = DEFAULT_GROQ_BASE, timeoutMs = 10_000 } = {}) {
    const url = `${String(baseUrl || DEFAULT_GROQ_BASE).replace(/\/+$/, "")}/models`;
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
    if (!json || !Array.isArray(json.data)) {
      throw this.classifyError({
        error: new Error("Invalid Groq /models response payload."),
        latencyMs,
      });
    }
    return {
      models: json.data.map((m) => ({
        id: String(m.id ?? ""),
        active: m.active !== false,
        ownedBy: String(m.owned_by ?? ""),
        contextWindow: Number(m.context_window ?? 0) || null,
      })),
      latencyMs,
      rateLimits,
    };
  }

  async verifyModelAvailability(apiKey, modelId, options = {}) {
    const start = performance.now();
    const { models, latencyMs, rateLimits } = await this.listModels(apiKey, options);
    const hit = models.find((m) => m.id === modelId);
    return {
      provider: this.code,
      model: modelId,
      available: Boolean(hit && hit.active),
      contextWindow: hit?.contextWindow ?? null,
      totalCatalogModels: models.length,
      latencyMs: latencyMs || Math.round(performance.now() - start),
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
    baseUrl = DEFAULT_GROQ_BASE,
    timeoutMs = 20_000,
  }) {
    const url = `${String(baseUrl || DEFAULT_GROQ_BASE).replace(/\/+$/, "")}/chat/completions`;
    const headers = this.authenticate(apiKey);
    const payloadMessages = [];
    if (systemPrompt && systemPrompt.trim()) {
      payloadMessages.push({ role: "system", content: systemPrompt.trim() });
    }
    for (const msg of messages) {
      payloadMessages.push({
        role: msg.role === "assistant" ? "assistant" : msg.role === "system" ? "system" : "user",
        content: String(msg.content ?? ""),
      });
    }

    const start = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: payloadMessages,
          temperature: Number(temperature),
          max_tokens: Math.max(16, Math.trunc(Number(maxTokens) || 650)),
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw this.classifyError({
        model,
        error,
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const latencyMs = Math.round(performance.now() - start);
    const rateLimits = extractRateLimitHeaders(res.headers);
    const rawText = await res.text().catch(() => "");

    if (!res.ok) {
      throw this.classifyError({
        model,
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
        model,
        error: new Error("Groq returned non-JSON chat completion payload."),
        latencyMs,
      });
    }

    const choice = json?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw this.classifyError({
        model,
        error: new Error("Groq returned empty completion text."),
        latencyMs,
      });
    }

    const usage = this.extractUsage(json);
    return createNormalizedCompletion({
      provider: this.code,
      model: String(json.model || model),
      content,
      finishReason: choice?.finish_reason || "stop",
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
      baseUrl = DEFAULT_GROQ_BASE,
      timeoutMs = 30_000,
    },
    onChunk,
  ) {
    const url = `${String(baseUrl || DEFAULT_GROQ_BASE).replace(/\/+$/, "")}/chat/completions`;
    const headers = { ...this.authenticate(apiKey), accept: "text/event-stream" };
    const payloadMessages = [];
    if (systemPrompt && systemPrompt.trim()) {
      payloadMessages.push({ role: "system", content: systemPrompt.trim() });
    }
    for (const msg of messages) {
      payloadMessages.push({
        role: msg.role === "assistant" ? "assistant" : msg.role === "system" ? "system" : "user",
        content: String(msg.content ?? ""),
      });
    }

    const start = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: payloadMessages,
          temperature: Number(temperature),
          max_tokens: Math.max(16, Math.trunc(Number(maxTokens) || 650)),
          stream: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw this.classifyError({
        model,
        error,
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const rateLimits = extractRateLimitHeaders(res.headers);
    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      throw this.classifyError({
        model,
        httpStatus: res.status,
        rawBody: rawText,
        headers: res.headers,
        latencyMs: Math.round(performance.now() - start),
      });
    }

    if (!res.body) {
      throw this.classifyError({
        model,
        error: new Error("Groq stream response has no body."),
        latencyMs: Math.round(performance.now() - start),
      });
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let finishReason = "stop";
    let resolvedModel = model;
    let usage = { input_tokens: 0, output_tokens: 0 };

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
          if (parsed.model) resolvedModel = String(parsed.model);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            fullText += delta;
            if (typeof onChunk === "function") {
              await onChunk({ delta, provider: this.code, model: resolvedModel });
            }
          }
          if (parsed?.choices?.[0]?.finish_reason) {
            finishReason = String(parsed.choices[0].finish_reason);
          }
          if (parsed.usage || parsed.x_groq?.usage) {
            usage = this.extractUsage(parsed);
          }
        } catch {
          // ignore keepalive/partial comments
        }
      }
    }

    const latencyMs = Math.round(performance.now() - start);
    if (!fullText.trim()) {
      throw this.classifyError({
        model,
        error: new Error("Groq SSE stream completed with empty content."),
        latencyMs,
      });
    }

    return createNormalizedCompletion({
      provider: this.code,
      model: resolvedModel,
      content: fullText,
      finishReason,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      latencyMs,
      rateLimits,
    });
  }

  async testConnection(apiKey, { baseUrl = DEFAULT_GROQ_BASE, model = null, timeoutMs = 10_000 } = {}) {
    const start = performance.now();
    try {
      const list = await this.listModels(apiKey, { baseUrl, timeoutMs });
      const modelAvailable = model
        ? list.models.some((m) => m.id === model && m.active)
        : null;
      return {
        ok: true,
        provider: this.code,
        latencyMs: list.latencyMs,
        modelsCount: list.models.length,
        modelChecked: model,
        modelAvailable,
        rateLimits: list.rateLimits,
        errorClass: null,
        httpStatus: 200,
        message: model
          ? modelAvailable
            ? `Connected to Groq (${list.models.length} models; "${model}" verified available).`
            : `Connected to Groq (${list.models.length} models), but "${model}" is not listed.`
          : `Connected to Groq (${list.models.length} models available).`,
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
        message: redactSecrets(err.message || "Groq connection test failed."),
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
