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
      const data = (await res.json().catch(() => ({}))) as AuthResponse & {
        needsVerification?: boolean;
        channel?: string;
        target?: string;
        next?: string;
      };

      if (!res.ok || !data.ok) {
        if (data.needsVerification && data.target && data.channel) {
          const qs = new URLSearchParams({ channel: data.channel, target: data.target, next: data.next ?? "/account" });
          window.location.assign(`/verify-otp?${qs.toString()}`);
          return;
        }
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
      {process.env.NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED === "1" ? (
        <>
          <div className="flex items-center gap-3 text-[10px] uppercase tracking-widest text-muted">
            <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
          </div>
          <a href="/api/auth/google" className="btn btn-secondary w-full inline-flex items-center justify-center gap-2 !py-3">
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.1a7.2 7.2 0 0 1 0-4.2V7.06H2.18A11 11 0 0 0 1 12c0 1.77.43 3.45 1.18 4.94l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A11.94 11.94 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z"/></svg>
            Continue with Google
          </a>
        </>
      ) : null}
      <p className="text-center text-xs text-muted">
        New here? <Link href="/register" className="text-accent link-underline">Create an account</Link>
      </p>
    </form>
  );
}

export function RegisterForm({ next }: { next: string }) {
  const [tab, setTab] = useState<"email" | "whatsapp" | "google">("email");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const googleEnabled = process.env.NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED === "1";

  async function submit(event: FormEvent<HTMLFormElement>, method: "email" | "whatsapp") {
    event.preventDefault();
    setPending(true);
    setError("");
    clearFallbackSession();

    const form = new FormData(event.currentTarget);
    const payload: Record<string, unknown> = {
      method,
      fullName: String(form.get("fullName") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      next: String(form.get("next") ?? next ?? "/account"),
    };
    if (method === "email") {
      payload.email = String(form.get("email") ?? "").trim().toLowerCase();
    } else {
      payload.countryCode = String(form.get("countryCode") ?? "+237").trim();
      payload.phone = String(form.get("phone") ?? "").trim();
    }

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", [SKIP_SESSION_HEADER]: "1" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        needsVerification?: boolean;
        channel?: string;
        target?: string;
      };

      if (res.ok && data.needsVerification && data.target) {
        const qs = new URLSearchParams({
          channel: data.channel ?? method,
          target: data.target,
          next: String(payload.next ?? "/account"),
        });
        window.location.assign(`/verify-otp?${qs.toString()}`);
        return;
      }

      setError(data.message || "Could not create your account.");
      setPending(false);
    } catch {
      setError("Could not reach the server. Please try again.");
      setPending(false);
    }
  }

  const googleBlock = (
    <div className="card space-y-4 p-6">
      <p className="text-sm text-ink-soft">
        Sign in with your Google account. We only receive your name and verified email address — no
        password required.
      </p>
      <a href="/api/auth/google" className="btn btn-secondary w-full inline-flex items-center justify-center gap-3">
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.4 5.8 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.2-.1-2.5-.4-3.9z"/>
          <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.6 15.6 18.9 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.4 5.8 29.5 4 24 4c-7.7 0-14.4 4.4-17.7 10.7z"/>
          <path fill="#4CAF50" d="M24 44c5.5 0 10.3-1.8 14.3-4.9l-6.6-5.4c-2.1 1.6-4.9 2.6-7.7 2.6-5.2 0-9.7-3.3-11.3-8l-6.6 5.1C9.3 39.6 16 44 24 44z"/>
          <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4 5.7l6.6 5.4c-.5.4 6.1-4.5 6.1-14.7 0-1.2-.1-2.5-.4-3.9z"/>
        </svg>
        Continue with Google
      </a>
      <p className="text-center text-xs text-muted">
        Already with us? <Link href="/login" className="text-accent link-underline">Sign in</Link>
      </p>
    </div>
  );

  const emailBlock = (
    <form onSubmit={(e) => void submit(e, "email")} className="card space-y-4 p-6">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="label" htmlFor="fullName-email">Full name</label>
        <input id="fullName-email" name="fullName" required className="field" placeholder="e.g. Ange Raphaël" autoComplete="name" />
      </div>
      <div>
        <label className="label" htmlFor="email">Email address</label>
        <input id="email" name="email" type="email" required className="field" placeholder="you@example.com" autoComplete="email" />
      </div>
      <div>
        <label className="label" htmlFor="password">Password (6 characters or more)</label>
        <input id="password" name="password" type="password" minLength={6} required className="field" autoComplete="new-password" />
      </div>
      <button type="submit" className="btn btn-primary w-full" disabled={pending}>
        {pending ? "Sending code…" : "Create account & get code"}
      </button>
      <p className="text-center text-xs text-muted">We email you a one-time code to activate your account.</p>
    </form>
  );

  const whatsappBlock = (
    <form onSubmit={(e) => void submit(e, "whatsapp")} className="card space-y-4 p-6">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="label" htmlFor="fullName-wa">Full name</label>
        <input id="fullName-wa" name="fullName" required className="field" placeholder="e.g. Ange Raphaël" autoComplete="name" />
      </div>
      <fieldset>
        <legend className="label">WhatsApp number</legend>
        <div className="flex gap-2">
          <select id="countryCode" name="countryCode" className="field w-28 shrink-0" defaultValue="+237">
            <option value="+237">+237 🇨🇲</option>
            <option value="+234">+234 🇳🇬</option>
            <option value="+225">+225 🇨🇮</option>
            <option value="+221">+221 🇸🇳</option>
            <option value="+241">+241 🇬🇦</option>
            <option value="+243">+243 🇨🇩</option>
            <option value="+33">+33 🇫🇷</option>
            <option value="+1">+1 🇺🇸</option>
            <option value="+44">+44 🇬🇧</option>
          </select>
          <input id="phone" name="phone" className="field" inputMode="numeric" placeholder="6 94 06 82 19" required autoComplete="tel-national" />
        </div>
      </fieldset>
      <div>
        <label className="label" htmlFor="password-wa">Password (6 characters or more)</label>
        <input id="password-wa" name="password" type="password" minLength={6} required className="field" autoComplete="new-password" />
      </div>
      <button type="submit" className="btn btn-primary w-full" disabled={pending}>
        {pending ? "Sending code…" : "Create account & get code"}
      </button>
      <p className="text-center text-xs text-muted">We send a one-time code to your WhatsApp.</p>
    </form>
  );

  return (
    <div>
      <div className="mb-5 flex rounded-sm border border-line p-1 text-sm">
        {(["email", "whatsapp", "google"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`flex-1 rounded-sm px-3 py-2 uppercase tracking-wide transition-colors ${
              tab === t ? "bg-ink text-white" : "text-muted hover:text-ink"
            }`}
            disabled={t === "google" && !googleEnabled}
            aria-pressed={tab === t}
          >
            {t === "email" ? "Email" : t === "whatsapp" ? "WhatsApp" : "Google"}
          </button>
        ))}
      </div>

      {tab === "email" ? emailBlock : tab === "whatsapp" ? whatsappBlock : googleBlock}
      {error ? <p className="mt-3 text-xs text-red-600">{error}</p> : null}
      <p className="mt-4 text-center text-xs text-muted">
        Already with us? <Link href="/login" className="text-accent link-underline">Sign in</Link>
      </p>
    </div>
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
