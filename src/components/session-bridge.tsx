"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const KEY = "ossz_st";

/**
 * Keeps a session alive in a browsing context where cookies are refused, and
 * does absolutely nothing everywhere else.
 *
 * The sign-in flow hands the session back in the URL (`?st=…`) because a
 * third-party frame cannot hold a cookie. This component then:
 *
 *   1. stores the token for the tab,
 *   2. scrubs it from the address bar — but only when the App Router's history
 *      state is present. Replacing state with `null` desynchronises the router,
 *      after which every `next/link` click is silently dropped and the UI looks
 *      frozen on the current page. That guard is deliberate.
 *   3. re-attaches the token to same-origin links as they are followed, routing
 *      through the App Router so navigation stays client-side.
 *
 * When cookies work in this context, none of this runs and no token is ever
 * added to a URL.
 */
export function SessionBridge() {
  const router = useRouter();

  useEffect(() => {
    let cookiesWork = false;
    try {
      document.cookie = "ossz_probe=1; path=/; max-age=5";
      cookiesWork = document.cookie.includes("ossz_probe=1");
      document.cookie = "ossz_probe=; path=/; max-age=0";
    } catch {
      cookiesWork = false;
    }

    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("st");

    if (fromUrl) {
      try {
        window.sessionStorage.setItem(KEY, fromUrl);
      } catch {
        /* storage unavailable — the token simply stays in the URL */
      }

      if (window.history.state) {
        params.delete("st");
        const clean = `${window.location.pathname}${
          params.toString() ? `?${params}` : ""
        }${window.location.hash}`;
        window.history.replaceState(window.history.state, "", clean);
      }
    }

    // Cookies are the primary transport and they work here: leave links alone.
    if (cookiesWork) return;

    let token = fromUrl;
    if (!token) {
      try {
        token = window.sessionStorage.getItem(KEY);
      } catch {
        token = null;
      }
    }
    if (!token) return;

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = (event.target as HTMLElement | null)?.closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;

      const target = anchor.getAttribute("target");
      if (target && target !== "_self") return;

      const raw = anchor.getAttribute("href");
      if (!raw || raw.startsWith("#")) return;

      let url: URL;
      try {
        url = new URL(raw, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.searchParams.has("st")) return;

      // Take over the navigation so the token travels with it.
      event.preventDefault();
      event.stopPropagation();
      url.searchParams.set("st", token as string);
      router.push(`${url.pathname}${url.search}${url.hash}`);
    };

    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [router]);

  return null;
}
