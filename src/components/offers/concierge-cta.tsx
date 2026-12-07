"use client";

import { MessageSquare, Sparkles } from "lucide-react";
import type { Locale } from "@/lib/i18n";

export function openOsszConcierge(prompt?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("ossz:open-concierge", {
      detail: { prompt },
    }),
  );
}

const PROMPTS_EN = [
  "What promotions are active right now?",
  "Which coupon codes can I use?",
  "How does the loyalty program work?",
  "Recommend the best offer for evening wear",
];

const PROMPTS_FR = [
  "Quelles promotions sont actives en ce moment ?",
  "Quels codes promo puis-je utiliser ?",
  "Comment fonctionne le programme de fidélité ?",
  "Recommandez-moi la meilleure offre du soir",
];

export function ConciergeOffersCta({ locale }: { locale: Locale }) {
  const fr = locale === "fr";
  const prompts = fr ? PROMPTS_FR : PROMPTS_EN;

  return (
    <div className="mt-8 flex flex-col items-center gap-6">
      <button
        type="button"
        onClick={() => openOsszConcierge()}
        className="btn min-h-[48px] bg-white px-7 text-ink hover:bg-accent hover:text-white"
      >
        <MessageSquare className="h-4 w-4" aria-hidden />
        <span>
          {fr ? "Discuter avec le Concierge IA OSSZ" : "Chat with OSSZ AI Concierge"}
        </span>
      </button>

      <div className="flex max-w-2xl flex-wrap items-center justify-center gap-2">
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => openOsszConcierge(prompt)}
            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-3.5 py-1.5 text-xs text-white/85 transition-colors hover:border-white/50 hover:bg-white/12 hover:text-white"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-white/70" aria-hidden />
            <span>{prompt}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
