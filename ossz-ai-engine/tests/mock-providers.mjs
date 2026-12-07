import http from "node:http";

/**
 * Controllable loopback HTTP server simulating Groq (OpenAI-compatible v1) and
 * Google Gemini (v1beta) APIs over real TCP/HTTP sockets for deterministic
 * Phase 6 reliability, rotation, failover, streaming, timeout, and error tests.
 *
 * NOTE: Used strictly for isolated protocol/reliability tests — NEVER reported
 * as live external Groq/Gemini credential verification.
 */
export function createMockProviderServer() {
  const state = {
    groq: {
      models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
      validKeys: new Set(),
      keyBehavior: new Map(), // key -> { status, body, headers, delayMs, once }
      modelBehavior: new Map(), // model -> { status, body, delayMs }
      globalFailure: null, // { status, body, delayMs }
      calls: [],
    },
    gemini: {
      models: ["gemini-2.5-flash"],
      validKeys: new Set(),
      keyBehavior: new Map(),
      modelBehavior: new Map(),
      globalFailure: null,
      calls: [],
    },
  };

  function reset() {
    state.groq.models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
    state.groq.validKeys.clear();
    state.groq.keyBehavior.clear();
    state.groq.modelBehavior.clear();
    state.groq.globalFailure = null;
    state.groq.calls = [];

    state.gemini.models = ["gemini-2.5-flash"];
    state.gemini.validKeys.clear();
    state.gemini.keyBehavior.clear();
    state.gemini.modelBehavior.clear();
    state.gemini.globalFailure = null;
    state.gemini.calls = [];
  }

  async function readJson(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const s = Buffer.concat(chunks).toString("utf8").trim();
    return s ? JSON.parse(s) : {};
  }

  function delay(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  }

  function sendJson(res, status, obj, headers = {}) {
    if (res.writableEnded) return;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, String(v));
    res.end(JSON.stringify(obj));
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    /* -------------------- GROQ MOCK (/groq/openai/v1/*) -------------------- */
    if (path.startsWith("/groq/openai/v1")) {
      const sub = path.slice("/groq/openai/v1".length);
      const auth = String(req.headers.authorization || "");
      const key = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const body = method === "POST" ? await readJson(req).catch(() => ({})) : null;

      state.groq.calls.push({
        method,
        path: sub,
        key,
        model: body?.model || null,
        stream: Boolean(body?.stream),
        systemPrompt: body?.messages?.find((m) => m.role === "system")?.content || "",
        lastUser: [...(body?.messages || [])].reverse().find((m) => m.role === "user")?.content || "",
        messageCount: body?.messages?.length || 0,
        at: Date.now(),
      });

      if (state.groq.globalFailure) {
        const gf = state.groq.globalFailure;
        if (gf.delayMs) await delay(gf.delayMs);
        if (res.destroyed) return;
        return sendJson(res, gf.status, gf.body ?? { error: { message: "Groq outage" } }, gf.headers);
      }

      const kb = state.groq.keyBehavior.get(key);
      if (kb) {
        if (kb.once) state.groq.keyBehavior.delete(key);
        if (kb.delayMs) await delay(kb.delayMs);
        if (res.destroyed) return;
        return sendJson(res, kb.status, kb.body ?? { error: { message: "Key error" } }, kb.headers);
      }

      if (!state.groq.validKeys.has(key)) {
        return sendJson(res, 401, { error: { message: "Invalid API Key", type: "invalid_request_error" } });
      }

      const rateHeaders = {
        "x-ratelimit-limit-requests": "1000",
        "x-ratelimit-remaining-requests": "950",
        "x-ratelimit-limit-tokens": "100000",
        "x-ratelimit-remaining-tokens": "92000",
      };

      if (method === "GET" && sub === "/models") {
        return sendJson(
          res,
          200,
          {
            object: "list",
            data: state.groq.models.map((id) => ({
              id,
              active: true,
              owned_by: "mock-groq",
              context_window: 131072,
            })),
          },
          rateHeaders,
        );
      }

      if (method === "POST" && sub === "/chat/completions") {
        const model = String(body?.model || "");
        const mb = state.groq.modelBehavior.get(model);
        if (mb) {
          if (mb.delayMs) await delay(mb.delayMs);
          return sendJson(res, mb.status, mb.body ?? { error: { message: `model_not_found: ${model}` } });
        }
        if (!state.groq.models.includes(model)) {
          return sendJson(res, 404, { error: { message: `The model '${model}' does not exist (model_not_found).` } });
        }

        const sys = body?.messages?.find((m) => m.role === "system")?.content || "";
        const lastUser = [...(body?.messages || [])].reverse().find((m) => m.role === "user")?.content || "";
        const isFr = /strictly in natural, professional French/i.test(sys);
        const isSummary = /factual summary/i.test(sys);
        const replyText = isSummary
          ? "Visitor inquired about OSSZ tailoring, shared size and preferences across earlier turns."
          : isFr
            ? `[Réponse Groq/${model}] Merci pour votre message : "${lastUser.slice(0, 80)}".`
            : `[Groq/${model} reply] Verified response for: "${lastUser.slice(0, 80)}".`;

        if (body?.stream) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/event-stream");
          for (const [k, v] of Object.entries(rateHeaders)) res.setHeader(k, v);
          const parts = replyText.match(/.{1,18}/g) || [replyText];
          for (const chunk of parts) {
            res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: chunk } }] })}\n\n`);
          }
          res.write(
            `data: ${JSON.stringify({
              model,
              choices: [{ delta: {}, finish_reason: "stop" }],
              x_groq: { usage: { prompt_tokens: 42, completion_tokens: 18 } },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          return res.end();
        }

        return sendJson(
          res,
          200,
          {
            id: "chatcmpl-mock",
            model,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: replyText },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 48, completion_tokens: 21, total_tokens: 69 },
          },
          rateHeaders,
        );
      }

      return sendJson(res, 404, { error: { message: "Unknown mock Groq endpoint" } });
    }

    /* -------------------- GEMINI MOCK (/gemini/v1beta/*) -------------------- */
    if (path.startsWith("/gemini/v1beta")) {
      const sub = path.slice("/gemini/v1beta".length);
      const key = String(req.headers["x-goog-api-key"] || "").trim();
      const body = method === "POST" ? await readJson(req).catch(() => ({})) : null;
      const modelMatch = sub.match(/^\/models\/([^:]+):(generateContent|streamGenerateContent)$/);
      const model = modelMatch ? decodeURIComponent(modelMatch[1]) : null;
      const action = modelMatch ? modelMatch[2] : null;

      state.gemini.calls.push({
        method,
        path: sub,
        key,
        model,
        action,
        hasSystemInstruction: Boolean(body?.systemInstruction?.parts?.[0]?.text),
        at: Date.now(),
      });

      if (state.gemini.globalFailure) {
        const gf = state.gemini.globalFailure;
        if (gf.delayMs) await delay(gf.delayMs);
        if (res.destroyed) return;
        return sendJson(res, gf.status, gf.body ?? { error: { message: "Gemini outage" } }, gf.headers);
      }

      const kb = state.gemini.keyBehavior.get(key);
      if (kb) {
        if (kb.once) state.gemini.keyBehavior.delete(key);
        if (kb.delayMs) await delay(kb.delayMs);
        if (res.destroyed) return;
        return sendJson(res, kb.status, kb.body ?? { error: { message: "Key error" } }, kb.headers);
      }

      if (!state.gemini.validKeys.has(key)) {
        return sendJson(res, 400, { error: { status: "INVALID_ARGUMENT", message: "API_KEY_INVALID" } });
      }

      if (method === "GET" && sub === "/models") {
        return sendJson(res, 200, {
          models: state.gemini.models.map((id) => ({
            name: `models/${id}`,
            displayName: id,
            inputTokenLimit: 1048576,
            supportedGenerationMethods: ["generateContent"],
          })),
        });
      }

      if (method === "POST" && model) {
        if (!state.gemini.models.includes(model)) {
          return sendJson(res, 404, { error: { message: `models/${model} is not found.` } });
        }
        const sys = body?.systemInstruction?.parts?.[0]?.text || "";
        const lastUser =
          [...(body?.contents || [])].reverse().find((c) => c.role === "user")?.parts?.[0]?.text || "";
        const isFr = /strictly in natural, professional French/i.test(sys);
        const text = isFr
          ? `[Réponse Gemini/${model}] Secours actif pour : "${lastUser.slice(0, 80)}".`
          : `[Gemini/${model} failover reply] Handled: "${lastUser.slice(0, 80)}".`;

        if (action === "streamGenerateContent") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/event-stream");
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 35, candidatesTokenCount: 16, totalTokenCount: 51 },
            })}\n\n`,
          );
          return res.end();
        }

        return sendJson(res, 200, {
          modelVersion: model,
          candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 38, candidatesTokenCount: 19, totalTokenCount: 57 },
        });
      }

      return sendJson(res, 404, { error: { message: "Unknown mock Gemini endpoint" } });
    }

    sendJson(res, 404, { error: "not found" });
  });

  return {
    state,
    reset,
    async start() {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      return {
        port: addr.port,
        groqBaseUrl: `http://127.0.0.1:${addr.port}/groq/openai/v1`,
        geminiBaseUrl: `http://127.0.0.1:${addr.port}/gemini/v1beta`,
      };
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
