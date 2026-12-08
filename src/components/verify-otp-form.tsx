"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  SKIP_SESSION_HEADER,
  appendSessionParam,
  clearFallbackSession,
  setFallbackSession,
} from "@/lib/session-bridge";

type VerifyResult = {
  ok?: boolean;
  message?: string;
  attemptsLeft?: number;
  sessionToken?: string;
};

export function VerifyOtpForm({
  channel,
  target,
  purpose,
  next,
}: {
  channel: "email" | "whatsapp";
  target: string;
  purpose: string;
  next: string;
}) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cooldown, setCooldown] = useState(60);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  const code = digits.join("");
  const complete = code.length === 6;

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  useEffect(() => {
    if (complete && !pending) void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete]);

  function onDigitChange(index: number, value: string) {
    const clean = value.replace(/\D/g, "");
    if (clean.length === 0) {
      setDigits((d) => {
        const nextDigits = [...d];
        nextDigits[index] = "";
        return nextDigits;
      });
      return;
    }
    // Paste support: fill from this index onward
    const chars = clean.slice(0, 6 - index).split("");
    setDigits((d) => {
      const nextDigits = [...d];
      chars.forEach((ch, i) => {
        nextDigits[index + i] = ch;
      });
      return nextDigits;
    });
    const nextFocus = Math.min(index + chars.length, 5);
    inputs.current[nextFocus]?.focus();
  }

  function onKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
    }
    if (event.key === "ArrowLeft" && index > 0) inputs.current[index - 1]?.focus();
    if (event.key === "ArrowRight" && index < 5) inputs.current[index + 1]?.focus();
  }

  async function submit() {
    if (!complete || pending) return;
    setPending(true);
    setError("");
    setNotice("");
    clearFallbackSession();

    try {
      const res = await fetch("/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json", [SKIP_SESSION_HEADER]: "1" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ channel, target, purpose, code, next }),
      });
      const data = (await res.json().catch(() => ({}))) as VerifyResult & { redirectTo?: string };

      if (res.ok && data.ok) {
        const targetPath = data.redirectTo || next || "/account";
        const cookieViaBridge = data.sessionToken;
        if (cookieViaBridge) {
          setFallbackSession(cookieViaBridge);
          window.location.assign(appendSessionParam(targetPath, cookieViaBridge));
          return;
        }
        window.location.assign(targetPath);
        return;
      }

      setError(data.message || "That code didn't work. Try again.");
      setPending(false);
      setDigits(Array(6).fill(""));
      inputs.current[0]?.focus();
    } catch {
      setError("Could not reach the server. Please try again.");
      setPending(false);
    }
  }

  async function resend() {
    if (cooldown > 0 || pending) return;
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/auth/resend-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json", [SKIP_SESSION_HEADER]: "1" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ channel, target, purpose }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; retryAfterSec?: number };
      if (res.ok && data.ok) {
        setNotice(data.message ?? "Code sent.");
        setCooldown(60);
      } else {
        setError(data.message || "Could not resend the code.");
        if (data.retryAfterSec) setCooldown(data.retryAfterSec);
      }
    } catch {
      setError("Could not reach the server. Please try again.");
    }
  }

  return (
    <form onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void submit(); }} className="card space-y-5 p-6">
      <div className="flex justify-between gap-2" role="group" aria-label="Verification code">
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputs.current[index] = el;
            }}
            id={`otp-${index}`}
            className="field h-14 w-12 text-center text-2xl font-semibold tracking-widest"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={1}
            value={digit}
            onChange={(e) => onDigitChange(index, e.target.value)}
            onKeyDown={(e) => onKeyDown(index, e)}
            autoFocus={index === 0}
            aria-label={`Digit ${index + 1} of 6`}
          />
        ))}
      </div>

      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {notice ? <p className="text-xs text-emerald-700">{notice}</p> : null}

      <button type="submit" className="btn btn-primary w-full" disabled={!complete || pending}>
        {pending ? "Verifying…" : "Verify & activate"}
      </button>

      <div className="flex items-center justify-between text-xs text-muted">
        <button
          type="button"
          className="text-accent link-underline disabled:opacity-50"
          onClick={() => void resend()}
          disabled={cooldown > 0}
        >
          {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
        </button>
        <span>Code valid for 5 minutes</span>
      </div>

      <p className="text-center text-[11px] leading-4 text-muted">
        Wrong destination? <a className="text-accent link-underline" href="/register">Use a different account</a>
      </p>
    </form>
  );
}
