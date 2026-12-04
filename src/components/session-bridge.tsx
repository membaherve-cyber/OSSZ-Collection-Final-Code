"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  SKIP_SESSION_HEADER,
  captureTokenFromCurrentUrl,
  clearFallbackSession,
  getFallbackSession,
  installSessionClickBridge,
  installSessionFetchBridge,
} from "@/lib/session-bridge";

/**
 * Keeps the embedded-preview session bridge active after hydration, removes any
 * `_os` transport parameter from the URL bar, syncs SSR header state after a
 * reload on public pages, and purges fallback tokens whenever standard HttpOnly
 * cookies are working.
 */
export function SessionBridge({ serverAuthenticated }: { serverAuthenticated: boolean }) {
  const router = useRouter();
  const syncedRef = useRef(false);

  useEffect(() => {
    captureTokenFromCurrentUrl();
    installSessionFetchBridge();
    installSessionClickBridge();

    // If the server already authenticated via HttpOnly cookie, purge any old
    // fallback token so standard browsers strictly rely on HttpOnly cookies.
    if (serverAuthenticated) {
      if (getFallbackSession()) {
        void fetch("/api/auth/session", {
          credentials: "include",
          cache: "no-store",
          headers: { [SKIP_SESSION_HEADER]: "1" },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { via?: string | null } | null) => {
            if (d?.via === "cookie") clearFallbackSession();
          })
          .catch(() => {});
      }
      return;
    }

    // Hard reload on a public page in a cookie-blocked iframe: verify stored
    // token and refresh the RSC tree once so the header shows signed-in links.
    const token = getFallbackSession();
    if (!token || syncedRef.current) return;
    syncedRef.current = true;

    void fetch("/api/auth/session", {
      credentials: "include",
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { authenticated?: boolean } | null) => {
        if (d?.authenticated) {
          router.refresh();
        } else {
          clearFallbackSession();
        }
      })
      .catch(() => {});
  }, [serverAuthenticated, router]);

  return null;
}
