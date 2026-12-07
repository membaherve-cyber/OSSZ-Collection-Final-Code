export const PROMO_DISPLAY_LOCATIONS = [
  {
    value: "homepage_hero",
    label: "Homepage Hero Section",
    shortLabel: "Homepage Hero",
    group: "Homepage",
  },
  {
    value: "homepage_banner",
    label: "Homepage Promotional Banner",
    shortLabel: "Homepage Banner",
    group: "Homepage",
  },
  {
    value: "homepage_between_sections",
    label: "Homepage Between Sections",
    shortLabel: "Homepage Mid",
    group: "Homepage",
  },
  {
    value: "homepage_collections",
    label: "Homepage Collection Sections",
    shortLabel: "Homepage Collections",
    group: "Homepage",
  },
  {
    value: "shop_collections",
    label: "Shop / Collections Page",
    shortLabel: "Shop / Collections",
    group: "Catalogue",
  },
  {
    value: "product_pages",
    label: "Individual Product Pages",
    shortLabel: "Product Pages",
    group: "Catalogue",
  },
  {
    value: "category_pages",
    label: "Product Category Pages",
    shortLabel: "Category Pages",
    group: "Catalogue",
  },
  {
    value: "cart_page",
    label: "Cart Page",
    shortLabel: "Cart Page",
    group: "Checkout",
  },
  {
    value: "checkout_page",
    label: "Checkout Page",
    shortLabel: "Checkout Page",
    group: "Checkout",
  },
  {
    value: "loyalty_rewards",
    label: "Loyalty and Rewards Section",
    shortLabel: "Loyalty & Rewards",
    group: "Promotions",
  },
  {
    value: "promotions_page",
    label: "Dedicated Promotions Page",
    shortLabel: "Promotions Page",
    group: "Promotions",
  },
  {
    value: "footer",
    label: "Footer Promotional Section",
    shortLabel: "Footer",
    group: "Global",
  },
  {
    value: "do_not_display",
    label: "Do Not Display Automatically",
    shortLabel: "Manual / Hidden",
    group: "Other",
  },
] as const;

export type PromoDisplayLocation = (typeof PROMO_DISPLAY_LOCATIONS)[number]["value"];

export const VALID_PROMO_LOCATIONS = new Set<string>(
  PROMO_DISPLAY_LOCATIONS.map((o) => o.value),
);

/** Backward-compatible mapping from earlier 4-slot placement keys. */
export const LEGACY_LOCATION_MAP: Record<string, PromoDisplayLocation> = {
  homepage: "homepage_banner",
  offers_page: "promotions_page",
  cart: "cart_page",
  checkout: "checkout_page",
};

export const PROMO_LOCATION_LABEL_MAP: Record<string, string> = Object.fromEntries(
  PROMO_DISPLAY_LOCATIONS.map((o) => [o.value, o.label]),
);

export const PROMO_LOCATION_SHORT_MAP: Record<string, string> = Object.fromEntries(
  PROMO_DISPLAY_LOCATIONS.map((o) => [o.value, o.shortLabel]),
);

export const CTA_LABEL_PRESETS = [
  "Shop Now",
  "Get Discount",
  "Claim Offer",
  "View Collection",
  "Apply Coupon",
] as const;

export type PromoMediaEffectiveStatus =
  | "active"
  | "scheduled"
  | "expired"
  | "disabled"
  | "manual_only"
  | "coupon_inactive";

export const PROMO_MEDIA_STATUS_LABELS: Record<PromoMediaEffectiveStatus, string> = {
  active: "Active",
  scheduled: "Scheduled",
  expired: "Expired",
  disabled: "Inactive",
  manual_only: "Manual only",
  coupon_inactive: "Coupon inactive",
};

export function normalizeDisplayLocations(raw: unknown): PromoDisplayLocation[] {
  if (!Array.isArray(raw)) return ["do_not_display"];
  const mapped = raw
    .map((v) => {
      const clean = String(v ?? "").trim();
      if (VALID_PROMO_LOCATIONS.has(clean)) return clean as PromoDisplayLocation;
      if (LEGACY_LOCATION_MAP[clean]) return LEGACY_LOCATION_MAP[clean];
      return null;
    })
    .filter((v): v is PromoDisplayLocation => v !== null);

  const unique = Array.from(new Set(mapped));
  if (unique.length === 0) return ["do_not_display"];
  if (unique.length > 1 && unique.includes("do_not_display")) {
    return unique.filter((v) => v !== "do_not_display");
  }
  return unique;
}

export function computePromoMediaStatus(
  item: {
    isActive: boolean;
    startsAt?: Date | string | null;
    expiresAt?: Date | string | null;
    displayLocations: string[];
    couponEffectiveStatus?: string;
  },
  now: Date = new Date(),
): PromoMediaEffectiveStatus {
  if (!item.isActive) return "disabled";
  const nowMs = now.getTime();
  const expires = item.expiresAt ? new Date(item.expiresAt) : null;
  if (expires && !Number.isNaN(expires.getTime()) && expires.getTime() < nowMs) {
    return "expired";
  }
  const starts = item.startsAt ? new Date(item.startsAt) : null;
  if (starts && !Number.isNaN(starts.getTime()) && starts.getTime() > nowMs) {
    return "scheduled";
  }
  if (
    item.displayLocations.length === 0 ||
    (item.displayLocations.length === 1 && item.displayLocations[0] === "do_not_display")
  ) {
    return "manual_only";
  }
  if (item.couponEffectiveStatus && item.couponEffectiveStatus !== "active") {
    return item.couponEffectiveStatus === "expired"
      ? "expired"
      : item.couponEffectiveStatus === "scheduled"
        ? "scheduled"
        : "coupon_inactive";
  }
  return "active";
}

export type SerializedPromoMedia = {
  id: number;
  couponId: number;
  couponCode: string;
  couponName: string;
  couponType: string;
  couponIsAutomatic: boolean;
  couponEffectiveStatus: string;
  couponHeadline: string;
  campaignName: string;
  mediaType: "image" | "video";
  mediaUrl: string;
  posterUrl: string;
  imagekitFileId: string;
  contentHash: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  altText: string;
  heading: string;
  description: string;
  displayLocations: PromoDisplayLocation[];
  showDesktop: boolean;
  showMobile: boolean;
  sortOrder: number;
  priority: number;
  startsAt: string | null;
  expiresAt: string | null;
  isActive: boolean;
  effectiveStatus: PromoMediaEffectiveStatus;
  destinationUrl: string;
  ctaLabel: string;
  ctaAction: "link" | "apply_coupon";
  mutedAutoplay: boolean;
  showControls: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PublicPromoMediaItem = {
  id: number;
  couponId: number;
  code: string;
  couponName: string;
  campaignName: string;
  discountHeadline: string;
  isAutomatic: boolean;
  isPersonalReward: boolean;
  mediaType: "image" | "video";
  mediaUrl: string;
  posterUrl: string;
  width: number | null;
  height: number | null;
  altText: string;
  heading: string;
  description: string;
  showDesktop: boolean;
  showMobile: boolean;
  destinationUrl: string;
  ctaLabel: string;
  ctaAction: "link" | "apply_coupon";
  mutedAutoplay: boolean;
  showControls: boolean;
  expiresAt: string | null;
};
