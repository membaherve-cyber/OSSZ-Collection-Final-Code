import type { Metadata } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";

const playfair = localFont({
  src: [
    { path: "../../../public/fonts/playfair-display-normal-400.woff2", weight: "400", style: "normal" },
    { path: "../../../public/fonts/playfair-display-normal-500.woff2", weight: "500", style: "normal" },
    { path: "../../../public/fonts/playfair-display-normal-600.woff2", weight: "600", style: "normal" },
    { path: "../../../public/fonts/playfair-display-normal-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-playfair",
  display: "swap",
});

const inter = localFont({
  src: [
    { path: "../../../public/fonts/inter-normal-400.woff2", weight: "400", style: "normal" },
    { path: "../../../public/fonts/inter-normal-500.woff2", weight: "500", style: "normal" },
    { path: "../../../public/fonts/inter-normal-600.woff2", weight: "600", style: "normal" },
    { path: "../../../public/fonts/inter-normal-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-inter",
  display: "swap",
});

const cormorant = localFont({
  src: [
    { path: "../../../public/fonts/cormorant-garamond-normal-400.woff2", weight: "400", style: "normal" },
    { path: "../../../public/fonts/cormorant-garamond-normal-500.woff2", weight: "500", style: "normal" },
    { path: "../../../public/fonts/cormorant-garamond-normal-600.woff2", weight: "600", style: "normal" },
    { path: "../../../public/fonts/cormorant-garamond-normal-700.woff2", weight: "700", style: "normal" },
    { path: "../../../public/fonts/cormorant-garamond-italic-400.woff2", weight: "400", style: "italic" },
    { path: "../../../public/fonts/cormorant-garamond-italic-500.woff2", weight: "500", style: "italic" },
  ],
  variable: "--font-cormorant",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Atelier — Architecture & Interior Design",
    template: "%s · Atelier",
  },
  description:
    "Award-winning architecture and interior design studio. We create spaces that inspire, function beautifully, and stand the test of time.",
};

export default function ArchitectureLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className={`min-h-screen ${playfair.variable} ${inter.variable} ${cormorant.variable}`}>
      {children}
    </div>
  );
}
