/**
 * Lightweight bilingual (English / French) language detector with explicit
 * visitor switch detection ("speak French", "réponds en anglais", etc.).
 */

const EXPLICIT_FR_RE =
  /\b(speak french|in french|reply in french|switch to french|parle[rz]? fran[cç]ais|en fran[cç]ais|r[eé]pond[sz]? en fran[cç]ais|passer au fran[cç]ais)\b/i;

const EXPLICIT_EN_RE =
  /\b(speak english|in english|reply in english|switch to english|parle[rz]? anglais|en anglais|r[eé]pond[sz]? en anglais|passer [àa] l'anglais)\b/i;

const FRENCH_MARKERS = [
  "bonjour", "bonsoir", "salut", "merci", "s'il vous plaît", "sil vous plait", "svp",
  "je", "j'ai", "nous", "vous", "votre", "vos", "notre", "nos", "avec", "pour", "dans",
  "est-ce", "quel", "quelle", "quels", "quelles", "combien", "comment", "pourquoi", "où",
  "livraison", "commande", "commander", "paiement", "retour", "retours", "taille", "tailles",
  "couleur", "prix", "horaires", "adresse", "boutique", "rendez-vous", "essayage",
  "disponible", "disponibilité", "robe", "costume", "chemise", "vêtement", "fidélité",
  "récompense", "remise", "réduction", "promotion", "promotions", "pouvez", "voudrais",
  "cherche", "besoin", "aide", "aider", "suivre", "suivi", "avoir", "être", "faire",
  "au revoir", "puis-je", "avez-vous", "c'est", "qu'est", "très", "aussi", "mais",
];

const ENGLISH_MARKERS = [
  "hello", "hi", "hey", "thanks", "thank", "please", "good morning", "good evening",
  "what", "where", "when", "how", "which", "who", "why", "can", "could", "would", "should",
  "the", "this", "that", "these", "those", "with", "from", "have", "has", "are", "you", "your",
  "delivery", "shipping", "order", "orders", "payment", "return", "returns", "exchange",
  "size", "sizes", "color", "colour", "price", "prices", "hours", "address", "store", "shop",
  "appointment", "fitting", "available", "availability", "stock", "dress", "gown", "suit",
  "shirt", "loyalty", "reward", "rewards", "discount", "coupon", "looking", "need", "help",
  "track", "tracking", "want", "show", "recommend", "tell",
];

const FRENCH_ACCENT_RE = /[àâäçéèêëîïôöùûüœæ]/gi;

export function detectLanguage(message, { previousLanguage = "en", preferredLanguage = null } = {}) {
  const text = String(message ?? "").trim();
  if (!text) {
    return { language: preferredLanguage || previousLanguage || "en", switchedTo: null, confidence: 0 };
  }

  // 1. Honor explicit language-switch requests immediately
  if (EXPLICIT_FR_RE.test(text)) {
    return { language: "fr", switchedTo: "fr", confidence: 1.0 };
  }
  if (EXPLICIT_EN_RE.test(text)) {
    return { language: "en", switchedTo: "en", confidence: 1.0 };
  }

  const lower = text.toLowerCase();
  const tokens = lower.split(/[^a-zàâäçéèêëîïôöùûüœæ'-]+/i).filter(Boolean);
  const tokenSet = new Set(tokens);

  let frScore = 0;
  let enScore = 0;

  const accents = text.match(FRENCH_ACCENT_RE);
  if (accents) frScore += Math.min(4, accents.length * 1.1);

  for (const w of FRENCH_MARKERS) {
    if (w.includes(" ") || w.includes("'") || w.includes("-")) {
      if (lower.includes(w)) frScore += 1.5;
    } else if (tokenSet.has(w)) {
      frScore += 1.2;
    }
  }
  for (const w of ENGLISH_MARKERS) {
    if (w.includes(" ")) {
      if (lower.includes(w)) enScore += 1.5;
    } else if (tokenSet.has(w)) {
      enScore += 1.2;
    }
  }

  // Short ambiguous replies ("ok", "M", "150000", "yes/oui" handled above) inherit active conversation language
  if (frScore === 0 && enScore === 0) {
    return { language: preferredLanguage || previousLanguage || "en", switchedTo: null, confidence: 0.2 };
  }

  if (Math.abs(frScore - enScore) < 0.6) {
    return { language: preferredLanguage || previousLanguage || "en", switchedTo: null, confidence: 0.45 };
  }

  const detected = frScore > enScore ? "fr" : "en";
  const total = frScore + enScore;
  return {
    language: detected,
    switchedTo: null,
    confidence: Math.round((Math.max(frScore, enScore) / total) * 100) / 100,
  };
}
