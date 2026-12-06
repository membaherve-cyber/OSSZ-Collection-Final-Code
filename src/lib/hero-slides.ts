export type HeroPhoto = {
  id: string;
  src: string;
  alt: string;
  altFr: string;
};

/**
 * Default untouched original hero photographs used whenever the administrator
 * has not yet uploaded a custom hero slide set in Backoffice -> Homepage blocks.
 */
export const DEFAULT_HERO_SLIDES: readonly HeroPhoto[] = [
  {
    id: "hero-agbada",
    src: "/catalogue/ossz-indigo-agbada-1.jpg",
    alt: "OSSZ Collections indigo adire agbada ensemble with carved staff",
    altFr: "Ensemble agbada adire indigo OSSZ Collections avec bâton sculpté",
  },
  {
    id: "hero-sky-blue-suit",
    src: "/catalogue/ossz-sky-blue-suit-2.jpg",
    alt: "OSSZ Collections bespoke sky-blue tailored suit in atelier",
    altFr: "Costume sur-mesure bleu ciel OSSZ Collections dans l'atelier",
  },
  {
    id: "hero-slate-suit",
    src: "/catalogue/editorial-hero.jpg",
    alt: "OSSZ Collections slate-grey double-breasted suit with gold buttons",
    altFr: "Costume croisé gris ardoise à boutons dorés OSSZ Collections",
  },
  {
    id: "hero-ivory-vest",
    src: "/hero/slideshow-4.jpg",
    alt: "OSSZ Collections ivory sleeveless embroidered vest and tailored trouser set",
    altFr: "Ensemble gilet sans manches brodé ivoire et pantalon OSSZ Collections",
  },
] as const;

const DEFAULT_ALT_BY_SRC = new Map<string, { alt: string; altFr: string }>(
  DEFAULT_HERO_SLIDES.map((s) => [s.src, { alt: s.alt, altFr: s.altFr }]),
);

function isValidSlideUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s || /[\r\n\0]/.test(s)) return false;
  if (s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\")) return true;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Resolves the ordered list of HeroPhoto slides from the `hero` home_block.
 * Falls back cleanly to the 4 original untouched hero photos when `slides` is
 * empty so existing installations never show a blank hero.
 */
export function resolveHeroSlides(
  heroBlock?: { slides?: unknown } | null,
): HeroPhoto[] {
  const raw = Array.isArray(heroBlock?.slides) ? heroBlock.slides : [];
  const validUrls = raw
    .filter(isValidSlideUrl)
    .map((u) => u.trim())
    .slice(0, 20);

  if (validUrls.length === 0) {
    return DEFAULT_HERO_SLIDES.map((s) => ({ ...s }));
  }

  return validUrls.map((src, index) => {
    const known = DEFAULT_ALT_BY_SRC.get(src);
    return {
      id: `hero-slide-${index}-${src.slice(-16)}`,
      src,
      alt: known?.alt ?? `OSSZ Collections hero slide ${index + 1}`,
      altFr: known?.altFr ?? `Image phare OSSZ Collections ${index + 1}`,
    };
  });
}

/** Returns a same-origin URL safe for HTML5 Canvas pixel sampling without CORS tainting. */
export function toCanvasSafeHeroUrl(src: string): string {
  if (src.startsWith("/")) return src;
  return `/api/hero-image?url=${encodeURIComponent(src)}`;
}
