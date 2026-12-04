"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  SKIP_SESSION_HEADER,
  appendSessionParam,
  clearFallbackSession,
  getFallbackSession,
  installSessionFetchBridge,
  setFallbackSession,
} from "@/lib/session-bridge";

type AuthResponse = {
  ok?: boolean;
  message?: string;
  redirectTo?: string;
  sessionToken?: string;
  user?: {
    id: number;
    email: string;
    fullName: string;
    role: string;
  };
};

type SessionCheck = {
  authenticated?: boolean;
  via?: "cookie" | "header" | "query" | null;
  user?: {
    id: number;
    email: string;
    fullName: string;
    role: string;
  } | null;
};

async function confirmCookieSession(): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/session", {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers: { [SKIP_SESSION_HEADER]: "1" },
    });
    if (!res.ok) return false;
    const data = (await res.json()) as SessionCheck;
    return Boolean(data.authenticated && data.via === "cookie");
  } catch {
    return false;
  }
}

function safeTarget(rawNext: string, role?: string): string {
  const cleaned = rawNext.trim();
  const internal =
    cleaned.startsWith("/") && !cleaned.startsWith("//") && !cleaned.startsWith("/\\");
  const isStaff = role && role !== "customer";
  if (internal) {
    if (cleaned.startsWith("/admin") && !isStaff) return "/account";
    return cleaned;
  }
  return isStaff ? "/admin" : "/account";
}

export function LoginForm({ next }: { next: string }) {
  const [pending, setPending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState("");
  const [showNewTab, setShowNewTab] = useState(false);

  // If the user reloaded a protected route (e.g. /admin) inside a cookie-blocked
  // preview frame, the server redirected here because document GETs carry no
  // cookie or custom header. Resume directly via the signed session token.
  useEffect(() => {
    installSessionFetchBridge();
    const existing = getFallbackSession();
    if (!existing) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setResuming(true);
    });
    void fetch(appendSessionParam("/api/auth/session", existing), {
      method: "GET",
      credentials: "include",
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: SessionCheck | null) => {
        if (cancelled) return;
        if (d?.authenticated && d.user) {
          const target = safeTarget(next, d.user.role);
          window.location.replace(
            d.via === "cookie" ? target : appendSessionParam(target, existing),
          );
        } else {
          clearFallbackSession();
          setResuming(false);
        }
      })
      .catch(() => {
        if (!cancelled) setResuming(false);
      });

    return () => {
      cancelled = true;
    };
  }, [next]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setShowNewTab(false);
    clearFallbackSession();

    const form = new FormData(event.currentTarget);
    const payload = {
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      next: String(form.get("next") ?? next ?? ""),
    };

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SKIP_SESSION_HEADER]: "1",
        },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as AuthResponse;

      if (!res.ok || !data.ok) {
        setError(data.message || "Those details did not match our records.");
        setPending(false);
        return;
      }

      const target = data.redirectTo || "/admin";

      // 1. Standard browser / top-level tab: use the HttpOnly cookie directly.
      const cookieOk = await confirmCookieSession();
      if (cookieOk) {
        window.location.assign(target);
        return;
      }

      // 2. Embedded preview frame where browser/proxy strips third-party cookies:
      //    pass the HMAC-signed token via `_os` for the initial SSR load (which
      //    src/proxy.ts rewrites away server-side and the <head> script strips
      //    from the address bar immediately while keeping it in the fetch bridge).
      if (data.sessionToken) {
        setFallbackSession(data.sessionToken);
        window.location.assign(appendSessionParam(target, data.sessionToken));
        return;
      }

      setShowNewTab(true);
      setError("Cookies are disabled in this browser window. Please allow cookies or open a new tab.");
      setPending(false);
    } catch {
      setError("Could not reach the server. Please try again.");
      setPending(false);
    }
  }

  const standaloneHref = next ? `/login?next=${encodeURIComponent(next)}` : "/login";

  return (
    <form onSubmit={handleSubmit} className="card space-y-4 p-6">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="label" htmlFor="email">Email or username</label>
        <input id="email" name="email" type="text" required className="field" autoComplete="username" />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" required className="field" autoComplete="current-password" />
      </div>
      <button type="submit" className="btn btn-primary w-full" disabled={pending || resuming}>
        {resuming ? "Opening back office…" : pending ? "Signing in…" : "Sign in"}
      </button>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {showNewTab ? (
        <div className="rounded-sm border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <a
            href={standaloneHref}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline underline-offset-4"
          >
            Open sign-in in a new tab →
          </a>
        </div>
      ) : null}
      <p className="text-center text-xs text-muted">
        <Link href="/forgot-password" className="text-accent link-underline">Forgotten your password?</Link>
      </p>
      <p className="text-center text-xs text-muted">
        New here? <Link href="/register" className="text-accent link-underline">Create an account</Link>
      </p>
    </form>
  );
}

export function RegisterForm({ next }: { next: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showNewTab, setShowNewTab] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setShowNewTab(false);
    clearFallbackSession();

    const form = new FormData(event.currentTarget);
    const payload = {
      fullName: String(form.get("fullName") ?? "").trim(),
      phone: String(form.get("phone") ?? "").trim(),
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      next: String(form.get("next") ?? next ?? "/account"),
    };

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SKIP_SESSION_HEADER]: "1",
        },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as AuthResponse;
      if (!res.ok || !data.ok) {
        setError(data.message || "Could not create your account.");
        setPending(false);
        return;
      }

      const target = data.redirectTo || "/account";
      const cookieOk = await confirmCookieSession();
      if (cookieOk) {
        window.location.assign(target);
        return;
      }

      if (data.sessionToken) {
        setFallbackSession(data.sessionToken);
        window.location.assign(appendSessionParam(target, data.sessionToken));
        return;
      }

      setShowNewTab(true);
      setError("Account created. Please allow cookies or open sign-in in a new tab.");
      setPending(false);
    } catch {
      setError("Could not reach the server. Please try again.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card space-y-4 p-6">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="label" htmlFor="fullName">Full name</label>
        <input id="fullName" name="fullName" required className="field" />
      </div>
      <div>
        <label className="label" htmlFor="phone">Phone</label>
        <input id="phone" name="phone" className="field" placeholder="+237 6.. .. .. .." />
      </div>
      <div>
        <label className="label" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" required className="field" autoComplete="email" />
      </div>
      <div>
        <label className="label" htmlFor="password">Password (6 characters or more)</label>
        <input id="password" name="password" type="password" minLength={6} required className="field" autoComplete="new-password" />
      </div>
      <button type="submit" className="btn btn-primary w-full" disabled={pending}>
        {pending ? "Creating…" : "Create my account"}
      </button>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {showNewTab ? (
        <div className="rounded-sm border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <a
            href="/login"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline underline-offset-4"
          >
            Open sign-in in a new tab →
          </a>
        </div>
      ) : null}
      <p className="text-center text-xs text-muted">
        Already with us? <Link href="/login" className="text-accent link-underline">Sign in</Link>
      </p>
    </form>
  );
}

export function SignOutButton({ className = "text-muted link-underline" }: { className?: string }) {
  const [pending, setPending] = useState(false);

  async function handleSignOut() {
    setPending(true);
    clearFallbackSession();
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
    } finally {
      window.location.assign("/");
    }
  }

  return (
    <button type="button" onClick={handleSignOut} disabled={pending} className={className}>
      {pending ? "Signing out…" : "Sign out"}
    </button>
  );
}
