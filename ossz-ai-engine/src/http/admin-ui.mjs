/**
 * Independent 14-Section Administration Dashboard UI served at `GET /admin`.
 * Zero external CDN dependencies — clean, luxury-minimalist OSSZ palette,
 * responsive mobile/desktop layout, strict XSS escaping (`esc()`), and CSRF
 * header forwarding on every mutating action.
 */
export function renderAdminDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OSSZ AI Engine — Administration</title>
<style>
  :root {
    --ink: #1b1917; --ink-soft: #4a453f; --muted: #706961;
    --canvas: #f7f7f8; --paper: #ffffff; --line: #e4e5e8;
    --accent: #9b5f2f; --accent-soft: #f6efe9;
    --ok-bg: #ecfdf5; --ok-fg: #065f46; --ok-bd: #a7f3d0;
    --warn-bg: #fffbeb; --warn-fg: #92400e; --warn-bd: #fde68a;
    --err-bg: #fef2f2; --err-fg: #991b1b; --err-bd: #fecaca;
    --info-bg: #eff6ff; --info-fg: #1e40af; --info-bd: #bfdbfe;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--canvas); color: var(--ink); font-size: 14px; line-height: 1.5; }
  button, input, select, textarea { font: inherit; color: inherit; }
  .hidden { display: none !important; }
  .shell { display: flex; min-height: 100vh; }
  .sidebar { width: 256px; background: var(--paper); border-right: 1px solid var(--line); padding: 20px 14px; display: flex; flex-direction: column; gap: 6px; position: sticky; top: 0; height: 100vh; overflow-y: auto; flex-shrink: 0; }
  .brand { padding: 4px 10px 14px; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
  .brand small { display: block; font-size: 10px; letter-spacing: .2em; text-transform: uppercase; color: var(--accent); font-weight: 600; }
  .brand strong { font-size: 17px; letter-spacing: .04em; font-weight: 600; }
  .nav-group { font-size: 10px; text-transform: uppercase; letter-spacing: .16em; color: var(--muted); padding: 10px 10px 4px; font-weight: 600; }
  .nav-btn { display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; padding: 8px 10px; border-radius: 8px; text-align: left; cursor: pointer; font-size: 13px; color: var(--ink-soft); transition: background .15s, color .15s; }
  .nav-btn:hover { background: var(--canvas); color: var(--ink); }
  .nav-btn.active { background: var(--ink); color: #fff; font-weight: 500; }
  .nav-num { font-size: 10px; opacity: .55; width: 16px; font-variant-numeric: tabular-nums; }
  .main { flex: 1; min-width: 0; padding: 28px 32px 64px; max-width: 1280px; margin: 0 auto; }
  .topbar { display: none; background: var(--paper); border-bottom: 1px solid var(--line); padding: 12px 16px; align-items: center; justify-content: space-between; position: sticky; top: 0; z-index: 30; }
  @media (max-width: 960px) {
    .shell { flex-direction: column; }
    .topbar { display: flex; }
    .sidebar { position: fixed; left: 0; top: 53px; bottom: 0; height: auto; z-index: 40; transform: translateX(-100%); transition: transform .2s ease; box-shadow: 0 20px 40px rgba(0,0,0,.15); }
    .sidebar.open { transform: translateX(0); }
    .main { padding: 18px 14px 48px; }
  }
  .page-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; padding-bottom: 18px; border-bottom: 1px solid var(--line); margin-bottom: 22px; }
  .eyebrow { font-size: 10px; text-transform: uppercase; letter-spacing: .2em; color: var(--muted); font-weight: 600; margin: 0; }
  h1 { margin: 4px 0 0; font-size: 26px; font-weight: 500; letter-spacing: -.015em; }
  h2 { margin: 0 0 12px; font-size: 16px; font-weight: 600; }
  .sub { margin: 4px 0 0; color: var(--ink-soft); font-size: 13px; }
  .grid { display: grid; gap: 14px; }
  .g-2 { grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
  .g-3 { grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
  .g-4 { grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); }
  .card { background: var(--paper); border: 1px solid var(--line); border-radius: 14px; padding: 18px; box-shadow: 0 1px 2px rgba(27,25,23,.03); }
  .card.dark { background: linear-gradient(135deg,#1b1917 0%,#2d2621 70%,#3f2f23 100%); color: #fff; border-color: #2d2621; }
  .card.dark .eyebrow, .card.dark .kpi-sub { color: rgba(255,255,255,.72); }
  .kpi-val { font-size: 28px; font-weight: 500; margin: 8px 0 2px; font-variant-numeric: tabular-nums; }
  .kpi-sub { font-size: 11px; color: var(--muted); }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); font-size: 12px; font-weight: 500; cursor: pointer; text-decoration: none; }
  .btn:hover { border-color: var(--ink); }
  .btn.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
  .btn.primary:hover { background: var(--accent); border-color: var(--accent); }
  .btn.danger { color: var(--err-fg); border-color: var(--err-bd); background: var(--err-bg); }
  .btn.sm { padding: 5px 10px; font-size: 11px; border-radius: 6px; }
  .btn:disabled { opacity: .5; cursor: not-allowed; }
  .field { width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--paper); font-size: 13px; }
  .field:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(155,95,47,.14); }
  label.lbl { display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .09em; color: var(--muted); margin-bottom: 4px; }
  .pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 500; border: 1px solid var(--line); background: var(--canvas); white-space: nowrap; }
  .pill.ok { background: var(--ok-bg); color: var(--ok-fg); border-color: var(--ok-bd); }
  .pill.warn { background: var(--warn-bg); color: var(--warn-fg); border-color: var(--warn-bd); }
  .pill.err { background: var(--err-bg); color: var(--err-fg); border-color: var(--err-bd); }
  .pill.info { background: var(--info-bg); color: var(--info-fg); border-color: var(--info-bd); }
  .tbl-wrap { overflow-x: auto; background: var(--paper); border: 1px solid var(--line); border-radius: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: .1em; color: var(--muted); background: #fafafa; padding: 10px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  tr:last-child td { border-bottom: 0; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .mt { margin-top: 16px; }
  .toast { position: fixed; right: 20px; bottom: 20px; z-index: 90; max-width: 420px; padding: 12px 16px; border-radius: 10px; font-size: 13px; box-shadow: 0 12px 28px rgba(0,0,0,.18); border: 1px solid var(--line); background: var(--paper); }
  .toast.ok { background: var(--ok-bg); color: var(--ok-fg); border-color: var(--ok-bd); }
  .toast.err { background: var(--err-bg); color: var(--err-fg); border-color: var(--err-bd); }
  .login-wrap { min-height: 100vh; display: grid; place-items: center; padding: 20px; }
  .login-card { width: 100%; max-width: 400px; }
  .msg-bubble { padding: 10px 12px; border-radius: 10px; margin-bottom: 8px; border: 1px solid var(--line); font-size: 13px; white-space: pre-wrap; }
  .msg-bubble.user { background: var(--canvas); }
  .msg-bubble.assistant { background: var(--accent-soft); border-color: rgba(155,95,47,.25); }
  pre.codebox { background: #161514; color: #f4f2ef; padding: 14px; border-radius: 10px; overflow-x: auto; font-size: 11.5px; margin: 8px 0 0; }
</style>
</head>
<body>
<div id="loginView" class="login-wrap hidden">
  <form id="loginForm" class="card login-card">
    <p class="eyebrow">Independent AI Engine</p>
    <h1>OSSZ AI Admin</h1>
    <p class="sub">Sign in to manage Groq &amp; Gemini providers, encrypted API keys, failover, knowledge base, and analytics.</p>
    <div class="mt">
      <label class="lbl" for="lEmail">Admin email</label>
      <input id="lEmail" type="email" class="field" required autocomplete="username" placeholder="ai-admin@osszcollection.com" />
    </div>
    <div class="mt">
      <label class="lbl" for="lPass">Password</label>
      <input id="lPass" type="password" class="field" required autocomplete="current-password" />
    </div>
    <p id="loginErr" class="sub hidden" style="color:var(--err-fg);margin-top:10px;"></p>
    <button type="submit" class="btn primary mt" style="width:100%;padding:10px;">Sign in</button>
    <p class="kpi-sub mt" style="text-align:center;">Standalone infrastructure · Zero coupling to OSSZ storefront</p>
  </form>
</div>

<div id="appView" class="hidden">
  <div class="topbar">
    <button type="button" class="btn sm" id="menuToggle">Menu</button>
    <strong>OSSZ AI Engine</strong>
    <button type="button" class="btn sm" id="topLogout">Sign out</button>
  </div>
  <div class="shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <small>Standalone Infrastructure</small>
        <strong>OSSZ AI Engine</strong>
      </div>
      <div class="nav-group">Overview</div>
      <button class="nav-btn active" data-sec="dashboard"><span class="nav-num">01</span>Dashboard</button>
      <div class="nav-group">Providers &amp; Reliability</div>
      <button class="nav-btn" data-sec="providers"><span class="nav-num">02</span>AI Providers</button>
      <button class="nav-btn" data-sec="keys"><span class="nav-num">03</span>API Key Management</button>
      <button class="nav-btn" data-sec="models"><span class="nav-num">04</span>Model Configuration</button>
      <button class="nav-btn" data-sec="rotations"><span class="nav-num">05</span>Key Rotation Monitor</button>
      <button class="nav-btn" data-sec="health"><span class="nav-num">06</span>Provider Health</button>
      <button class="nav-btn" data-sec="failovers"><span class="nav-num">07</span>Failover Monitoring</button>
      <div class="nav-group">Conversational Core</div>
      <button class="nav-btn" data-sec="conversations"><span class="nav-num">08</span>Conversations</button>
      <button class="nav-btn" data-sec="knowledge"><span class="nav-num">09</span>Knowledge Base</button>
      <button class="nav-btn" data-sec="instructions"><span class="nav-num">10</span>System Instructions</button>
      <div class="nav-group">Telemetry &amp; Security</div>
      <button class="nav-btn" data-sec="usage"><span class="nav-num">11</span>Usage Statistics</button>
      <button class="nav-btn" data-sec="errors"><span class="nav-num">12</span>Error Logs</button>
      <button class="nav-btn" data-sec="api"><span class="nav-num">13</span>API Configuration</button>
      <button class="nav-btn" data-sec="security"><span class="nav-num">14</span>Security Settings</button>
      <div style="margin-top:auto;padding-top:14px;border-top:1px solid var(--line);">
        <div id="adminBadge" class="kpi-sub" style="padding:0 8px 8px;"></div>
        <button class="btn sm" id="logoutBtn" style="width:100%;">Sign out</button>
      </div>
    </aside>
    <main class="main" id="content">Loading…</main>
  </div>
</div>

<div id="toast" class="toast hidden" role="status"></div>

<script>
(function(){
  const state = { admin: null, csrf: "", section: "dashboard", days: 30, convDetail: null };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
      .replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString("en-US"); }
  function fmtDate(d) {
    if (!d) return "—";
    try { return new Date(d).toLocaleString("en-GB",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}); }
    catch { return String(d); }
  }
  function statusPill(st) {
    const s = String(st || "unknown").toLowerCase();
    const cls = ["active","healthy","closed","verified","indexed","operational","positive"].includes(s) ? "ok"
      : ["cooldown","degraded","half_open","unverified","escalated","pending","restarted"].includes(s) ? "warn"
      : ["invalid","open","unavailable","quota_exhausted","failed","negative","expired","deleted"].includes(s) ? "err"
      : "info";
    return '<span class="pill '+cls+'">'+esc(st)+'</span>';
  }
  let toastTimer = null;
  function notify(msg, ok = true) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.className = "toast " + (ok ? "ok" : "err");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 4500);
  }
  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body && !(opts.body instanceof FormData) && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (opts.method && !["GET","HEAD"].includes(opts.method.toUpperCase()) && state.csrf) {
      headers["X-CSRF-Token"] = state.csrf;
    }
    const res = await fetch(path, { credentials: "include", ...opts, headers });
    const json = await res.json().catch(() => ({ success: false, error: { message: "HTTP " + res.status } }));
    if (res.status === 401 && !path.includes("/auth/login")) {
      showLogin();
      throw new Error("Session expired");
    }
    if (!res.ok || json.success === false) {
      throw new Error(json?.error?.message || "Request failed (" + res.status + ")");
    }
    return json;
  }

  function showLogin() {
    document.getElementById("loginView").classList.remove("hidden");
    document.getElementById("appView").classList.add("hidden");
  }
  function showApp() {
    document.getElementById("loginView").classList.add("hidden");
    document.getElementById("appView").classList.remove("hidden");
    document.getElementById("adminBadge").innerHTML =
      "<strong>" + esc(state.admin.full_name) + "</strong><br>" + esc(state.admin.email) + " · " + esc(state.admin.role);
  }

  async function loadSection(sec) {
    state.section = sec;
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.sec === sec));
    document.getElementById("sidebar").classList.remove("open");
    const root = document.getElementById("content");
    root.innerHTML = '<p class="sub">Loading…</p>';
    try {
      if (sec === "dashboard") await renderDashboard(root);
      else if (sec === "providers") await renderProviders(root);
      else if (sec === "keys") await renderKeys(root);
      else if (sec === "models") await renderModels(root);
      else if (sec === "rotations") await renderRotations(root);
      else if (sec === "health") await renderHealth(root);
      else if (sec === "failovers") await renderFailovers(root);
      else if (sec === "conversations") await renderConversations(root);
      else if (sec === "knowledge") await renderKnowledge(root);
      else if (sec === "instructions") await renderInstructions(root);
      else if (sec === "usage") await renderUsage(root);
      else if (sec === "errors") await renderErrors(root);
      else if (sec === "api") await renderApiConfig(root);
      else if (sec === "security") await renderSecurity(root);
    } catch (err) {
      if (err.message !== "Session expired") {
        root.innerHTML = '<div class="card" style="color:var(--err-fg);">Error: ' + esc(err.message) + '</div>';
      }
    }
  }

  /* 01. DASHBOARD */
  async function renderDashboard(root) {
    const d = await api("/admin/api/dashboard?days=" + state.days);
    const k = d.indicators;
    const p1 = d.primary_provider;
    const p2 = d.secondary_provider;
    root.innerHTML = \`
      <div class="page-head">
        <div>
          <p class="eyebrow">01 · Operational Overview</p>
          <h1>AI Engine Dashboard</h1>
          <p class="sub">Strict hierarchy: <strong>GROQ (Primary)</strong> → <strong>GOOGLE GEMINI (Secondary)</strong></p>
        </div>
        <div class="row">
          <select id="dashDays" class="field" style="width:auto;">
            <option value="1" \${state.days===1?"selected":""}>Last 24 hours</option>
            <option value="7" \${state.days===7?"selected":""}>Last 7 days</option>
            <option value="30" \${state.days===30?"selected":""}>Last 30 days</option>
            <option value="90" \${state.days===90?"selected":""}>Last 90 days</option>
          </select>
          <button class="btn" data-test-prov="groq">Test Groq</button>
          <button class="btn" data-test-prov="gemini">Test Gemini</button>
        </div>
      </div>
      <div class="grid g-4">
        <div class="card dark">
          <p class="eyebrow">Primary Provider</p>
          <div class="kpi-val">\${esc((p1?.code||"groq").toUpperCase())}</div>
          <div class="kpi-sub">Circuit: \${esc(p1?.circuit_state||"—")} · \${esc(p1?.last_health_status||"unknown")}</div>
        </div>
        <div class="card">
          <p class="eyebrow">Secondary Provider</p>
          <div class="kpi-val">\${esc((p2?.code||"gemini").toUpperCase())}</div>
          <div class="kpi-sub">Circuit: \${esc(p2?.circuit_state||"—")} · \${esc(p2?.last_health_status||"unknown")}</div>
        </div>
        <div class="card">
          <p class="eyebrow">API Keys (Active / Disabled)</p>
          <div class="kpi-val">\${k.active_api_keys} <span style="font-size:15px;color:var(--muted);">/ \${k.disabled_api_keys} off</span></div>
          <div class="kpi-sub">\${k.cooldown_api_keys} cooldown · \${k.quota_exhausted_keys} quota · \${k.invalid_api_keys} invalid</div>
        </div>
        <div class="card">
          <p class="eyebrow">Requests (OK / Failed)</p>
          <div class="kpi-val">\${fmtNum(k.successful_requests)} <span style="font-size:15px;color:var(--err-fg);">/ \${fmtNum(k.failed_requests)}</span></div>
          <div class="kpi-sub">Error rate \${k.error_rate_pct}% · Avg \${k.avg_latency_ms}ms</div>
        </div>
        <div class="card">
          <p class="eyebrow">Key Rotation Events</p>
          <div class="kpi-val">\${fmtNum(k.key_rotation_events)}</div>
          <div class="kpi-sub">Automatic pool switches</div>
        </div>
        <div class="card">
          <p class="eyebrow">Provider Failovers</p>
          <div class="kpi-val">\${fmtNum(k.provider_failover_events)}</div>
          <div class="kpi-sub">\${k.model_fallback_events} model fallbacks · \${k.provider_recoveries} recoveries</div>
        </div>
        <div class="card">
          <p class="eyebrow">Token Consumption</p>
          <div class="kpi-val">\${fmtNum(k.total_tokens)}</div>
          <div class="kpi-sub">In: \${fmtNum(k.input_tokens)} · Out: \${fmtNum(k.output_tokens)}</div>
        </div>
        <div class="card">
          <p class="eyebrow">Conversation Volume</p>
          <div class="kpi-val">\${fmtNum(k.window_conversations)}</div>
          <div class="kpi-sub">\${k.active_conversations} active · \${k.escalated_conversations} escalated · \${k.active_knowledge_entries} KB entries</div>
        </div>
      </div>

      <div class="grid g-2 mt">
        <div class="card">
          <h2>Model Usage</h2>
          \${d.model_usage.length === 0 ? '<p class="sub">No model requests recorded yet.</p>' : \`
            <table><thead><tr><th>Provider</th><th>Model</th><th>Req</th><th>Tokens</th><th>Latency</th></tr></thead><tbody>
              \${d.model_usage.map(m => \`<tr><td>\${esc(m.provider_code)}</td><td class="mono">\${esc(m.model_identifier)}</td><td>\${fmtNum(m.requests)}</td><td>\${fmtNum(m.total_tokens)}</td><td>\${m.avg_latency_ms}ms</td></tr>\`).join("")}
            </tbody></table>\`}
        </div>
        <div class="card">
          <h2>Error Frequency</h2>
          \${d.error_frequency.length === 0 ? '<p class="sub">Zero errors recorded in this window.</p>' : \`
            <table><thead><tr><th>Class</th><th>Provider</th><th>Count</th><th>Last seen</th></tr></thead><tbody>
              \${d.error_frequency.map(e => \`<tr><td>\${statusPill(e.error_class||"unknown")}</td><td>\${esc(e.provider_code)}</td><td>\${fmtNum(e.count)}</td><td>\${fmtDate(e.last_seen)}</td></tr>\`).join("")}
            </tbody></table>\`}
        </div>
      </div>\`;
    document.getElementById("dashDays").onchange = (e) => { state.days = Number(e.target.value); loadSection("dashboard"); };
    root.querySelectorAll("[data-test-prov]").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const r = await api("/admin/api/providers/" + btn.dataset.testProv + "/test", { method: "POST" });
          notify(r.result.message, r.result.ok);
          loadSection("dashboard");
        } catch (err) { notify(err.message, false); btn.disabled = false; }
      };
    });
  }

  /* 02. AI PROVIDERS */
  async function renderProviders(root) {
    const d = await api("/admin/api/providers");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">02 · Provider Hierarchy</p><h1>AI Providers</h1>
        <p class="sub">Registered adapters: <code>\${esc(d.registered_adapters.join(", "))}</code>. Priority is locked: Groq (primary) → Gemini (secondary).</p></div>
      </div>
      <div class="grid g-2">
        \${d.providers.map(p => \`
          <form class="card prov-form" data-code="\${esc(p.code)}">
            <div class="row" style="justify-content:space-between;">
              <div><strong>\${esc(p.name)}</strong> <span class="pill info">\${esc(p.role)} · #\${p.priority}</span></div>
              \${statusPill(p.circuit_state)}
            </div>
            <p class="kpi-sub mt">Keys: \${p.active_keys}/\${p.total_keys} active · Models enabled: \${p.enabled_models} · Last latency: \${p.last_latency_ms ?? "—"}ms</p>
            <div class="mt"><label class="lbl">Base URL</label><input name="base_url" class="field mono" value="\${esc(p.base_url)}" /></div>
            <div class="grid g-3 mt">
              <div><label class="lbl">Timeout (ms)</label><input name="timeout_ms" type="number" class="field" value="\${p.timeout_ms}" /></div>
              <div><label class="lbl">CB Fail Threshold</label><input name="failure_threshold" type="number" class="field" value="\${p.failure_threshold}" /></div>
              <div><label class="lbl">CB Cooldown (s)</label><input name="cooldown_seconds" type="number" class="field" value="\${p.cooldown_seconds}" /></div>
            </div>
            <div class="row mt" style="justify-content:space-between;">
              <label><input type="checkbox" name="is_enabled" \${p.is_enabled?"checked":""} /> Provider enabled</label>
              <div class="row">
                <button type="button" class="btn sm" data-tp="\${esc(p.code)}">Test connection</button>
                <button type="submit" class="btn primary sm">Save</button>
              </div>
            </div>
          </form>\`).join("")}
      </div>\`;
    root.querySelectorAll(".prov-form").forEach((f) => {
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        try {
          await api("/admin/api/providers/" + f.dataset.code, {
            method: "PATCH",
            body: JSON.stringify({
              base_url: fd.get("base_url"),
              timeout_ms: Number(fd.get("timeout_ms")),
              failure_threshold: Number(fd.get("failure_threshold")),
              cooldown_seconds: Number(fd.get("cooldown_seconds")),
              is_enabled: fd.get("is_enabled") === "on",
            }),
          });
          notify("Provider updated.");
          loadSection("providers");
        } catch (err) { notify(err.message, false); }
      };
    });
    root.querySelectorAll("[data-tp]").forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await api("/admin/api/providers/" + b.dataset.tp + "/test", { method: "POST" });
          notify(r.result.message, r.result.ok);
          loadSection("providers");
        } catch (err) { notify(err.message, false); b.disabled = false; }
      };
    });
  }

  /* 03. API KEY MANAGEMENT */
  async function renderKeys(root) {
    const d = await api("/admin/api/keys");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">03 · Encrypted Credential Pools</p><h1>API Key Management</h1>
        <p class="sub">Keys are encrypted at rest with AES-256-GCM and strictly masked. Plaintext secrets are never returned.</p></div>
        <button class="btn" id="recoverBtn">Recover eligible keys</button>
      </div>
      <form id="addKeyForm" class="card grid g-4" style="align-items:end;">
        <div><label class="lbl">Provider</label><select name="provider_code" class="field"><option value="groq">Groq (Primary)</option><option value="gemini">Google Gemini (Secondary)</option></select></div>
        <div><label class="lbl">Alias / Label</label><input name="label" class="field" required placeholder="Groq Prod Key #1" /></div>
        <div><label class="lbl">API Key Secret</label><input name="api_key" type="password" class="field mono" required placeholder="gsk_... or AIza..." autocomplete="new-password" /></div>
        <div class="row">
          <div style="width:76px;"><label class="lbl">Priority</label><input name="priority" type="number" class="field" value="1" min="1" /></div>
          <button type="submit" class="btn primary" style="flex:1;">Add key</button>
        </div>
      </form>
      <div class="tbl-wrap mt">
        <table>
          <thead><tr><th>Provider</th><th>Label &amp; Masked Key</th><th>Priority</th><th>Status</th><th>OK / Fail / 429</th><th>Tokens</th><th>Last Used</th><th>Actions</th></tr></thead>
          <tbody>
            \${d.keys.length===0 ? '<tr><td colspan="8" class="sub">No API keys registered yet. Add Groq and Gemini keys above.</td></tr>' :
            d.keys.map(k => \`<tr>
              <td><span class="pill info">\${esc(k.provider_code)}</span></td>
              <td><strong>\${esc(k.label)}</strong><div class="mono" style="color:var(--muted);">\${esc(k.masked_key)}</div>\${k.last_error_class ? '<div style="font-size:11px;color:var(--err-fg);">'+esc(k.last_error_class)+'</div>':''}</td>
              <td>#\${k.priority}</td>
              <td>\${statusPill(k.status)}</td>
              <td>\${k.success_count} / \${k.failure_count} / \${k.rate_limit_count}</td>
              <td>\${fmtNum(k.tokens_used_total)}</td>
              <td>\${fmtDate(k.last_used_at)}</td>
              <td class="row">
                <button class="btn sm" data-tk="\${k.id}">Test</button>
                <button class="btn sm" data-tog="\${k.id}" data-en="\${k.is_enabled?1:0}">\${k.is_enabled?"Disable":"Enable"}</button>
                <button class="btn sm" data-rep="\${k.id}">Replace</button>
                <button class="btn sm danger" data-del="\${k.id}">Delete</button>
              </td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
    document.getElementById("addKeyForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/admin/api/keys", {
          method: "POST",
          body: JSON.stringify({
            provider_code: fd.get("provider_code"),
            label: fd.get("label"),
            api_key: fd.get("api_key"),
            priority: Number(fd.get("priority")),
          }),
        });
        notify("API key encrypted and stored.");
        loadSection("keys");
      } catch (err) { notify(err.message, false); }
    };
    document.getElementById("recoverBtn").onclick = async () => {
      const r = await api("/admin/api/keys/recover", { method: "POST" });
      notify("Recovered " + r.recovered + " key(s).");
      loadSection("keys");
    };
    root.querySelectorAll("[data-tk]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api("/admin/api/keys/" + b.dataset.tk + "/test", { method: "POST" });
        notify(r.result.message, r.result.ok);
        loadSection("keys");
      } catch (err) { notify(err.message, false); b.disabled = false; }
    });
    root.querySelectorAll("[data-tog]").forEach(b => b.onclick = async () => {
      try {
        await api("/admin/api/keys/" + b.dataset.tog, {
          method: "PATCH",
          body: JSON.stringify({ is_enabled: b.dataset.en !== "1", reactivate: b.dataset.en !== "1" }),
        });
        notify("Key status updated.");
        loadSection("keys");
      } catch (err) { notify(err.message, false); }
    });
    root.querySelectorAll("[data-rep]").forEach(b => b.onclick = async () => {
      const secret = prompt("Paste new replacement API key secret (stored encrypted at rest):");
      if (!secret) return;
      try {
        await api("/admin/api/keys/" + b.dataset.rep, { method: "PATCH", body: JSON.stringify({ api_key: secret, reactivate: true }) });
        notify("Key secret rotated & reactivated.");
        loadSection("keys");
      } catch (err) { notify(err.message, false); }
    });
    root.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
      if (!confirm("Delete this API key permanently?")) return;
      try {
        await api("/admin/api/keys/" + b.dataset.del, { method: "DELETE" });
        notify("API key removed.");
        loadSection("keys");
      } catch (err) { notify(err.message, false); }
    });
  }

  /* 04. MODEL CONFIGURATION */
  async function renderModels(root) {
    const d = await api("/admin/api/models");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">04 · Configurable Priority Order</p><h1>Model Configuration</h1>
        <p class="sub">Modify Groq &amp; Gemini models without editing code. Verify model availability via the provider API before activating.</p></div>
      </div>
      <form id="addModelForm" class="card grid g-4" style="align-items:end;">
        <div><label class="lbl">Provider</label><select name="provider_code" class="field"><option value="groq">Groq</option><option value="gemini">Gemini</option></select></div>
        <div><label class="lbl">Model Identifier</label><input name="model_identifier" class="field mono" required placeholder="openai/gpt-oss-120b" /></div>
        <div><label class="lbl">Display Name</label><input name="display_name" class="field" placeholder="Optional label" /></div>
        <div class="row">
          <div style="width:76px;"><label class="lbl">Priority</label><input name="priority" type="number" class="field" value="4" min="1" /></div>
          <button type="submit" class="btn primary" style="flex:1;">Add model</button>
        </div>
      </form>
      <div class="tbl-wrap mt">
        <table>
          <thead><tr><th>Provider</th><th>Priority</th><th>Model Identifier</th><th>Availability</th><th>Requests / Tokens</th><th>Enabled</th><th>Actions</th></tr></thead>
          <tbody>
            \${d.models.map(m => \`<tr>
              <td><span class="pill info">\${esc(m.provider_code)}</span></td>
              <td><input type="number" min="1" value="\${m.priority}" data-mp="\${m.id}" class="field" style="width:68px;padding:4px 6px;" /></td>
              <td><strong class="mono">\${esc(m.model_identifier)}</strong><div class="kpi-sub">\${esc(m.display_name)}\${m.use_for_summarization?" · summarizer":""}</div></td>
              <td>\${statusPill(m.availability_status)}<div class="kpi-sub">\${fmtDate(m.last_verified_at)}</div></td>
              <td>\${fmtNum(m.total_requests)} / \${fmtNum(Number(m.total_input_tokens)+Number(m.total_output_tokens))}</td>
              <td>\${statusPill(m.is_enabled?"active":"disabled")}</td>
              <td class="row">
                <button class="btn sm" data-vm="\${m.id}">Verify API</button>
                <button class="btn sm" data-tm="\${m.id}" data-en="\${m.is_enabled?1:0}">\${m.is_enabled?"Disable":"Enable"}</button>
                <button class="btn sm danger" data-dm="\${m.id}">Delete</button>
              </td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
    document.getElementById("addModelForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/admin/api/models", {
          method: "POST",
          body: JSON.stringify({
            provider_code: fd.get("provider_code"),
            model_identifier: fd.get("model_identifier"),
            display_name: fd.get("display_name") || fd.get("model_identifier"),
            priority: Number(fd.get("priority")),
          }),
        });
        notify("Model added.");
        loadSection("models");
      } catch (err) { notify(err.message, false); }
    };
    root.querySelectorAll("[data-mp]").forEach(inp => inp.onchange = async () => {
      await api("/admin/api/models/" + inp.dataset.mp, { method: "PATCH", body: JSON.stringify({ priority: Number(inp.value) }) });
      notify("Model priority updated.");
      loadSection("models");
    });
    root.querySelectorAll("[data-vm]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api("/admin/api/models/" + b.dataset.vm + "/verify", { method: "POST" });
        notify(r.result.message, Boolean(r.result.available));
        loadSection("models");
      } catch (err) { notify(err.message, false); b.disabled = false; }
    });
    root.querySelectorAll("[data-tm]").forEach(b => b.onclick = async () => {
      await api("/admin/api/models/" + b.dataset.tm, { method: "PATCH", body: JSON.stringify({ is_enabled: b.dataset.en !== "1", clear_unavailable: true }) });
      notify("Model status updated.");
      loadSection("models");
    });
    root.querySelectorAll("[data-dm]").forEach(b => b.onclick = async () => {
      if (!confirm("Delete this model configuration?")) return;
      await api("/admin/api/models/" + b.dataset.dm, { method: "DELETE" });
      notify("Model removed.");
      loadSection("models");
    });
  }

  /* 05. KEY ROTATION MONITORING */
  async function renderRotations(root) {
    const d = await api("/admin/api/rotations");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">05 · Pool Telemetry</p><h1>Key Rotation Monitoring</h1>
        <p class="sub">Real-time quota headroom, cooldown recovery windows, and rotation audit trail.</p></div>
      </div>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Provider</th><th>Alias</th><th>Status</th><th>Rem. Req</th><th>Rem. Tokens</th><th>Cooldown / Reset</th><th>Consec. Fails</th></tr></thead>
          <tbody>
            \${d.keys.length===0 ? '<tr><td colspan="7" class="sub">No keys configured.</td></tr>' :
            d.keys.map(k => \`<tr>
              <td>\${esc(k.provider_code)}</td>
              <td><strong>\${esc(k.label)}</strong> <span class="mono" style="color:var(--muted);">\${esc(k.masked_key)}</span></td>
              <td>\${statusPill(k.status)}</td>
              <td>\${k.remaining_requests ?? "—"}</td>
              <td>\${k.remaining_tokens ?? "—"}</td>
              <td>\${fmtDate(k.cooldown_until || k.quota_reset_at)}</td>
              <td>\${k.consecutive_failures}</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>
      <h2 class="mt">Recent Rotation Events</h2>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Time</th><th>Request ID</th><th>Provider</th><th>From → To</th><th>Reason</th><th>HTTP</th></tr></thead>
          <tbody>
            \${d.events.length===0 ? '<tr><td colspan="6" class="sub">No key rotation events recorded yet.</td></tr>' :
            d.events.map(ev => \`<tr>
              <td>\${fmtDate(ev.created_at)}</td>
              <td class="mono">\${esc(ev.request_id)}</td>
              <td>\${esc(ev.provider_code)}</td>
              <td>\${esc(ev.from_key_label)} → <strong>\${esc(ev.to_key_label)}</strong></td>
              <td>\${statusPill(ev.reason_class)}</td>
              <td>\${ev.http_status ?? "—"}</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
  }

  /* 06. PROVIDER HEALTH */
  async function renderHealth(root) {
    const d = await api("/admin/api/providers");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">06 · Circuit Breakers</p><h1>Provider Health</h1>
        <p class="sub">Persistent CLOSED / OPEN / HALF-OPEN state machine per provider. Groq automatically resumes primary priority upon recovery.</p></div>
        <button class="btn" id="runProbeBtn">Run health cycle</button>
      </div>
      <div class="grid g-2">
        \${d.providers.map(p => \`
          <div class="card">
            <div class="row" style="justify-content:space-between;">
              <h2>\${esc(p.name)}</h2>
              \${statusPill(p.circuit_state)}
            </div>
            <div class="grid g-2 mt" style="font-size:12.5px;">
              <div><span class="kpi-sub">Health:</span><br>\${statusPill(p.last_health_status)}</div>
              <div><span class="kpi-sub">Latency:</span><br><strong>\${p.last_latency_ms ?? "—"} ms</strong></div>
              <div><span class="kpi-sub">Window failures:</span><br>\${p.window_failures} / \${p.failure_threshold}</div>
              <div><span class="kpi-sub">Cooldown until:</span><br>\${fmtDate(p.circuit_cooldown_until)}</div>
              <div><span class="kpi-sub">Last success:</span><br>\${fmtDate(p.last_success_at)}</div>
              <div><span class="kpi-sub">Last failure:</span><br>\${fmtDate(p.last_failure_at)}</div>
            </div>
            \${p.last_error_summary ? '<p class="kpi-sub mt" style="color:var(--err-fg);">'+esc(p.last_error_summary)+'</p>':''}
            <div class="row mt">
              <button class="btn sm primary" data-hp="\${esc(p.code)}">Probe now</button>
              <button class="btn sm" data-rc="\${esc(p.code)}">Reset circuit → CLOSED</button>
            </div>
          </div>\`).join("")}
      </div>\`;
    document.getElementById("runProbeBtn").onclick = async () => {
      await api("/admin/api/security/maintenance", { method: "POST" });
      notify("Maintenance & probe cycle complete.");
      loadSection("health");
    };
    root.querySelectorAll("[data-hp]").forEach(b => b.onclick = async () => {
      const r = await api("/admin/api/providers/" + b.dataset.hp + "/test", { method: "POST" });
      notify(r.result.message, r.result.ok);
      loadSection("health");
    });
    root.querySelectorAll("[data-rc]").forEach(b => b.onclick = async () => {
      await api("/admin/api/providers/" + b.dataset.rc + "/reset-circuit", { method: "POST" });
      notify("Circuit reset to CLOSED.");
      loadSection("health");
    });
  }

  /* 07. FAILOVER MONITORING */
  async function renderFailovers(root) {
    const d = await api("/admin/api/failovers");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">07 · Audit Trail</p><h1>Failover Monitoring</h1>
        <p class="sub">Complete record of GROQ → GEMINI switches, model fallbacks, circuit openings, and Groq automatic recoveries.</p></div>
      </div>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Time</th><th>Event</th><th>Transition</th><th>Trigger</th><th>Circuit</th><th>Detail</th></tr></thead>
          <tbody>
            \${d.events.length===0 ? '<tr><td colspan="6" class="sub">No failover or circuit events recorded yet.</td></tr>' :
            d.events.map(e => \`<tr>
              <td>\${fmtDate(e.created_at)}</td>
              <td>\${statusPill(e.event_type)}</td>
              <td class="mono">\${esc(e.from_provider)}\${e.from_model?"/"+esc(e.from_model):""} → \${esc(e.to_provider||"—")}\${e.to_model?"/"+esc(e.to_model):""}</td>
              <td>\${esc(e.trigger_error_class || "—")} \${e.http_status?"("+e.http_status+")":""}</td>
              <td>\${esc(e.circuit_state_before||"—")} → \${esc(e.circuit_state_after||"—")}</td>
              <td>\${esc(e.detail)}</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
  }

  /* 08. CONVERSATIONS */
  async function renderConversations(root) {
    const d = await api("/admin/api/conversations");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">08 · Sessions &amp; Memory</p><h1>Conversations</h1>
        <p class="sub">Inspect transcripts, rolling summaries, working memory, escalations, and visitor feedback.</p></div>
      </div>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>ID / Title</th><th>Visitor</th><th>Lang</th><th>Status</th><th>Msgs</th><th>Last Provider</th><th>Updated</th><th>Actions</th></tr></thead>
          <tbody>
            \${d.conversations.length===0 ? '<tr><td colspan="8" class="sub">No conversations yet.</td></tr>' :
            d.conversations.map(c => \`<tr>
              <td><strong>\${esc(c.title || "(new conversation)")}</strong><div class="mono kpi-sub">\${esc(c.id)}</div></td>
              <td>\${esc(c.visitor_type)}\${c.external_customer_id?" · "+esc(c.external_customer_id):""}</td>
              <td><span class="pill">\${esc(c.language.toUpperCase())}</span></td>
              <td>\${statusPill(c.status)}</td>
              <td>\${c.message_count}</td>
              <td class="mono">\${esc(c.last_provider||"—")}\${c.last_model?" / "+esc(c.last_model):""}</td>
              <td>\${fmtDate(c.last_message_at)}</td>
              <td class="row">
                <button class="btn sm" data-vc="\${esc(c.id)}">View</button>
                <button class="btn sm danger" data-dc="\${esc(c.id)}">Delete</button>
              </td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>
      <div id="convPanel" class="mt"></div>\`;
    root.querySelectorAll("[data-vc]").forEach(b => b.onclick = async () => {
      const det = await api("/admin/api/conversations/" + b.dataset.vc);
      const p = document.getElementById("convPanel");
      p.innerHTML = \`
        <div class="card">
          <h2>Transcript · <span class="mono">\${esc(det.conversation.id)}</span></h2>
          \${det.conversation.summary ? '<p class="sub"><strong>Summary:</strong> '+esc(det.conversation.summary)+'</p>':''}
          <p class="kpi-sub"><strong>Working memory:</strong> <code>\${esc(JSON.stringify(det.conversation.working_memory||{}))}</code></p>
          <div class="mt">
            \${det.messages.map(m => \`<div class="msg-bubble \${esc(m.role)}"><div class="kpi-sub"><strong>\${esc(m.role.toUpperCase())}</strong> · \${fmtDate(m.created_at)}\${m.provider_code?" · "+esc(m.provider_code)+"/"+esc(m.model_identifier):""}</div>\${esc(m.content)}</div>\`).join("")}
          </div>
          \${det.feedback.length ? '<div class="mt"><strong>Feedback:</strong> '+det.feedback.map(f=>statusPill(f.rating)+' '+esc(f.comment)).join(" · ")+'</div>':''}
        </div>\`;
    });
    root.querySelectorAll("[data-dc]").forEach(b => b.onclick = async () => {
      if (!confirm("Delete this conversation?")) return;
      await api("/admin/api/conversations/" + b.dataset.dc, { method: "DELETE" });
      notify("Conversation deleted.");
      loadSection("conversations");
    });
  }

  /* 09. KNOWLEDGE BASE */
  async function renderKnowledge(root) {
    const d = await api("/admin/api/knowledge");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">09 · Provider-Independent Retrieval</p><h1>Knowledge Base</h1>
        <p class="sub">PostgreSQL full-text indexed FAQs, policies, delivery, payments, products, services, structured data, and uploaded documents.</p></div>
      </div>
      <div class="grid g-2">
        <form id="kbForm" class="card">
          <h2>Add Knowledge Entry</h2>
          <div class="grid g-2">
            <div><label class="lbl">Category</label><select name="category_slug" class="field">\${d.categories.map(c=>'<option value="'+esc(c.slug)+'">'+esc(c.label)+'</option>').join("")}</select></div>
            <div><label class="lbl">Language</label><select name="locale" class="field"><option value="both">Both (EN &amp; FR)</option><option value="en">English</option><option value="fr">French</option></select></div>
          </div>
          <div class="mt"><label class="lbl">Title</label><input name="title" class="field" required /></div>
          <div class="mt"><label class="lbl">Content</label><textarea name="content" rows="3" class="field" required></textarea></div>
          <div class="grid g-2 mt">
            <div><label class="lbl">Tags (comma-separated)</label><input name="tags" class="field" placeholder="delivery, douala" /></div>
            <div><label class="lbl">Structured JSON (optional)</label><input name="structured_data" class="field mono" placeholder='{"fee_xaf":6500}' /></div>
          </div>
          <button type="submit" class="btn primary sm mt">Save entry</button>
        </form>
        <div class="grid">
          <form id="docForm" class="card">
            <h2>Upload Knowledge Document</h2>
            <p class="kpi-sub">Accepted: .txt, .md, .csv, .json (max 5 MB). Automatically chunked &amp; indexed.</p>
            <div class="row mt">
              <input type="file" name="file" accept=".txt,.md,.csv,.json" required class="field" style="flex:1;" />
              <button type="submit" class="btn primary sm">Upload &amp; index</button>
            </div>
            \${d.documents.length ? '<div class="kpi-sub mt">Indexed: '+d.documents.map(doc=>esc(doc.original_name)+' ('+doc.chunk_count+' chunks)').join(", ")+'</div>':''}
          </form>
          <form id="simForm" class="card">
            <h2>Test Retrieval Simulator</h2>
            <div class="row">
              <input name="query" class="field" placeholder="e.g. What are delivery fees in Cameroon?" required style="flex:1;" />
              <button type="submit" class="btn sm">Test</button>
            </div>
            <div id="simOut" class="mt kpi-sub"></div>
          </form>
        </div>
      </div>
      <div class="tbl-wrap mt">
        <table>
          <thead><tr><th>Category</th><th>Title &amp; Snippet</th><th>Locale</th><th>Source</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            \${d.items.map(it => \`<tr>
              <td><span class="pill">\${esc(it.category_slug)}</span></td>
              <td><strong>\${esc(it.title)}</strong><div class="kpi-sub">\${esc(it.content.slice(0,120))}…</div></td>
              <td>\${esc(it.locale)}</td>
              <td>\${esc(it.source_type)}</td>
              <td>\${statusPill(it.is_active?"active":"disabled")}</td>
              <td><button class="btn sm danger" data-dk="\${it.id}">Delete</button></td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
    document.getElementById("kbForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/admin/api/knowledge", {
          method: "POST",
          body: JSON.stringify({
            category_slug: fd.get("category_slug"),
            locale: fd.get("locale"),
            title: fd.get("title"),
            content: fd.get("content"),
            tags: fd.get("tags"),
            structured_data: fd.get("structured_data") || "{}",
          }),
        });
        notify("Knowledge entry saved.");
        loadSection("knowledge");
      } catch (err) { notify(err.message, false); }
    };
    document.getElementById("docForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const r = await api("/admin/api/knowledge/documents", { method: "POST", body: fd });
        notify("Document indexed (" + r.document.chunk_count + " chunks).");
        loadSection("knowledge");
      } catch (err) { notify(err.message, false); }
    };
    document.getElementById("simForm").onsubmit = async (e) => {
      e.preventDefault();
      const q = new FormData(e.target).get("query");
      const r = await api("/admin/api/knowledge/test-retrieval", { method: "POST", body: JSON.stringify({ query: q }) });
      document.getElementById("simOut").innerHTML = r.entries.length === 0
        ? "No matching knowledge found (fallback would apply)."
        : r.entries.map(x => "<div>• <strong>"+esc(x.title)+"</strong> ("+esc(x.category_slug)+", score "+x.score+")</div>").join("");
    };
    root.querySelectorAll("[data-dk]").forEach(b => b.onclick = async () => {
      if (!confirm("Delete this knowledge entry?")) return;
      await api("/admin/api/knowledge/" + b.dataset.dk, { method: "DELETE" });
      notify("Entry deleted.");
      loadSection("knowledge");
    });
  }

  /* 10. SYSTEM INSTRUCTIONS */
  async function renderInstructions(root) {
    const d = await api("/admin/api/instructions");
    const active = d.profiles.find(p => p.is_active) || d.profiles[0] || {};
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">10 · Response Intelligence</p><h1>System Instructions</h1>
        <p class="sub">Versioned instruction profiles decoupled from provider code. Saving creates and activates a new version.</p></div>
      </div>
      <form id="instForm" class="card grid g-2">
        <div><label class="lbl">Profile Name</label><input name="name" class="field" value="\${esc(active.name||"OSSZ Concierge")}" /></div>
        <div class="grid g-2">
          <div><label class="lbl">Response Length</label><select name="response_length" class="field"><option value="concise" \${active.response_length==="concise"?"selected":""}>Concise</option><option value="balanced" \${active.response_length==="balanced"?"selected":""}>Balanced</option><option value="detailed" \${active.response_length==="detailed"?"selected":""}>Detailed</option></select></div>
          <div><label class="lbl">Max Tokens</label><input name="max_response_tokens" type="number" class="field" value="\${active.max_response_tokens||650}" /></div>
        </div>
        <div><label class="lbl">Personality</label><textarea name="personality" rows="2" class="field">\${esc(active.personality||"")}</textarea></div>
        <div><label class="lbl">Tone</label><textarea name="tone" rows="2" class="field">\${esc(active.tone||"")}</textarea></div>
        <div><label class="lbl">Language Behaviour</label><textarea name="language_behaviour" rows="2" class="field">\${esc(active.language_behaviour||"")}</textarea></div>
        <div><label class="lbl">Response Formatting</label><textarea name="response_formatting" rows="2" class="field">\${esc(active.response_formatting||"")}</textarea></div>
        <div style="grid-column:1/-1;"><label class="lbl">Business Instructions</label><textarea name="business_instructions" rows="3" class="field">\${esc(active.business_instructions||"")}</textarea></div>
        <div><label class="lbl">Knowledge Retrieval Behaviour</label><textarea name="knowledge_retrieval_behaviour" rows="2" class="field">\${esc(active.knowledge_retrieval_behaviour||"")}</textarea></div>
        <div><label class="lbl">Escalation Rules</label><textarea name="escalation_rules" rows="2" class="field">\${esc(active.escalation_rules||"")}</textarea></div>
        <div style="grid-column:1/-1;"><label class="lbl">Restricted Topics</label><textarea name="restricted_topics" rows="2" class="field">\${esc(active.restricted_topics||"")}</textarea></div>
        <div><button type="submit" class="btn primary">Save as new active version</button></div>
      </form>
      <div class="tbl-wrap mt">
        <table>
          <thead><tr><th>Version</th><th>Name</th><th>Length</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
          <tbody>
            \${d.profiles.map(p => \`<tr>
              <td>v\${p.version}</td><td>\${esc(p.name)}</td><td>\${esc(p.response_length)}</td>
              <td>\${statusPill(p.is_active?"active":"disabled")}</td><td>\${fmtDate(p.created_at)}</td>
              <td>\${p.is_active?"—":'<button class="btn sm" data-act="'+p.id+'">Activate</button>'}</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
    document.getElementById("instForm").onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      body.max_response_tokens = Number(body.max_response_tokens);
      body.is_active = true;
      await api("/admin/api/instructions", { method: "POST", body: JSON.stringify(body) });
      notify("New instruction version activated.");
      loadSection("instructions");
    };
    root.querySelectorAll("[data-act]").forEach(b => b.onclick = async () => {
      await api("/admin/api/instructions/" + b.dataset.act + "/activate", { method: "POST" });
      notify("Instruction profile rolled back & activated.");
      loadSection("instructions");
    });
  }

  /* 11. USAGE STATISTICS */
  async function renderUsage(root) {
    const d = await api("/admin/api/dashboard?days=" + state.days);
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">11 · Consumption &amp; Latency</p><h1>Usage Statistics</h1>
        <p class="sub">Token consumption, provider/model request mix, and daily volume (last \${state.days} days).</p></div>
        <a class="btn primary" href="/admin/api/usage/export?days=\${state.days}">Export CSV</a>
      </div>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Provider</th><th>Model</th><th>Total Req</th><th>Success</th><th>Failed</th><th>Input Tokens</th><th>Output Tokens</th><th>Avg Latency</th></tr></thead>
          <tbody>
            \${d.model_usage.length===0 ? '<tr><td colspan="8" class="sub">No usage recorded yet.</td></tr>' :
            d.model_usage.map(m => \`<tr>
              <td>\${esc(m.provider_code)}</td><td class="mono">\${esc(m.model_identifier)}</td>
              <td>\${fmtNum(m.requests)}</td><td>\${fmtNum(m.successes)}</td><td>\${fmtNum(m.failures)}</td>
              <td>\${fmtNum(m.input_tokens)}</td><td>\${fmtNum(m.output_tokens)}</td><td>\${m.avg_latency_ms}ms</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>
      <h2 class="mt">14-Day Daily Activity</h2>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Date</th><th>Successful</th><th>Failed</th><th>Total Tokens</th></tr></thead>
          <tbody>
            \${d.daily_usage.length===0 ? '<tr><td colspan="4" class="sub">No daily entries yet.</td></tr>' :
            d.daily_usage.map(x => \`<tr><td class="mono">\${esc(x.day)}</td><td>\${x.successes}</td><td>\${x.failures}</td><td>\${fmtNum(x.tokens)}</td></tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
  }

  /* 12. ERROR LOGS */
  async function renderErrors(root) {
    const d = await api("/admin/api/errors");
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">12 · Diagnostics</p><h1>Error Logs</h1>
        <p class="sub">Redacted, classified provider and execution failures traceable by request ID.</p></div>
      </div>
      <div class="tbl-wrap">
        <table>
          <thead><tr><th>Time</th><th>Request ID</th><th>Provider / Model</th><th>Key</th><th>Class</th><th>HTTP</th><th>Message</th></tr></thead>
          <tbody>
            \${d.logs.length===0 ? '<tr><td colspan="7" class="sub">No errors logged.</td></tr>' :
            d.logs.map(l => \`<tr>
              <td>\${fmtDate(l.created_at)}</td>
              <td class="mono">\${esc(l.request_id)}</td>
              <td class="mono">\${esc(l.provider_code)} / \${esc(l.model_identifier)}</td>
              <td>\${esc(l.api_key_alias||"—")}</td>
              <td>\${statusPill(l.error_class||"unknown")}</td>
              <td>\${l.http_status??"—"}</td>
              <td>\${esc(l.error_message)}</td>
            </tr>\`).join("")}
          </tbody>
        </table>
      </div>\`;
  }

  /* 13. API CONFIGURATION */
  async function renderApiConfig(root) {
    const d = await api("/admin/api/clients");
    const sm = Object.fromEntries(d.settings.map(s => [s.key, s.value]));
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">13 · External Integration</p><h1>API Configuration</h1>
        <p class="sub">Manage connected applications, scoped API keys, retry budgets, rate limits, and CORS allowlist.</p></div>
      </div>
      <div class="grid g-2">
        <div class="card">
          <h2>Connected Applications &amp; Issue Key</h2>
          <form id="issueKeyForm" class="row">
            <select name="app_id" class="field" style="flex:1;">\${d.apps.map(a=>'<option value="'+a.id+'">'+esc(a.name)+' ('+esc(a.slug)+')</option>').join("")}</select>
            <input name="label" class="field" placeholder="Key label" required style="flex:1;" />
            <button type="submit" class="btn primary sm">Generate key</button>
          </form>
          <div id="newKeyBox" class="hidden mt card" style="background:var(--warn-bg);border-color:var(--warn-bd);"></div>
          <div class="mt">
            <table><thead><tr><th>App</th><th>Label</th><th>Key</th><th>Status</th><th></th></tr></thead><tbody>
              \${d.keys.map(k => \`<tr>
                <td>\${esc(k.app_slug)}</td><td>\${esc(k.label)}</td><td class="mono">\${esc(k.masked_key)}</td>
                <td>\${statusPill(k.is_active?"active":"disabled")}</td>
                <td>\${k.is_active?'<button class="btn sm danger" data-rk="'+k.id+'">Revoke</button>':''}</td>
              </tr>\`).join("")}
            </tbody></table>
          </div>
        </div>
        <form id="cfgForm" class="card">
          <h2>Orchestration, Rate Limits &amp; CORS</h2>
          <div class="grid g-2">
            <div><label class="lbl">Max Attempts / Req</label><input name="max_attempts_per_request" type="number" class="field" value="\${esc(sm.max_attempts_per_request||4)}" /></div>
            <div><label class="lbl">Timeout / Attempt (ms)</label><input name="request_timeout_ms" type="number" class="field" value="\${esc(sm.request_timeout_ms||20000)}" /></div>
            <div><label class="lbl">History Limit</label><input name="default_history_limit" type="number" class="field" value="\${esc(sm.default_history_limit||12)}" /></div>
            <div><label class="lbl">Summarize After</label><input name="summarize_after_messages" type="number" class="field" value="\${esc(sm.summarize_after_messages||16)}" /></div>
            <div><label class="lbl">IP Rate Limit / min</label><input name="rate_limit_ip_per_min" type="number" class="field" value="\${esc(sm.rate_limit_ip_per_min||60)}" /></div>
            <div><label class="lbl">Session Rate Limit / min</label><input name="rate_limit_session_per_min" type="number" class="field" value="\${esc(sm.rate_limit_session_per_min||25)}" /></div>
          </div>
          <div class="mt"><label class="lbl">CORS Allowed Origins (JSON array)</label><input name="cors_allowed_origins" class="field mono" value="\${esc(sm.cors_allowed_origins||"[]")}" /></div>
          <button type="submit" class="btn primary sm mt">Save settings</button>
        </form>
      </div>
      <div class="card mt">
        <h2>Versioned REST API v1 Endpoints</h2>
        <pre class="codebox">POST   /api/v1/chat                     (supports stream: true SSE)
POST   /api/v1/conversations            (anonymous or authenticated)
GET    /api/v1/conversations            (returning visitor history)
GET    /api/v1/conversations/{id}       (paginated messages &amp; summary)
POST   /api/v1/conversations/{id}/restart
DELETE /api/v1/conversations/{id}/messages
DELETE /api/v1/conversations/{id}
POST   /api/v1/feedback
POST   /api/v1/escalate
GET    /api/v1/knowledge
GET    /api/v1/health</pre>
      </div>\`;
    document.getElementById("issueKeyForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const r = await api("/admin/api/clients/" + fd.get("app_id") + "/keys", {
          method: "POST",
          body: JSON.stringify({ label: fd.get("label") }),
        });
        const box = document.getElementById("newKeyBox");
        box.classList.remove("hidden");
        box.innerHTML = "<strong>Copy now — shown once:</strong><br><code style='word-break:break-all;'>" + esc(r.plaintext_key_once) + "</code>";
        notify("Client API key generated.");
      } catch (err) { notify(err.message, false); }
    };
    root.querySelectorAll("[data-rk]").forEach(b => b.onclick = async () => {
      await api("/admin/api/clients/keys/" + b.dataset.rk, { method: "DELETE" });
      notify("Client API key revoked.");
      loadSection("api");
    });
    document.getElementById("cfgForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const origins = JSON.parse(String(fd.get("cors_allowed_origins") || "[]"));
        await api("/admin/api/settings", {
          method: "PATCH",
          body: JSON.stringify({
            max_attempts_per_request: Number(fd.get("max_attempts_per_request")),
            request_timeout_ms: Number(fd.get("request_timeout_ms")),
            default_history_limit: Number(fd.get("default_history_limit")),
            summarize_after_messages: Number(fd.get("summarize_after_messages")),
            rate_limit_ip_per_min: Number(fd.get("rate_limit_ip_per_min")),
            rate_limit_session_per_min: Number(fd.get("rate_limit_session_per_min")),
            cors_allowed_origins: origins,
          }),
        });
        notify("API settings saved.");
      } catch (err) { notify(err.message, false); }
    };
  }

  /* 14. SECURITY SETTINGS */
  async function renderSecurity(root) {
    const d = await api("/admin/api/security");
    const p = d.posture;
    root.innerHTML = \`
      <div class="page-head">
        <div><p class="eyebrow">14 · Access &amp; Governance</p><h1>Security Settings</h1>
        <p class="sub">Encryption posture, retention purge controls, RBAC admin accounts, and security audit trail.</p></div>
        <div class="row">
          <button class="btn sm" id="secMaintBtn">Run maintenance</button>
          <button class="btn sm danger" id="secPurgeBtn">Run retention purge</button>
        </div>
      </div>
      <div class="grid g-4">
        <div class="card"><p class="eyebrow">Cipher</p><div style="font-weight:600;margin-top:6px;">\${esc(p.encryption_cipher)}</div></div>
        <div class="card"><p class="eyebrow">Env Encryption Key</p><div style="margin-top:6px;">\${statusPill(p.encryption_key_from_env?"active":"pending")}</div></div>
        <div class="card"><p class="eyebrow">Log Redaction &amp; CSRF</p><div style="margin-top:6px;">\${statusPill("active")}</div></div>
        <div class="card"><p class="eyebrow">Database Isolation</p><div style="margin-top:6px;">\${statusPill("active")}</div></div>
      </div>
      <h2 class="mt">Admin Accounts</h2>
      <div class="tbl-wrap">
        <table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last Login</th></tr></thead><tbody>
          \${d.admins.map(a => \`<tr><td>\${esc(a.full_name)}</td><td>\${esc(a.email)}</td><td><span class="pill info">\${esc(a.role)}</span></td><td>\${statusPill(a.is_active?"active":"disabled")}</td><td>\${fmtDate(a.last_login_at)}</td></tr>\`).join("")}
        </tbody></table>
      </div>
      <h2 class="mt">Audit Log</h2>
      <div class="tbl-wrap">
        <table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Resource</th><th>IP</th></tr></thead><tbody>
          \${d.audit_logs.map(a => \`<tr><td>\${fmtDate(a.created_at)}</td><td>\${esc(a.actor_label||a.actor_type)}</td><td class="mono">\${esc(a.action)}</td><td>\${esc(a.resource_type)} \${esc(a.resource_id)}</td><td class="mono">\${esc(a.ip_address)}</td></tr>\`).join("")}
        </tbody></table>
      </div>\`;
    document.getElementById("secMaintBtn").onclick = async () => {
      await api("/admin/api/security/maintenance", { method: "POST" });
      notify("Maintenance cycle completed.");
      loadSection("security");
    };
    document.getElementById("secPurgeBtn").onclick = async () => {
      if (!confirm("Purge expired conversations and old logs now?")) return;
      const r = await api("/admin/api/security/purge", { method: "POST" });
      notify("Purged " + r.summary.conversationsPurged + " conversations, " + r.summary.logsPurged + " logs.");
      loadSection("security");
    };
  }

  /* Wiring */
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.onclick = () => loadSection(b.dataset.sec);
  });
  document.getElementById("menuToggle").onclick = () => {
    document.getElementById("sidebar").classList.toggle("open");
  };
  const doLogout = async () => {
    await fetch("/admin/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {});
    state.admin = null; state.csrf = ""; showLogin();
  };
  document.getElementById("logoutBtn").onclick = doLogout;
  document.getElementById("topLogout").onclick = doLogout;

  document.getElementById("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("loginErr");
    errEl.classList.add("hidden");
    try {
      const r = await api("/admin/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: document.getElementById("lEmail").value,
          password: document.getElementById("lPass").value,
        }),
      });
      state.admin = r.admin;
      state.csrf = r.csrf_token;
      showApp();
      loadSection("dashboard");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  };

  api("/admin/api/auth/me")
    .then((r) => { state.admin = r.admin; state.csrf = r.csrf_token; showApp(); loadSection("dashboard"); })
    .catch(() => showLogin());
})();
</script>
</body>
</html>`;
}
