const STORAGE_KEY = "ossz_session_fb";
const WINDOW_NAME_PREFIX = "__ossz_s:";
export const SESSION_HEADER_NAME = "x-ossz-session";
export const SESSION_QUERY_PARAM = "_os";
export const SKIP_SESSION_HEADER = "x-ossz-skip-session";

/**
 * The `?_os=` URL transport leaks signed session tokens into browser history,
 * server access logs and Referer headers. It is OPT-IN for the embedded-preview
 * use case only (`NEXT_PUBLIC_ALLOW_QUERY_SESSION_TOKEN=1`). Everywhere else the
 * header bridge (`x-ossz-session`) or plain HttpOnly cookies are used.
 */
export const QUERY_TRANSPORT_ENABLED =
  process.env.NEXT_PUBLIC_ALLOW_QUERY_SESSION_TOKEN === "1";

const TOKEN_RE = /^\d+\.[a-f0-9]{16}\.[a-f0-9]{32}$/i;
const PROTECTED_PATH_RE = /^\/(admin|account)(\/|$)/;
const STATIC_PATH_RE =
  /^\/(_next\/static\/|_next\/image|api\/hero-image|catalogue\/|hero\/|icons\/|uploads\/|favicon\.ico$|sw\.js$|manifest\.webmanifest$|logo-ossz\.png$|ossz-logo\.jpeg$|robots\.txt$|sitemap\.xml$)/;

type BridgeWindow = Window & {
  __osszSessionToken?: string | null;
  __osszFetchPatched?: boolean;
  __osszClickPatched?: boolean;
};

function win(): BridgeWindow | null {
  return typeof window !== "undefined" ? (window as BridgeWindow) : null;
}

function isValidTokenShape(value: string | null | undefined): value is string {
  return Boolean(value && TOKEN_RE.test(value.trim()));
}

export function getFallbackSession(): string | null {
  const w = win();
  if (!w) return null;
  if (isValidTokenShape(w.__osszSessionToken)) return w.__osszSessionToken;
  try {
    const stored = w.sessionStorage.getItem(STORAGE_KEY);
    if (isValidTokenShape(stored)) {
      w.__osszSessionToken = stored.trim();
      return w.__osszSessionToken;
    }
  } catch {
    // sessionStorage can throw SecurityError in strict sandboxed iframes.
  }
  try {
    if (typeof w.name === "string" && w.name.startsWith(WINDOW_NAME_PREFIX)) {
      const fromName = w.name.slice(WINDOW_NAME_PREFIX.length).trim();
      if (isValidTokenShape(fromName)) {
        w.__osszSessionToken = fromName;
        return fromName;
      }
    }
  } catch {
    // ignore cross-realm restrictions
  }
  return null;
}

export function setFallbackSession(token: string) {
  const w = win();
  if (!w || !isValidTokenShape(token)) return;
  const clean = token.trim();
  w.__osszSessionToken = clean;
  try {
    w.sessionStorage.setItem(STORAGE_KEY, clean);
  } catch {
    // ignore storage restriction
  }
  try {
    if (!w.name || w.name.startsWith(WINDOW_NAME_PREFIX)) {
      w.name = `${WINDOW_NAME_PREFIX}${clean}`;
    }
  } catch {
    // ignore window.name restriction
  }
  installSessionFetchBridge();
  installSessionClickBridge();
}

export function clearFallbackSession() {
  const w = win();
  if (!w) return;
  w.__osszSessionToken = null;
  try {
    w.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
  try {
    if (typeof w.name === "string" && w.name.startsWith(WINDOW_NAME_PREFIX)) {
      w.name = "";
    }
  } catch {
    // ignore window.name restriction
  }
}

export function appendSessionParam(pathOrUrl: string, token: string): string {
  if (!QUERY_TRANSPORT_ENABLED) {
    // Never place signed tokens in URLs unless explicitly enabled.
    try {
      const w = win();
      const base = w ? w.location.origin : "http://localhost:3000";
      const parsed = new URL(pathOrUrl, base);
      parsed.searchParams.delete(SESSION_QUERY_PARAM);
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return pathOrUrl;
    }
  }
  const w = win();
  const base = w ? w.location.origin : "http://localhost:3000";
  const parsed = new URL(pathOrUrl, base);
  parsed.searchParams.set(SESSION_QUERY_PARAM, token);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function stripSessionParamFromUrl(rawUrl: string, origin: string): string {
  try {
    const parsed = new URL(rawUrl, origin);
    if (!parsed.searchParams.has(SESSION_QUERY_PARAM)) return rawUrl;
    parsed.searchParams.delete(SESSION_QUERY_PARAM);
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export function captureTokenFromCurrentUrl(): string | null {
  const w = win();
  if (!w) return null;
  try {
    const current = new URL(w.location.href);
    const param = current.searchParams.get(SESSION_QUERY_PARAM)?.trim();
    if (!param) return null;
    if (!QUERY_TRANSPORT_ENABLED) {
      current.searchParams.delete(SESSION_QUERY_PARAM);
      const clean = `${current.pathname}${current.search}${current.hash}`;
      w.history.replaceState(w.history.state, "", clean);
      return null;
    }
    if (isValidTokenShape(param)) {
      setFallbackSession(param);
    }
    current.searchParams.delete(SESSION_QUERY_PARAM);
    const clean = `${current.pathname}${current.search}${current.hash}`;
    w.history.replaceState(w.history.state, "", clean);
    return isValidTokenShape(param) ? param : null;
  } catch {
    return null;
  }
}

function resolveSameOrigin(raw: string, origin: string): URL | null {
  try {
    const parsed = new URL(raw, origin);
    return parsed.origin === origin ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Patches same-origin `window.fetch` when running in cookie-blocked embedded
 * preview mode so Server Actions (`POST` with `Next-Action`), `/api/*` calls,
 * uploads, and RSC refreshes carry the signed `_os` parameter (without setting
 * `Authorization: Bearer`, which can conflict with reverse-proxy auth headers).
 */
export function installSessionFetchBridge() {
  const w = win();
  if (!w || w.__osszFetchPatched || typeof w.fetch !== "function") return;
  w.__osszFetchPatched = true;

  const nativeFetch = w.fetch.bind(w);

  w.fetch = function osszPatchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const parsed = resolveSameOrigin(rawUrl, w.location.origin);
    if (!parsed || STATIC_PATH_RE.test(parsed.pathname)) {
      return nativeFetch(input, init);
    }

    const baseHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        baseHeaders.set(key, value);
      });
    }

    if (baseHeaders.get(SKIP_SESSION_HEADER) === "1") {
      baseHeaders.delete(SKIP_SESSION_HEADER);
      if (input instanceof Request) {
        return nativeFetch(new Request(input, { ...init, headers: baseHeaders }));
      }
      return nativeFetch(input, { ...init, headers: baseHeaders });
    }

    const token = getFallbackSession();
    if (!token) {
      return nativeFetch(input, init);
    }

    if (!baseHeaders.has(SESSION_HEADER_NAME)) {
      baseHeaders.set(SESSION_HEADER_NAME, token);
    }

    let appendedQuery = false;
    if (QUERY_TRANSPORT_ENABLED && !parsed.searchParams.has(SESSION_QUERY_PARAM)) {
      parsed.searchParams.set(SESSION_QUERY_PARAM, token);
      appendedQuery = true;
    }

    const nextUrl = parsed.href;
    const promise =
      input instanceof Request
        ? nativeFetch(new Request(nextUrl, { ...init, headers: baseHeaders }))
        : nativeFetch(nextUrl, { ...init, headers: baseHeaders });

    if (!appendedQuery) return promise;

    return promise.then((res) => {
      try {
        if (res.url && res.url.includes(`${SESSION_QUERY_PARAM}=`)) {
          const cleanUrl = stripSessionParamFromUrl(res.url, w.location.origin);
          Object.defineProperty(res, "url", { value: cleanUrl, configurable: true });
        }
      } catch {
        // ignore non-configurable response objects
      }
      return res;
    });
  };
}

/**
 * Capture-phase link interceptor that activates ONLY when a fallback session
 * token exists (i.e. inside a cookie-blocked embedded iframe; zero-op in normal
 * browsers with working HttpOnly cookies). Ensures every `/admin/*` and
 * `/account/*` navigation succeeds deterministically via SSR with `?_os=`,
 * immune to proxy header stripping or stale RSC segment caches.
 */
export function installSessionClickBridge() {
  const w = win();
  if (!w || w.__osszClickPatched || typeof document === "undefined") return;
  w.__osszClickPatched = true;

  document.addEventListener(
    "click",
    (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const token = getFallbackSession();
      if (!token) return;

      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;
      const targetAttr = anchor.getAttribute("target");
      if (targetAttr && targetAttr !== "_self") return;

      const rawHref = anchor.getAttribute("href") ?? "";
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) {
        return;
      }

      const parsed = resolveSameOrigin(rawHref, w.location.origin);
      if (!parsed) return;

      if (parsed.pathname.startsWith("/api/admin/export")) {
        event.preventDefault();
        event.stopPropagation();
        void w
          .fetch(parsed.pathname + parsed.search, { credentials: "include", cache: "no-store" })
          .then(async (res) => {
            if (!res.ok) return;
            const blob = await res.blob();
            const disp = res.headers.get("content-disposition") ?? "";
            const match = disp.match(/filename="?([^"]+)"?/i);
            const filename = match?.[1] || "ossz-export.csv";
            const objUrl = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = objUrl;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
          })
          .catch(() => {});
        return;
      }

      if (PROTECTED_PATH_RE.test(parsed.pathname)) {
        // Same-page hash jump does not require navigation.
        if (
          parsed.pathname === w.location.pathname &&
          parsed.search === w.location.search &&
          parsed.hash
        ) {
          return;
        }
        if (!QUERY_TRANSPORT_ENABLED) return; // plain navigation; same-site cookies apply
        event.preventDefault();
        event.stopPropagation();
        parsed.searchParams.set(SESSION_QUERY_PARAM, token);
        w.location.assign(`${parsed.pathname}${parsed.search}${parsed.hash}`);
      }
    },
    true,
  );
}

/**
 * Tiny synchronous inline bootstrap executed in <head> BEFORE React hydrates:
 *   1. Captures `?_os=<token>` into memory + sessionStorage + window.name and
 *      immediately strips `_os` from the browser URL bar via replaceState.
 *   2. Patches same-origin `window.fetch` with `x-ossz-session` + `?_os=`
 *      (never `Authorization: Bearer`) so Server Actions & API calls stay
 *      authenticated even when cookies and custom headers are stripped.
 *   3. Attaches the capture-phase click bridge for `/admin/*` and `/account/*`
 *      when running in cookie-blocked preview mode so sidebar navigation works
 *      even before hydration completes.
 */
export const SESSION_BRIDGE_INLINE_SCRIPT = `
var QT = ${QUERY_TRANSPORT_ENABLED};

(function(){
  if (typeof window === "undefined") return;
  var KEY = "ossz_session_fb";
  var NP = "__ossz_s:";
  var HDR = "x-ossz-session";
  var Q = "_os";
  var SKIP = "x-ossz-skip-session";
  var RE = /^\\d+\\.[a-f0-9]{16}\\.[a-f0-9]{32}$/i;
  var PROT = /^\\/(admin|account)(\\/|$)/;
  var STATIC = /^\\/(_next\\/static\\/|_next\\/image|api\\/hero-image|catalogue\\/|hero\\/|icons\\/|uploads\\/|favicon\\.ico$|sw\\.js$|manifest\\.webmanifest$|logo-ossz\\.png$|ossz-logo\\.jpeg$|robots\\.txt$|sitemap\\.xml$)/;
  function saveTok(t) {
    if (!t || !RE.test(t)) return;
    window.__osszSessionToken = t;
    try { window.sessionStorage.setItem(KEY, t); } catch (e) {}
    try { if (!window.name || window.name.indexOf(NP) === 0) window.name = NP + t; } catch (e) {}
  }
  function readTok() {
    if (window.__osszSessionToken && RE.test(window.__osszSessionToken)) return window.__osszSessionToken;
    try {
      var s = window.sessionStorage.getItem(KEY);
      if (s && RE.test(s)) { window.__osszSessionToken = s; return s; }
    } catch (e) {}
    try {
      if (typeof window.name === "string" && window.name.indexOf(NP) === 0) {
        var n = window.name.slice(NP.length);
        if (RE.test(n)) { window.__osszSessionToken = n; return n; }
      }
    } catch (e) {}
    return null;
  }
  try {
    var cur = new URL(window.location.href);
    var qp = cur.searchParams.get(Q);
    if (qp) {
      qp = qp.trim();
      if (QT && RE.test(qp)) saveTok(qp);
      cur.searchParams.delete(Q);
      window.history.replaceState(window.history.state, "", cur.pathname + cur.search + cur.hash);
    }
  } catch (e) {}
  if (!window.__osszFetchPatched && typeof window.fetch === "function") {
    window.__osszFetchPatched = true;
    var orig = window.fetch.bind(window);
    window.fetch = function(input, init) {
      var raw = typeof input === "string" ? input : (input && input.href) ? input.href : (input && input.url) ? input.url : "";
      var parsed = null;
      try {
        var u = new URL(raw, window.location.origin);
        if (u.origin === window.location.origin) parsed = u;
      } catch (e) {}
      if (!parsed || STATIC.test(parsed.pathname)) return orig(input, init);
      var h = new Headers(input instanceof Request ? input.headers : undefined);
      if (init && init.headers) {
        new Headers(init.headers).forEach(function(v, k){ h.set(k, v); });
      }
      if (h.get(SKIP) === "1") {
        h.delete(SKIP);
        return input instanceof Request
          ? orig(new Request(input, Object.assign({}, init || {}, { headers: h })))
          : orig(input, Object.assign({}, init || {}, { headers: h }));
      }
      var tok = readTok();
      if (!tok) return orig(input, init);
      if (!h.has(HDR)) h.set(HDR, tok);
      var added = false;
      if (QT && !parsed.searchParams.has(Q)) {
        parsed.searchParams.set(Q, tok);
        added = true;
      }
      var nextUrl = parsed.href;
      var reqOpts = Object.assign({}, init || {}, { headers: h });
      var p = input instanceof Request
        ? orig(new Request(nextUrl, reqOpts))
        : orig(nextUrl, reqOpts);
      if (!added) return p;
      return p.then(function(res) {
        try {
          if (res.url && res.url.indexOf(Q + "=") !== -1) {
            var ru = new URL(res.url, window.location.origin);
            ru.searchParams.delete(Q);
            Object.defineProperty(res, "url", { value: ru.href, configurable: true });
          }
        } catch (e) {}
        return res;
      });
    };
  }
  if (!window.__osszClickPatched && typeof document !== "undefined") {
    window.__osszClickPatched = true;
    document.addEventListener("click", function(ev) {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      var tok = readTok();
      if (!tok) return;
      var el = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
      if (!el || el.hasAttribute("download")) return;
      var t = el.getAttribute("target");
      if (t && t !== "_self") return;
      var href = el.getAttribute("href") || "";
      if (!href || href.charAt(0) === "#" || href.indexOf("mailto:") === 0 || href.indexOf("tel:") === 0) return;
      var u = null;
      try { u = new URL(href, window.location.origin); } catch (e) {}
      if (!u || u.origin !== window.location.origin) return;
      if (u.pathname.indexOf("/api/admin/export") === 0) {
        ev.preventDefault();
        ev.stopPropagation();
        window.fetch(u.pathname + u.search, { credentials: "include", cache: "no-store" })
          .then(function(res) {
            if (!res.ok) return null;
            var disp = res.headers.get("content-disposition") || "";
            var m = disp.match(/filename="?([^"]+)"?/i);
            var fn = (m && m[1]) || "ossz-export.csv";
            return res.blob().then(function(blob) {
              var obj = URL.createObjectURL(blob);
              var a = document.createElement("a");
              a.href = obj;
              a.download = fn;
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(function() { URL.revokeObjectURL(obj); }, 1000);
            });
          })
          .catch(function(){});
        return;
      }
      if (PROT.test(u.pathname)) {
        if (u.pathname === window.location.pathname && u.search === window.location.search && u.hash) return;
        if (!QT) return;
        ev.preventDefault();
        ev.stopPropagation();
        u.searchParams.set(Q, tok);
        window.location.assign(u.pathname + u.search + u.hash);
      }
    }, true);
  }
})();
`.trim();
