"use client";

import { useEffect, useState } from "react";

/**
 * Detects a browser that is refusing cookies in this context — the embedded
 * preview frame is a third-party context, so the session cookie can be dropped
 * even though the sign-in itself succeeded.
 *
 * We probe by writing a throwaway cookie with the same attributes the session
 * cookie would receive and reading it straight back. No server round-trip, no
 * state, and the probe is removed again immediately.
 */
export function CookieNotice() {
  const [blocked, setBlocked] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const name = "ossz_cookie_probe";
    const secure = window.location.protocol === "https:";
    const attrs = `path=/; max-age=30; SameSite=${secure ? "None; Secure" : "Lax"}`;

    try {
      document.cookie = `${name}=1; ${attrs}`;
      const readable = document.cookie.split("; ").includes(`${name}=1`);
      document.cookie = `${name}=; path=/; max-age=0${secure ? "; Secure" : ""}`;
      setBlocked(!readable);
    } catch {
      setBlocked(true);
    }
    setReady(true);
  }, []);

  if (!ready || !blocked) return null;

  return (
    <div
      role="status"
      className="mt-6 border border-accent/40 bg-accent-soft/50 p-4 text-xs leading-relaxed text-ink-soft"
    >
      <p className="font-medium text-ink">Cookies are blocked in this frame</p>
      <p className="mt-1.5">
        Your credentials are checked and accepted — but this browser is refusing the session
        cookie inside the embedded preview, so the sign-in cannot be remembered here. The site
        itself is running normally.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href="/admin" target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
          Open the back office in a new tab
        </a>
        <a href="/shop" className="btn btn-secondary btn-sm">
          Continue browsing
        </a>
      </div>
      <p className="mt-2.5 text-muted">
        A top-level tab is a first-party context, so cookies work there in every browser.
      </p>
    </div>
  );
}
