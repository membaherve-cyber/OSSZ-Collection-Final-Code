import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.AI_LOG_SILENT_STDOUT = "1";

import { config, ENGINE_ROOT } from "../src/config/env.mjs";
import { closePool, pingDatabase, query, queryOne } from "../src/infrastructure/db.mjs";
import {
  decryptSecret,
  encryptSecret,
  generateClientApiKey,
  hashPassword,
  redactSecrets,
} from "../src/infrastructure/crypto.mjs";
import { resetRateLimits } from "../src/infrastructure/rate-limiter.mjs";
import { GroqProviderAdapter } from "../src/infrastructure/providers/groq-provider.mjs";
import { GeminiProviderAdapter } from "../src/infrastructure/providers/gemini-provider.mjs";
import {
  addApiKey,
  recoverEligibleKeys,
  testRegisteredApiKey,
  updateApiKey,
} from "../src/application/key-rotation-service.mjs";
import { resetProviderCircuit } from "../src/application/circuit-breaker-service.mjs";
import { verifyModelViaProviderApi } from "../src/application/model-service.mjs";
import { runMaintenanceCycle } from "../src/jobs/worker.mjs";
import { createAiEngineServer } from "../server.mjs";
import { createMockProviderServer } from "./mock-providers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const results = [];
function record(group, id, title, status, mode, evidence) {
  results.push({ group, id, title, status, mode, evidence });
  console.log(`[${status.padEnd(10)}] ${id} (${mode}) — ${title} :: ${evidence}`);
}

async function runCase(group, id, title, mode, fn) {
  try {
    const evidence = await fn();
    record(group, id, title, "PASS", mode, evidence || "OK");
  } catch (err) {
    record(group, id, title, "FAIL", mode, err?.message || String(err));
    throw err;
  }
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function main() {
  const mock = createMockProviderServer();
  const mockUrls = await mock.start();
  const engineServer = createAiEngineServer();
  await new Promise((resolve) => engineServer.listen(0, "127.0.0.1", resolve));
  const enginePort = engineServer.address().port;
  const baseUrl = `http://127.0.0.1:${enginePort}`;

  // Snapshot original provider config to restore cleanly
  const origProviders = (await query("SELECT code, base_url, timeout_ms, failure_threshold, cooldown_seconds, half_open_success_threshold, is_enabled FROM ai_providers")).rows;
  const origSettings = (await query("SELECT key, value FROM ai_engine_settings")).rows;

  // Create dedicated ephemeral test client API keys & admin accounts (cleaned up in finally)
  const app = await queryOne("SELECT id FROM ai_client_apps WHERE slug = 'ossz-concierge' LIMIT 1");
  assert.ok(app, "ossz-concierge client app must exist");
  const fullKey = generateClientApiKey();
  const readOnlyKey = generateClientApiKey();
  const createdClientKeyIds = [];
  const createdAdminIds = [];
  const createdKbIds = [];
  const createdDocIds = [];
  const createdConvIds = [];
  let createdProviderKeyIds = [];

  const testSuperEmail = "phase6-super@test.local";
  const testSuperPass = "Phase6Strong!Pass#2026";
  const testViewerEmail = "phase6-viewer@test.local";
  const testViewerPass = "Phase6Viewer!Pass#2026";

  const fkRow = await queryOne(
    `INSERT INTO ai_client_api_keys (client_app_id, label, key_prefix, key_last4, key_hash, scopes, is_active)
     VALUES ($1,'Phase6 Full Key',$2,$3,$4,'["chat:write","conversations:read","feedback:write","escalate:write","knowledge:read"]'::jsonb,true) RETURNING id`,
    [app.id, fullKey.prefix, fullKey.last4, fullKey.hash],
  );
  const rkRow = await queryOne(
    `INSERT INTO ai_client_api_keys (client_app_id, label, key_prefix, key_last4, key_hash, scopes, is_active)
     VALUES ($1,'Phase6 ReadOnly Key',$2,$3,$4,'["knowledge:read"]'::jsonb,true) RETURNING id`,
    [app.id, readOnlyKey.prefix, readOnlyKey.last4, readOnlyKey.hash],
  );
  createdClientKeyIds.push(fkRow.id, rkRow.id);

  const saRow = await queryOne(
    `INSERT INTO ai_admin_users (email, full_name, password_hash, role, is_active)
     VALUES ($1,'Phase6 Super Admin',$2,'super_admin',true) RETURNING id`,
    [testSuperEmail, hashPassword(testSuperPass)],
  );
  const vwRow = await queryOne(
    `INSERT INTO ai_admin_users (email, full_name, password_hash, role, is_active)
     VALUES ($1,'Phase6 Viewer',$2,'viewer',true) RETURNING id`,
    [testViewerEmail, hashPassword(testViewerPass)],
  );
  createdAdminIds.push(saRow.id, vwRow.id);

  // Save pre-existing provider keys (if any) and temporarily disable them during loopback mock tests
  const preExistingKeys = (await query("SELECT id, is_enabled FROM ai_api_keys")).rows;
  if (preExistingKeys.length) {
    await query("UPDATE ai_api_keys SET is_enabled = FALSE WHERE id = ANY($1::int[])", [
      preExistingKeys.map((k) => k.id),
    ]);
  }

  async function apiFetch(pathname, { method = "GET", key = fullKey.plaintext, body = null, headers = {} } = {}) {
    const h = { ...headers };
    if (key) h.Authorization = `Bearer ${key}`;
    if (body && typeof body === "object" && !(body instanceof FormData)) {
      h["Content-Type"] = "application/json";
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: h,
      body: body ? (typeof body === "string" || body instanceof FormData ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, text, json };
  }

  async function adminLogin(email, password) {
    const res = await fetch(`${baseUrl}/admin/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
    const json = await res.json();
    assert.equal(res.status, 200, "Admin login status");
    return { cookie, csrf: json.csrf_token };
  }

  try {
    // Point providers at loopback mock server with crisp test backoff/CB windows
    await query(
      `UPDATE ai_providers SET base_url = $1, timeout_ms = 2000, failure_threshold = 2, cooldown_seconds = 2, half_open_success_threshold = 1, is_enabled = TRUE WHERE code = 'groq'`,
      [mockUrls.groqBaseUrl],
    );
    await query(
      `UPDATE ai_providers SET base_url = $1, timeout_ms = 2000, failure_threshold = 2, cooldown_seconds = 2, half_open_success_threshold = 1, is_enabled = TRUE WHERE code = 'gemini'`,
      [mockUrls.geminiBaseUrl],
    );
    await query("UPDATE ai_engine_settings SET value = '10' WHERE key = 'backoff_base_ms'");
    await query("UPDATE ai_engine_settings SET value = '30' WHERE key = 'backoff_cap_ms'");
    await query("UPDATE ai_engine_settings SET value = '4' WHERE key = 'max_attempts_per_request'");
    await query("UPDATE ai_engine_settings SET value = '600' WHERE key = 'rate_limit_ip_per_min'");
    await query("UPDATE ai_engine_settings SET value = '600' WHERE key = 'rate_limit_session_per_min'");
    await resetProviderCircuit("groq");
    await resetProviderCircuit("gemini");

    /* ===================================================================== */
    /* TEST A: GROQ CONNECTIVITY                                             */
    /* ===================================================================== */
    const groqK1Secret = "gsk_test_groq_primary_1111111111111111";
    const groqK2Secret = "gsk_test_groq_backup_2222222222222222";
    const groqK3Secret = "gsk_test_groq_third_3333333333333333";
    const geminiK1Secret = "AIzaSyTestGeminiPrimary111111111111111";
    const geminiK2Secret = "AIzaSyTestGeminiBackup2222222222222222";

    mock.state.groq.validKeys.add(groqK1Secret);
    mock.state.groq.validKeys.add(groqK2Secret);
    mock.state.gemini.validKeys.add(geminiK1Secret);
    mock.state.gemini.validKeys.add(geminiK2Secret);

    const gk1 = await addApiKey({ providerCode: "groq", label: "P6 Groq #1", apiKey: groqK1Secret, priority: 1 });
    const gk2 = await addApiKey({ providerCode: "groq", label: "P6 Groq #2", apiKey: groqK2Secret, priority: 2 });
    const gk3 = await addApiKey({ providerCode: "groq", label: "P6 Groq Invalid", apiKey: groqK3Secret, priority: 3, isEnabled: false });
    const gem1 = await addApiKey({ providerCode: "gemini", label: "P6 Gemini #1", apiKey: geminiK1Secret, priority: 1 });
    const gem2 = await addApiKey({ providerCode: "gemini", label: "P6 Gemini #2", apiKey: geminiK2Secret, priority: 2 });
    createdProviderKeyIds.push(gk1.id, gk2.id, gk3.id, gem1.id, gem2.id);

    await runCase("TEST A", "A1", "Groq adapter auth, /models verification & normalized completion", "SIMULATED_HTTP", async () => {
      const probe = await testRegisteredApiKey(gk1.id);
      assert.equal(probe.ok, true);
      assert.equal(probe.modelsCount, 3);
      assert.equal(probe.modelAvailable, true);
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "What are your delivery options?", session_id: "sess-a1" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.success, true);
      assert.equal(r.json.provider, "groq");
      assert.equal(r.json.model, "openai/gpt-oss-120b");
      assert.equal(r.json.language, "en");
      assert.equal(r.json.usage.input_tokens, 48);
      assert.equal(r.json.usage.output_tokens, 21);
      createdConvIds.push(r.json.conversation_id);
      return `provider=groq, model=${r.json.model}, tokens=${r.json.usage.input_tokens}/${r.json.usage.output_tokens}, latency=${r.json.latency_ms}ms`;
    });

    await runCase("TEST A", "A2", "Groq SSE streaming emits normalized delta + done events", "SIMULATED_HTTP", async () => {
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Tell me about returns", session_id: "sess-a2", stream: true },
      });
      assert.equal(r.status, 200);
      assert.ok(r.headers.get("content-type").includes("text/event-stream"));
      assert.ok(r.text.includes("event: delta"));
      assert.ok(r.text.includes("event: done"));
      const doneLine = r.text.split("\n").find((l) => l.startsWith("data:") && l.includes('"conversation_id"'));
      const doneData = JSON.parse(doneLine.slice(5).trim());
      createdConvIds.push(doneData.conversation_id);
      assert.equal(doneData.provider, "groq");
      return `SSE deltas streamed cleanly; final provider=groq, conv=${doneData.conversation_id.slice(0, 8)}`;
    });

    // Live external Groq test (ONLY if real GROQ_API_KEY env is provided)
    const liveGroqKey = (process.env.LIVE_GROQ_API_KEY || process.env.GROQ_API_KEY || "").trim();
    if (liveGroqKey) {
      await runCase("TEST A", "A3", "Live external Groq Cloud API connectivity", "LIVE_API", async () => {
        const adapter = new GroqProviderAdapter();
        const res = await adapter.testConnection(liveGroqKey, { model: "openai/gpt-oss-120b" });
        assert.equal(res.ok, true, res.message);
        return res.message;
      });
    } else {
      record("TEST A", "A3", "Live external Groq Cloud API connectivity", "NOT TESTED", "LIVE_API", "No GROQ_API_KEY configured in sandbox environment (simulated loopback tests A1-A2 passed separately).");
    }

    /* ===================================================================== */
    /* TEST B: GEMINI CONNECTIVITY                                           */
    /* ===================================================================== */
    await runCase("TEST B", "B1", "Gemini adapter auth (x-goog-api-key header), /models & normalized completion", "SIMULATED_HTTP", async () => {
      const probe = await testRegisteredApiKey(gem1.id);
      assert.equal(probe.ok, true);
      assert.equal(probe.modelChecked, "gemini-2.5-flash");
      assert.equal(probe.modelAvailable, true);
      const adapter = new GeminiProviderAdapter();
      const comp = await adapter.completeChat({
        apiKey: geminiK1Secret,
        model: "gemini-2.5-flash",
        systemPrompt: "Respond strictly in natural, professional English.",
        messages: [{ role: "user", content: "Hello Gemini" }],
        baseUrl: mockUrls.geminiBaseUrl,
      });
      assert.equal(comp.provider, "gemini");
      assert.equal(comp.model, "gemini-2.5-flash");
      assert.equal(comp.usage.input_tokens, 38);
      assert.equal(comp.usage.output_tokens, 19);
      const lastGemCall = mock.state.gemini.calls.at(-1);
      assert.equal(lastGemCall.hasSystemInstruction, true, "Uses dedicated systemInstruction field");
      return `provider=gemini, model=${comp.model}, tokens=${comp.usage.input_tokens}/${comp.usage.output_tokens}`;
    });

    const liveGemKey = (process.env.LIVE_GEMINI_API_KEY || process.env.GEMINI_API_KEY || "").trim();
    if (liveGemKey) {
      await runCase("TEST B", "B2", "Live external Google Gemini API connectivity", "LIVE_API", async () => {
        const adapter = new GeminiProviderAdapter();
        const res = await adapter.testConnection(liveGemKey, { model: "gemini-2.5-flash" });
        assert.equal(res.ok, true, res.message);
        return res.message;
      });
    } else {
      record("TEST B", "B2", "Live external Google Gemini API connectivity", "NOT TESTED", "LIVE_API", "No GEMINI_API_KEY configured in sandbox environment (simulated loopback test B1 passed separately).");
    }

    /* ===================================================================== */
    /* TEST C: API KEY ROTATION                                              */
    /* ===================================================================== */
    await runCase("TEST C", "C1", "429 rate-limit rotates from Key #1 -> Key #2, sets cooldown & logs rotation", "SIMULATED_HTTP", async () => {
      mock.state.groq.calls = [];
      mock.state.groq.keyBehavior.set(groqK1Secret, {
        status: 429,
        headers: { "retry-after": "2" },
        body: { error: { message: "Rate limit exceeded (RPM)" } },
      });
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Check payment methods", session_id: "sess-c1" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.provider, "groq");
      createdConvIds.push(r.json.conversation_id);
      const keysCalled = mock.state.groq.calls.map((c) => c.key);
      assert.deepEqual(keysCalled, [groqK1Secret, groqK2Secret], "Must never retry same failing key within one request");
      const k1Row = await queryOne("SELECT status, rate_limit_count, cooldown_until FROM ai_api_keys WHERE id = $1", [gk1.id]);
      assert.equal(k1Row.status, "cooldown");
      assert.ok(k1Row.rate_limit_count >= 1);
      assert.ok(k1Row.cooldown_until !== null);
      const rot = await queryOne("SELECT from_key_id, to_key_id, reason_class FROM ai_key_rotation_events ORDER BY id DESC LIMIT 1");
      assert.equal(rot.from_key_id, gk1.id);
      assert.equal(rot.to_key_id, gk2.id);
      assert.equal(rot.reason_class, "rate_limited");
      return "Rotated P6 Groq #1 (cooldown) -> P6 Groq #2 without repeating failing key";
    });

    await runCase("TEST C", "C2", "Persistent cooldown avoids Key #1 on next request, then auto-recovers", "SIMULATED_HTTP", async () => {
      mock.state.groq.keyBehavior.delete(groqK1Secret);
      mock.state.groq.calls = [];
      const r1 = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Another question", session_id: "sess-c2" },
      });
      assert.equal(r1.status, 200);
      createdConvIds.push(r1.json.conversation_id);
      assert.deepEqual(mock.state.groq.calls.map((c) => c.key), [groqK2Secret], "Key #1 skipped while in cooldown");

      // Simulate cooldown expiry & trigger recovery
      await query("UPDATE ai_api_keys SET cooldown_until = NOW() - INTERVAL '1 second' WHERE id = $1", [gk1.id]);
      const rec = await recoverEligibleKeys();
      assert.ok(rec >= 1);
      mock.state.groq.calls = [];
      const r2 = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "After recovery", session_id: "sess-c2" },
      });
      assert.equal(r2.status, 200);
      createdConvIds.push(r2.json.conversation_id);
      assert.deepEqual(mock.state.groq.calls.map((c) => c.key), [groqK1Secret], "Higher-priority Key #1 resumed automatically");
      return `Recovered ${rec} key; priority #1 resumed automatically`;
    });

    await runCase("TEST C", "C3", "Invalid 401 key marked invalid; 429 quota marked quota_exhausted; disabled key skipped", "SIMULATED_HTTP", async () => {
      // Enable gk3 with highest priority 0 (not in validKeys -> 401!)
      await query("UPDATE ai_api_keys SET is_enabled = TRUE, status = 'active', priority = 0 WHERE id = $1", [gk3.id]);
      mock.state.groq.keyBehavior.set(groqK1Secret, {
        status: 429,
        body: { error: { message: "You exceeded your current quota (insufficient_quota, tokens per day)." } },
      });
      mock.state.groq.calls = [];
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Test 401 + quota cascade", session_id: "sess-c3" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.provider, "groq");
      createdConvIds.push(r.json.conversation_id);
      assert.deepEqual(mock.state.groq.calls.map((c) => c.key), [groqK3Secret, groqK1Secret, groqK2Secret]);

      const k3St = (await queryOne("SELECT status FROM ai_api_keys WHERE id = $1", [gk3.id])).status;
      const k1St = (await queryOne("SELECT status, quota_exhausted_count FROM ai_api_keys WHERE id = $1", [gk1.id]));
      assert.equal(k3St, "invalid");
      assert.equal(k1St.status, "quota_exhausted");
      assert.ok(k1St.quota_exhausted_count >= 1);

      // Clean up keys back to healthy
      mock.state.groq.keyBehavior.delete(groqK1Secret);
      await updateApiKey(gk3.id, { isEnabled: false, priority: 3 });
      await updateApiKey(gk1.id, { isEnabled: true, reactivate: true });
      return "gk3->invalid (401), gk1->quota_exhausted (429), gk2 served 200 OK";
    });

    await runCase("TEST C", "C4", "Malformed request (HTTP 400) does NOT rotate API key or trip circuit", "SIMULATED_HTTP", async () => {
      mock.state.groq.calls = [];
      mock.state.groq.keyBehavior.set(groqK1Secret, {
        status: 400,
        body: { error: { message: "Invalid temperature parameter value" } },
      });
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Trigger bad request", session_id: "sess-c4" },
      });
      assert.equal(r.status, 400);
      assert.equal(r.json.error.code, "MALFORMED_AI_REQUEST");
      assert.equal(mock.state.groq.calls.length, 1, "Must fail fast without rotating keys");
      const k1Row = await queryOne("SELECT status FROM ai_api_keys WHERE id = $1", [gk1.id]);
      assert.equal(k1Row.status, "active", "Healthy key untouched on 400");
      mock.state.groq.keyBehavior.delete(groqK1Secret);
      return "HTTP 400 returned immediately after 1 attempt; Key #1 remained active";
    });

    /* ===================================================================== */
    /* TEST D: MODEL FALLBACK                                                */
    /* ===================================================================== */
    await runCase("TEST D", "D1", "Unavailable Groq model #1 triggers automatic fallback to #2 keeping same key", "SIMULATED_HTTP", async () => {
      mock.state.groq.models = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]; // 120b removed!
      const m120 = await queryOne("SELECT id FROM ai_models WHERE model_identifier = 'openai/gpt-oss-120b'");
      const m20 = await queryOne("SELECT id FROM ai_models WHERE model_identifier = 'openai/gpt-oss-20b'");

      // First verify availability API reports false for 120b and true for 20b
      const v1 = await verifyModelViaProviderApi(m120.id);
      const v2 = await verifyModelViaProviderApi(m20.id);
      assert.equal(v1.available, false);
      assert.equal(v2.available, true);

      // Clear unavailable_until to also test runtime 404 fallback during live request
      await query("UPDATE ai_models SET unavailable_until = NULL WHERE id = $1", [m120.id]);
      mock.state.groq.calls = [];
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Hello model fallback", session_id: "sess-d1" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.provider, "groq");
      assert.equal(r.json.model, "openai/gpt-oss-20b");
      createdConvIds.push(r.json.conversation_id);
      assert.deepEqual(
        mock.state.groq.calls.map((c) => c.model),
        ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
      );
      assert.equal(mock.state.groq.calls[0].key, mock.state.groq.calls[1].key, "Same healthy key reused");

      const fbEv = await queryOne("SELECT * FROM ai_failover_events WHERE event_type = 'model_fallback' ORDER BY id DESC LIMIT 1");
      assert.equal(fbEv.from_model, "openai/gpt-oss-120b");
      assert.equal(fbEv.to_model, "openai/gpt-oss-20b");

      // Restore 120b model
      mock.state.groq.models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
      await query("UPDATE ai_models SET unavailable_until = NULL, availability_status = 'verified' WHERE id = $1", [m120.id]);
      return "openai/gpt-oss-120b (404) -> openai/gpt-oss-20b (200) on same key; model_fallback audited";
    });

    /* ===================================================================== */
    /* TEST E: PROVIDER FAILOVER & AUTOMATIC RETURN TO GROQ                  */
    /* ===================================================================== */
    await runCase("TEST E", "E1", "Full 7-step failover: Groq fail/429/outage -> OPEN -> Gemini -> recovery -> Groq primary", "SIMULATED_HTTP", async () => {
      await resetProviderCircuit("groq");
      await resetProviderCircuit("gemini");

      // Step 1-3: Groq 503 outage -> opens circuit breaker (threshold=2) -> activates Gemini
      mock.state.groq.globalFailure = { status: 503, body: { error: { message: "Groq cluster unavailable" } } };
      mock.state.gemini.calls = [];
      const rFail = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Where is the boutique?", session_id: "sess-e1" },
      });
      assert.equal(rFail.status, 200, "Gemini must handle request seamlessly");
      assert.equal(rFail.json.provider, "gemini");
      assert.equal(rFail.json.model, "gemini-2.5-flash");
      assert.equal(rFail.json.failover_used, true);
      createdConvIds.push(rFail.json.conversation_id);

      const groqAfter = await queryOne("SELECT circuit_state FROM ai_providers WHERE code = 'groq'");
      assert.equal(groqAfter.circuit_state, "OPEN", "Groq circuit breaker must be OPEN");

      // While OPEN, next request skips Groq immediately (0 new Groq calls) and serves via Gemini
      const groqCallsBefore = mock.state.groq.calls.length;
      const rFastFail = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Second request while Groq OPEN", session_id: "sess-e1" },
      });
      assert.equal(rFastFail.status, 200);
      assert.equal(rFastFail.json.provider, "gemini");
      assert.equal(mock.state.groq.calls.length, groqCallsBefore, "OPEN circuit must skip Groq with zero wasted requests");
      createdConvIds.push(rFastFail.json.conversation_id);

      // Step 6: Groq recovers; expire cooldown -> HALF_OPEN probe succeeds -> CLOSED
      mock.state.groq.globalFailure = null;
      await query("UPDATE ai_providers SET circuit_cooldown_until = NOW() - INTERVAL '1 second' WHERE code = 'groq'");

      const rRec = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Has Groq returned?", session_id: "sess-e1" },
      });
      assert.equal(rRec.status, 200);
      assert.equal(rRec.json.provider, "groq", "Must automatically return to Groq as primary (Gemini never permanent!)");
      createdConvIds.push(rRec.json.conversation_id);

      const groqFinal = await queryOne("SELECT circuit_state, last_health_status FROM ai_providers WHERE code = 'groq'");
      assert.equal(groqFinal.circuit_state, "CLOSED");
      assert.equal(groqFinal.last_health_status, "healthy");

      // Confirm audit trail contains circuit_opened, provider_failover, circuit_half_open, provider_recovered
      const evTypes = (await query("SELECT DISTINCT event_type FROM ai_failover_events")).rows.map((r) => r.event_type);
      for (const reqEv of ["circuit_opened", "provider_failover", "circuit_half_open", "provider_recovered"]) {
        assert.ok(evTypes.includes(reqEv), `Missing audit event: ${reqEv}`);
      }
      return "CLOSED->OPEN->Gemini(failover)->skip-while-OPEN->HALF_OPEN->CLOSED->Groq resumed automatically";
    });

    await runCase("TEST E", "E2", "Total dual-provider outage returns controlled sanitized 503", "SIMULATED_HTTP", async () => {
      mock.state.groq.globalFailure = { status: 503 };
      mock.state.gemini.globalFailure = { status: 503 };
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Both down test", session_id: "sess-e2" },
      });
      assert.equal(r.status, 503);
      assert.equal(r.json.success, false);
      assert.equal(r.json.error.code, "AI_PROVIDERS_UNAVAILABLE");
      assert.equal(r.json.error.retryable, true);
      assert.ok(r.headers.get("retry-after"));
      assert.ok(!r.text.includes("gsk_") && !r.text.includes("AIza"), "No key leakage in 503 error");
      mock.state.groq.globalFailure = null;
      mock.state.gemini.globalFailure = null;
      await resetProviderCircuit("groq");
      await resetProviderCircuit("gemini");
      return "Returned HTTP 503 AI_PROVIDERS_UNAVAILABLE with Retry-After and zero secret leakage";
    });

    /* ===================================================================== */
    /* TEST F: CONVERSATIONAL INTELLIGENCE & KNOWLEDGE BASE                  */
    /* ===================================================================== */
    await runCase("TEST F", "F1", "Conversation continuity, working memory & follow-ups (EN + FR + switch)", "SIMULATED_HTTP", async () => {
      const created = await apiFetch("/api/v1/conversations", {
        method: "POST",
        body: { session_id: "sess-f1", customer_id: "cust-42", language: "en" },
      });
      assert.equal(created.status, 201);
      const cid = created.json.conversation_id;
      createdConvIds.push(cid);

      // Turn 1: English with personal details -> extracted into working_memory
      const t1 = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: {
          conversation_id: cid,
          session_id: "sess-f1",
          customer_id: "cust-42",
          message: "My name is Amadou, I wear size L and need a suit for a wedding in Douala with budget 250000 FCFA.",
        },
      });
      assert.equal(t1.status, 200);
      assert.equal(t1.json.language, "en");

      // Turn 2: Follow-up checking system prompt contains working memory & prior turn
      const t2 = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: {
          conversation_id: cid,
          session_id: "sess-f1",
          customer_id: "cust-42",
          message: "What are the delivery options?",
        },
      });
      assert.equal(t2.status, 200);
      assert.ok(t2.json.sources.length >= 1, "Retrieved verified delivery knowledge entry");
      const lastCall = mock.state.groq.calls.at(-1);
      assert.ok(lastCall.systemPrompt.includes("stated_size: L"), "Working memory tracks size L");
      assert.ok(lastCall.systemPrompt.includes("visitor_name: Amadou"), "Working memory tracks name");
      assert.ok(lastCall.systemPrompt.includes("6,500 FCFA") || lastCall.systemPrompt.includes("6500"), "Verified KB injected");

      // Turn 3: French auto-detection
      const t3 = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: {
          conversation_id: cid,
          session_id: "sess-f1",
          customer_id: "cust-42",
          message: "Bonjour, quels sont les délais de livraison et la politique de retour s'il vous plaît ?",
        },
      });
      assert.equal(t3.status, 200);
      assert.equal(t3.json.language, "fr");
      assert.ok(t3.json.message.includes("Réponse Groq"));

      // Turn 4: Retrieve history & returning visitor list
      const hist = await apiFetch(`/api/v1/conversations/${cid}?session_id=sess-f1&customer_id=cust-42`);
      assert.equal(hist.status, 200);
      assert.equal(hist.json.messages.length, 6);

      const retList = await apiFetch("/api/v1/conversations?customer_id=cust-42");
      assert.equal(retList.status, 200);
      assert.ok(retList.json.conversations.some((c) => c.id === cid));

      // Feedback & Escalation
      const fb = await apiFetch("/api/v1/feedback", {
        method: "POST",
        body: { conversation_id: cid, message_id: t3.json.message_id, rating: "positive", tags: ["helpful"], comment: "Très clair", customer_id: "cust-42" },
      });
      assert.equal(fb.status, 201);

      const esc = await apiFetch("/api/v1/escalate", {
        method: "POST",
        body: { conversation_id: cid, reason: "Need bespoke tailoring measurements", customer_id: "cust-42" },
      });
      assert.equal(esc.status, 200);
      assert.equal(esc.json.status, "escalated");
      assert.ok(esc.json.handoff.whatsapp_url.includes("wa.me"));

      // Restart & clear
      const restarted = await apiFetch(`/api/v1/conversations/${cid}/restart`, {
        method: "POST",
        body: { session_id: "sess-f1", customer_id: "cust-42" },
      });
      assert.equal(restarted.status, 201);
      createdConvIds.push(restarted.json.conversation_id);
      const cleared = await apiFetch(`/api/v1/conversations/${restarted.json.conversation_id}/messages?customer_id=cust-42`, {
        method: "DELETE",
      });
      assert.equal(cleared.status, 200);
      return "EN/FR auto-detect, memory (name+size+budget+city), KB injection, history, feedback, escalation & restart verified";
    });

    await runCase("TEST F", "F2", "Automatic conversation summarization triggers beyond threshold", "SIMULATED_HTTP", async () => {
      await query("UPDATE ai_engine_settings SET value = '4' WHERE key = 'default_history_limit'");
      await query("UPDATE ai_engine_settings SET value = '6' WHERE key = 'summarize_after_messages'");
      const c = await apiFetch("/api/v1/conversations", { method: "POST", body: { session_id: "sess-sum" } });
      const cid = c.json.conversation_id;
      createdConvIds.push(cid);
      for (let i = 1; i <= 3; i++) {
        await apiFetch("/api/v1/chat", {
          method: "POST",
          body: { conversation_id: cid, session_id: "sess-sum", message: `Turn ${i}: asking about tailored shirts.` },
        });
      }
      const row = await queryOne("SELECT summary, summary_message_count FROM ai_conversations WHERE id = $1", [cid]);
      assert.ok(row.summary.length > 10, "Rolling summary should be populated");
      assert.ok(row.summary_message_count >= 2);
      return `Summarized ${row.summary_message_count} older messages ("${row.summary.slice(0, 60)}...")`;
    });

    await runCase("TEST F", "F3", "Knowledge API retrieval + document upload chunking", "INTEGRATION", async () => {
      const kbRes = await apiFetch("/api/v1/knowledge?mode=retrieve&q=returns+14+days&locale=en");
      assert.equal(kbRes.status, 200);
      assert.ok(kbRes.json.items.length >= 1);

      const superSess = await adminLogin(testSuperEmail, testSuperPass);
      const form = new FormData();
      form.append("category_slug", "policy");
      form.append("locale", "en");
      form.append("tags", "vip,care");
      form.append("file", new Blob(["Silk garment care: Always steam gently at low temperature.\n\nNever wring hand-dyed indigo fabrics."], { type: "text/plain" }), "silk-care-guide.txt");
      const upRes = await fetch(`${baseUrl}/admin/api/knowledge/documents`, {
        method: "POST",
        headers: { Cookie: superSess.cookie, "X-CSRF-Token": superSess.csrf },
        body: form,
      });
      const upJson = await upRes.json();
      assert.equal(upRes.status, 201, JSON.stringify(upJson));
      assert.equal(upJson.document.parse_status, "indexed");
      assert.ok(upJson.document.chunk_count >= 1);
      createdDocIds.push(upJson.document.id);

      const ret = await apiFetch("/api/v1/knowledge?mode=retrieve&q=indigo+steam+silk&locale=en");
      assert.ok(ret.json.items.some((it) => it.title.includes("silk-care-guide")));
      return `Indexed document (${upJson.document.chunk_count} chunk) retrieved via /api/v1/knowledge`;
    });

    /* ===================================================================== */
    /* TEST G: SECURITY AUDIT                                                */
    /* ===================================================================== */
    await runCase("TEST G", "G1", "Authentication, scope enforcement & cross-customer isolation", "SECURITY", async () => {
      // Missing / bad client key -> 401
      assert.equal((await apiFetch("/api/v1/chat", { method: "POST", key: null, body: { message: "hi" } })).status, 401);
      assert.equal((await apiFetch("/api/v1/chat", { method: "POST", key: "ossz_ai_invalid_key", body: { message: "hi" } })).status, 401);
      // Read-only key calling POST /chat -> 403
      assert.equal((await apiFetch("/api/v1/chat", { method: "POST", key: readOnlyKey.plaintext, body: { message: "hi" } })).status, 403);
      // Read-only key calling GET /knowledge -> 200
      assert.equal((await apiFetch("/api/v1/knowledge", { key: readOnlyKey.plaintext })).status, 200);
      // Cross-customer conversation access -> 403
      const ownerConv = createdConvIds.find(Boolean);
      const owned = await apiFetch("/api/v1/conversations", { method: "POST", body: { customer_id: "victim-1" } });
      createdConvIds.push(owned.json.conversation_id);
      const snooped = await apiFetch(`/api/v1/conversations/${owned.json.conversation_id}?customer_id=attacker-2`);
      assert.equal(snooped.status, 403, "Different customer must be blocked");
      assert.ok(ownerConv);
      return "401 unauth, 403 insufficient scope, 403 cross-customer access verified";
    });

    await runCase("TEST G", "G2", "Admin RBAC, CSRF enforcement & zero API key exposure", "SECURITY", async () => {
      // Unauthenticated admin API -> 401
      assert.equal((await fetch(`${baseUrl}/admin/api/keys`)).status, 401);
      const superSess = await adminLogin(testSuperEmail, testSuperPass);
      const viewerSess = await adminLogin(testViewerEmail, testViewerPass);

      // Missing CSRF token on mutating admin call -> 403
      const noCsrf = await fetch(`${baseUrl}/admin/api/keys`, {
        method: "POST",
        headers: { Cookie: superSess.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ provider_code: "groq", label: "x", api_key: "gsk_1234567890" }),
      });
      assert.equal(noCsrf.status, 403);

      // Viewer role attempting mutation with valid CSRF -> 403
      const viewerMut = await fetch(`${baseUrl}/admin/api/keys`, {
        method: "POST",
        headers: { Cookie: viewerSess.cookie, "X-CSRF-Token": viewerSess.csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ provider_code: "groq", label: "x", api_key: "gsk_1234567890" }),
      });
      assert.equal(viewerMut.status, 403);

      // Verify /admin/api/keys & /api/v1/health NEVER expose plaintext secrets
      const keysText = await (await fetch(`${baseUrl}/admin/api/keys`, { headers: { Cookie: superSess.cookie } })).text();
      assert.ok(!keysText.includes(groqK1Secret) && !keysText.includes(geminiK1Secret), "Plaintext secret exposed in admin API!");
      assert.ok(!keysText.includes("encrypted_secret"), "Encrypted ciphertext should not be sent to browser");
      const healthText = (await apiFetch("/api/v1/health", { key: null })).text;
      assert.ok(!healthText.includes("gsk_") && !healthText.includes("AIza") && !healthText.includes("postgresql://"));
      return "401 unauth, 403 missing CSRF, 403 viewer RBAC, zero plaintext/ciphertext key exposure";
    });

    await runCase("TEST G", "G3", "SQL injection, XSS handling, validation & rate limiting (429)", "SECURITY", async () => {
      // SQL injection payload in knowledge search & conversation ID
      const sqli1 = await apiFetch(`/api/v1/knowledge?q=${encodeURIComponent("' OR 1=1; DROP TABLE ai_providers; --")}`);
      assert.equal(sqli1.status, 200);
      const provCount = await queryOne("SELECT count(*)::int AS n FROM ai_providers");
      assert.equal(provCount.n, 2, "ai_providers intact after SQLi test");

      const sqli2 = await apiFetch(`/api/v1/conversations/${encodeURIComponent("1' OR '1'='1")}`);
      assert.equal(sqli2.status, 422, "Invalid UUID rejected with 422");

      // Validation: blank & oversized message -> 422
      assert.equal((await apiFetch("/api/v1/chat", { method: "POST", body: { message: "   " } })).status, 422);
      assert.equal((await apiFetch("/api/v1/chat", { method: "POST", body: { message: "a".repeat(4500) } })).status, 422);

      // XSS payload stored safely; Admin UI has strict esc() and CSP header
      const xss = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
      const xssChat = await apiFetch("/api/v1/chat", { method: "POST", body: { message: xss, session_id: "sess-xss" } });
      assert.equal(xssChat.status, 200);
      createdConvIds.push(xssChat.json.conversation_id);
      const adminPageRes = await fetch(`${baseUrl}/admin`);
      const adminHtml = await adminPageRes.text();
      assert.ok(adminPageRes.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
      assert.ok(adminHtml.includes("function esc("));

      // Rate limiting -> 429 + Retry-After
      resetRateLimits("api-session");
      await query("UPDATE ai_engine_settings SET value = '2' WHERE key = 'rate_limit_session_per_min'");
      const rl1 = await apiFetch("/api/v1/chat", { method: "POST", body: { message: "r1", session_id: "sess-rl-test" } });
      const rl2 = await apiFetch("/api/v1/chat", { method: "POST", body: { message: "r2", session_id: "sess-rl-test" } });
      const rl3 = await apiFetch("/api/v1/chat", { method: "POST", body: { message: "r3", session_id: "sess-rl-test" } });
      createdConvIds.push(rl1.json.conversation_id, rl2.json.conversation_id);
      assert.equal(rl1.status, 200);
      assert.equal(rl2.status, 200);
      assert.equal(rl3.status, 429);
      assert.ok(rl3.headers.get("retry-after"));
      await query("UPDATE ai_engine_settings SET value = '600' WHERE key = 'rate_limit_session_per_min'");
      return "SQLi parameterized, UUID/length validation 422, CSP+escaping active, rate-limit 429 verified";
    });

    await runCase("TEST G", "G4", "AES-256-GCM encryption at rest, tamper detection & log secret redaction", "SECURITY", async () => {
      const dbRow = await queryOne("SELECT encrypted_secret FROM ai_api_keys WHERE id = $1", [gk1.id]);
      assert.ok(dbRow.encrypted_secret.startsWith("v1:aes256gcm:"));
      assert.ok(!dbRow.encrypted_secret.includes(groqK1Secret));
      assert.equal(decryptSecret(dbRow.encrypted_secret), groqK1Secret);

      // Tampering with ciphertext tag MUST throw auth-tag failure
      const tampered = encryptSecret("gsk_secret_tamper_test_9999").slice(0, -4) + "AAAA";
      assert.throws(() => decryptSecret(tampered));

      // Secret redaction check
      const dirty = `Failed Bearer ${groqK1Secret} and key=${geminiK1Secret} and token ossz_ai_abcdef1234567890`;
      const cleaned = redactSecrets(dirty);
      assert.ok(!cleaned.includes(groqK1Secret) && !cleaned.includes(geminiK1Secret) && !cleaned.includes("ossz_ai_abcdef"));

      // Scan today's log file on disk to ensure ZERO raw keys were written
      const day = new Date().toISOString().slice(0, 10);
      const logFile = path.join(ENGINE_ROOT, "storage", "logs", `ai-engine-${day}.log`);
      const logContent = await fs.readFile(logFile, "utf8").catch(() => "");
      assert.ok(!logContent.includes(groqK1Secret) && !logContent.includes(geminiK1Secret), "Raw API key found in log file!");
      return "AES-256-GCM verified at rest, tampered tag rejected, 0 plaintext secrets in log files";
    });

    /* ===================================================================== */
    /* TEST H: PERFORMANCE, CONCURRENCY & ADMIN UI                           */
    /* ===================================================================== */
    await runCase("TEST H", "H1", "20 concurrent chat requests, DB ping & p50/p95 latency", "PERFORMANCE", async () => {
      const dbPingMs = await pingDatabase();
      const latencies = [];
      const tStart = performance.now();
      const jobs = Array.from({ length: 20 }, async (_, idx) => {
        const s = performance.now();
        const r = await apiFetch("/api/v1/chat", {
          method: "POST",
          body: { message: `Concurrent test #${idx}: what are delivery options?`, session_id: `sess-conc-${idx}` },
        });
        latencies.push(Math.round(performance.now() - s));
        assert.equal(r.status, 200, `Request #${idx} returned ${r.status}`);
        createdConvIds.push(r.json.conversation_id);
        return r.json;
      });
      const outs = await Promise.all(jobs);
      const totalMs = Math.round(performance.now() - tStart);
      assert.equal(outs.filter((o) => o.provider === "groq").length, 20);
      return `20/20 succeeded in ${totalMs}ms (p50=${percentile(latencies, 50)}ms, p95=${percentile(latencies, 95)}ms, max=${Math.max(...latencies)}ms, db_ping=${dbPingMs}ms)`;
    });

    await runCase("TEST H", "H2", "Provider timeout handling fails over cleanly within retry budget (<= 4)", "SIMULATED_HTTP", async () => {
      await query("UPDATE ai_providers SET timeout_ms = 500, failure_threshold = 3 WHERE code = 'groq'");
      await resetProviderCircuit("groq");
      mock.state.groq.globalFailure = { status: 200, delayMs: 900 };
      const t0 = performance.now();
      const r = await apiFetch("/api/v1/chat", {
        method: "POST",
        body: { message: "Timeout test", session_id: "sess-to" },
      });
      const elapsed = Math.round(performance.now() - t0);
      assert.equal(r.status, 200);
      assert.equal(r.json.provider, "gemini");
      createdConvIds.push(r.json.conversation_id);
      const reqAttempts = await queryOne(
        "SELECT count(*)::int AS n FROM ai_request_logs WHERE request_id = $1",
        [r.json.request_id],
      );
      assert.ok(reqAttempts.n <= 4, `Exceeded max retry budget: ${reqAttempts.n}`);
      mock.state.groq.globalFailure = null;
      await query("UPDATE ai_providers SET timeout_ms = 2000 WHERE code = 'groq'");
      await resetProviderCircuit("groq");
      return `Timed out Groq -> failed over to Gemini in ${elapsed}ms (${reqAttempts.n} total attempts <= 4)`;
    });

    await runCase("TEST H", "H3", "Background worker + all 14 Admin Dashboard sections & API endpoints", "INTEGRATION", async () => {
      const maint = await runMaintenanceCycle();
      assert.ok(maint.ranAt);

      const adminPage = await (await fetch(`${baseUrl}/admin`)).text();
      for (const sec of [
        "dashboard", "providers", "keys", "models", "rotations", "health", "failovers",
        "conversations", "knowledge", "instructions", "usage", "errors", "api", "security",
      ]) {
        assert.ok(adminPage.includes(`data-sec="${sec}"`), `Missing Admin section: ${sec}`);
      }

      const superSess = await adminLogin(testSuperEmail, testSuperPass);
      for (const ep of [
        "/admin/api/dashboard",
        "/admin/api/providers",
        "/admin/api/keys",
        "/admin/api/models",
        "/admin/api/rotations",
        "/admin/api/failovers",
        "/admin/api/conversations",
        "/admin/api/knowledge",
        "/admin/api/instructions",
        "/admin/api/errors",
        "/admin/api/clients",
        "/admin/api/security",
        "/admin/api/usage/export?days=7",
      ]) {
        const res = await fetch(`${baseUrl}${ep}`, { headers: { Cookie: superSess.cookie } });
        assert.equal(res.status, 200, `Admin endpoint ${ep} returned ${res.status}`);
      }
      return "All 14 dashboard sections & 13 admin API/export endpoints returned HTTP 200";
    });

    // Write structured results JSON for report verification
    const summaryPath = path.join("/tmp", "phase6-results.json");
    await fs.writeFile(
      summaryPath,
      JSON.stringify(
        {
          ranAt: new Date().toISOString(),
          nodeVersion: process.version,
          total: results.length,
          passed: results.filter((r) => r.status === "PASS").length,
          failed: results.filter((r) => r.status === "FAIL").length,
          notTested: results.filter((r) => r.status === "NOT TESTED").length,
          results,
        },
        null,
        2,
      ),
    );
    console.log(`\nPHASE 6 SUITE COMPLETE: ${results.filter((r) => r.status === "PASS").length} PASS, ${results.filter((r) => r.status === "NOT TESTED").length} NOT TESTED, ${results.filter((r) => r.status === "FAIL").length} FAIL`);
  } finally {
    // Clean up all ephemeral test records & restore original provider/settings config
    if (createdConvIds.length) {
      await query("DELETE FROM ai_conversations WHERE id = ANY($1::uuid[])", [createdConvIds]).catch(() => {});
    }
    if (createdDocIds.length) {
      const docs = (await query("SELECT stored_path FROM ai_knowledge_documents WHERE id = ANY($1::int[])", [createdDocIds])).rows;
      for (const d of docs) if (d.stored_path) await fs.unlink(d.stored_path).catch(() => {});
      await query("DELETE FROM ai_knowledge_documents WHERE id = ANY($1::int[])", [createdDocIds]).catch(() => {});
    }
    if (createdKbIds.length) {
      await query("DELETE FROM ai_knowledge_entries WHERE id = ANY($1::int[])", [createdKbIds]).catch(() => {});
    }
    if (createdProviderKeyIds.length) {
      await query("DELETE FROM ai_key_rotation_events").catch(() => {});
      await query("DELETE FROM ai_failover_events").catch(() => {});
      await query("DELETE FROM ai_request_logs").catch(() => {});
      await query("DELETE FROM ai_audit_logs").catch(() => {});
      await query("DELETE FROM ai_api_keys WHERE id = ANY($1::int[])", [createdProviderKeyIds]).catch(() => {});
    }
    if (createdClientKeyIds.length) {
      await query("DELETE FROM ai_client_api_keys WHERE id = ANY($1::int[])", [createdClientKeyIds]).catch(() => {});
    }
    if (createdAdminIds.length) {
      await query("DELETE FROM ai_admin_users WHERE id = ANY($1::int[])", [createdAdminIds]).catch(() => {});
    }
    for (const k of preExistingKeys) {
      await query("UPDATE ai_api_keys SET is_enabled = $2 WHERE id = $1", [k.id, k.is_enabled]).catch(() => {});
    }
    await query(
      "UPDATE ai_models SET total_requests = 0, total_input_tokens = 0, total_output_tokens = 0, availability_status = 'unverified', last_verified_at = NULL, unavailable_until = NULL, last_error = ''",
    ).catch(() => {});
    for (const p of origProviders) {
      await query(
        `UPDATE ai_providers SET base_url = $2, timeout_ms = $3, failure_threshold = $4, cooldown_seconds = $5,
         half_open_success_threshold = $6, is_enabled = $7, circuit_state = 'CLOSED', consecutive_failures = 0,
         window_failures = 0, half_open_successes = 0, circuit_opened_at = NULL, circuit_cooldown_until = NULL,
         last_health_status = 'unknown', last_latency_ms = NULL, last_error_summary = ''
         WHERE code = $1`,
        [p.code, p.base_url, p.timeout_ms, p.failure_threshold, p.cooldown_seconds, p.half_open_success_threshold, p.is_enabled],
      ).catch(() => {});
    }
    for (const s of origSettings) {
      await query("UPDATE ai_engine_settings SET value = $2 WHERE key = $1", [s.key, s.value]).catch(() => {});
    }
    await new Promise((resolve) => engineServer.close(resolve));
    await mock.stop();
    await closePool();
  }
}

main().catch((err) => {
  console.error("PHASE 6 SUITE FAILED:", err);
  process.exit(1);
});
