import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { ConciergeMount } from "@/components/concierge-mount";
import { PageBack } from "@/components/page-back";
import { BackSlot } from "@/components/back-slot";
import { Analytics } from "@/components/analytics";
import { SessionBridge } from "@/components/session-bridge";
import { SESSION_BRIDGE_INLINE_SCRIPT } from "@/lib/session-bridge";
import { getCurrentUser } from "@/lib/auth";
import dynamic from "next/dynamic";

// Registers the service worker and offers install — no first-paint value.
const PwaProvider = dynamic(() => import("@/components/pwa").then((m) => m.PwaProvider));
import { getLocale } from "@/lib/locale-server";

// Sober-style geometric sans. Three weights cover display, body and captions —
// one family instead of two also halves the font payload.
// Vendored locally: the storefront must not depend on a third-party font
// host being reachable at build time. Same family, same weights, same display.
const poppins = localFont({
  src: [
    { path: "../../public/fonts/poppins-normal-300.woff2", weight: "300", style: "normal" },
    { path: "../../public/fonts/poppins-normal-400.woff2", weight: "400", style: "normal" },
    { path: "../../public/fonts/poppins-normal-500.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-poppins",
  display: "swap",
  preload: true,
});

export const viewport: Viewport = {
  themeColor: "#1b1917",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://osszcollections.cm"),
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "OSSZ",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [{ url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  title: {
    default: "OSSZ Collections — Contemporary fashion house, Douala",
    template: "%s · OSSZ Collections",
  },
  description:
    "OSSZ Collections is a contemporary fashion house in Douala, Cameroon — African design sensibility, modern luxury tailoring, delivered across Cameroon.",
  openGraph: {
    title: "OSSZ Collections",
    description: "Contemporary fashion house rooted in Douala, Cameroon.",
    type: "website",
    locale: "en_GB",
  },
  twitter: {
    card: "summary_large_image",
    title: "OSSZ Collections",
    description: "Contemporary fashion house rooted in Douala, Cameroon.",
    images: ["https://osszcollections.cm/catalogue/editorial-hero.jpg"],
  },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, user] = await Promise.all([getLocale(), getCurrentUser()]);
  return (
    <html lang={locale} className={poppins.variable}>
      <head>
        <script
          id="ossz-session-bridge"
          dangerouslySetInnerHTML={{ __html: SESSION_BRIDGE_INLINE_SCRIPT }}
        />
      </head>
      <body className="min-h-screen bg-canvas text-ink antialiased">
        <SessionBridge serverAuthenticated={Boolean(user)} />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:bg-ink focus:px-4 focus:py-2 focus:text-white"
        >
          Skip to content
        </a>
        <SiteHeader />
        <BackSlot>
          <PageBack />
        </BackSlot>
        <main id="main">{children}</main>
        <SiteFooter />
        <ConciergeMount />
        <PwaProvider locale={locale} />
        <Analytics />
      </body>
    </html>
  );
}
