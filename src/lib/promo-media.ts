import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { couponPromotionalMedia, couponRedemptions, coupons } from "@/db/schema";
import type { SessionUser } from "@/lib/auth";
import {
  computeCouponLifecycleStatus,
  formatDecimalValue,
  parseDiscountNumber,
} from "@/lib/discount-types";
import {
  resolveCustomerHistory,
  resolveEffectiveMode,
  toNumArray,
  type CouponRow,
} from "@/lib/discounts";
import {
  computePromoMediaStatus,
  normalizeDisplayLocations,
  type PromoDisplayLocation,
  type PublicPromoMediaItem,
  type SerializedPromoMedia,
} from "@/lib/promo-media-types";
import { formatXAF } from "@/lib/utils";

export type PromoMediaRow = typeof couponPromotionalMedia.$inferSelect;

function buildDiscountHeadline(c: CouponRow): string {
  const mode = resolveEffectiveMode(c);
  const val = parseDiscountNumber(c.discountValue, c.value);
  if (mode === "free_shipping") return "Complimentary Delivery";
  if (mode === "tiered") return "Buy More, Save More";
  if (mode === "fixed") return `Save ${formatXAF(val)}`;
  return `Save ${formatDecimalValue(val)}%`;
}

export function serializePromoMedia(
  row: PromoMediaRow,
  coupon: CouponRow,
  now: Date = new Date(),
): SerializedPromoMedia {
  const couponEffectiveStatus = computeCouponLifecycleStatus(coupon, now);
  const displayLocations = normalizeDisplayLocations(row.displayLocations);
  const effectiveStatus = computePromoMediaStatus(
    {
      isActive: row.isActive,
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      displayLocations,
      couponEffectiveStatus,
    },
    now,
  );

  return {
    id: row.id,
    couponId: row.couponId,
    couponCode: coupon.code,
    couponName: coupon.name?.trim() || coupon.title?.trim() || coupon.code,
    couponType: coupon.type,
    couponIsAutomatic: Boolean(coupon.isAutomatic || coupon.type === "automatic"),
    couponEffectiveStatus,
    couponHeadline: buildDiscountHeadline(coupon),
    campaignName: row.campaignName?.trim() || coupon.campaignName?.trim() || "",
    mediaType: row.mediaType === "video" ? "video" : "image",
    mediaUrl: row.mediaUrl,
    posterUrl: row.posterUrl || "",
    imagekitFileId: row.imagekitFileId || "",
    contentHash: row.contentHash || "",
    mimeType: row.mimeType || "",
    fileSize: row.fileSize ?? 0,
    width: row.width ?? null,
    height: row.height ?? null,
    altText: row.altText || "",
    heading: row.heading || "",
    description: row.description || "",
    displayLocations,
    showDesktop: Boolean(row.showDesktop),
    showMobile: Boolean(row.showMobile),
    sortOrder: row.sortOrder ?? 0,
    priority: row.priority ?? 0,
    startsAt: row.startsAt ? new Date(row.startsAt).toISOString() : null,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    isActive: Boolean(row.isActive),
    effectiveStatus,
    destinationUrl: row.destinationUrl || "",
    ctaLabel: row.ctaLabel || "",
    ctaAction: row.ctaAction === "apply_coupon" ? "apply_coupon" : "link",
    mutedAutoplay: Boolean(row.mutedAutoplay),
    showControls: row.showControls !== false,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : now.toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : now.toISOString(),
  };
}

/**
 * Loads all promotional media assets for the Backoffice overview inside `/admin/coupons`.
 */
export async function listAllAdminPromoMedia(
  now: Date = new Date(),
): Promise<SerializedPromoMedia[]> {
  const rows = await db
    .select({
      media: couponPromotionalMedia,
      coupon: coupons,
    })
    .from(couponPromotionalMedia)
    .innerJoin(coupons, eq(couponPromotionalMedia.couponId, coupons.id))
    .orderBy(
      desc(couponPromotionalMedia.priority),
      asc(couponPromotionalMedia.sortOrder),
      desc(couponPromotionalMedia.updatedAt),
    );

  return rows.map(({ media, coupon }) => serializePromoMedia(media, coupon, now));
}

/**
 * Queries ONLY active, scheduled, non-expired, eligible promotional media assets
 * strictly matching the requested `PROMOTIONAL DISPLAY LOCATION`.
 * Never shows media in unselected locations, and never leaks restricted/private
 * coupon codes to unauthorized visitors.
 */
export async function listPromoMediaForLocation(
  location: PromoDisplayLocation,
  options: {
    user?: SessionUser | null;
    productId?: number | null;
    categoryId?: number | null;
    collectionId?: number | null;
    now?: Date;
    limit?: number;
  } = {},
): Promise<PublicPromoMediaItem[]> {
  if (location === "do_not_display") return [];
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const user = options.user ?? null;
  const maxItems = Math.max(1, Math.min(options.limit ?? 3, 6));

  // Query dedicated coupon_promotional_media table
  const mediaRows = await db
    .select({
      media: couponPromotionalMedia,
      coupon: coupons,
    })
    .from(couponPromotionalMedia)
    .innerJoin(coupons, eq(couponPromotionalMedia.couponId, coupons.id))
    .where(
      and(
        eq(couponPromotionalMedia.isActive, true),
        eq(coupons.isActive, true),
        eq(coupons.status, "active"),
        sql`trim(coalesce(${couponPromotionalMedia.mediaUrl}, '')) <> ''`,
        sql`${couponPromotionalMedia.displayLocations} @> ${JSON.stringify([location])}::jsonb`,
      ),
    )
    .orderBy(
      desc(couponPromotionalMedia.priority),
      asc(couponPromotionalMedia.sortOrder),
      desc(couponPromotionalMedia.updatedAt),
    );

  // Also check any legacy single-banner coupons written directly to coupons.banner_image_url
  // that don't yet have a coupon_promotional_media row
  const legacyKeyMap: Partial<Record<PromoDisplayLocation, string[]>> = {
    homepage_banner: ["homepage", "homepage_banner"],
    promotions_page: ["offers_page", "promotions_page"],
    cart_page: ["cart", "cart_page"],
    checkout_page: ["checkout", "checkout_page"],
  };
  const legacyKeys = legacyKeyMap[location] ?? [location];
  const existingCouponIdsWithMedia = new Set(mediaRows.map((r) => r.coupon.id));

  const legacyCoupons = await db
    .select()
    .from(coupons)
    .where(
      and(
        eq(coupons.isActive, true),
        eq(coupons.status, "active"),
        sql`trim(coalesce(${coupons.bannerImageUrl}, '')) <> ''`,
      ),
    )
    .orderBy(desc(coupons.priority), desc(coupons.updatedAt));

  const matchedLegacy = legacyCoupons.filter((c) => {
    if (existingCouponIdsWithMedia.has(c.id)) return false;
    const placements = Array.isArray(c.bannerPlacements) ? c.bannerPlacements : [];
    return placements.some((p) => legacyKeys.includes(String(p)));
  });

  if (mediaRows.length === 0 && matchedLegacy.length === 0) return [];

  const allCouponIds = Array.from(
    new Set([...mediaRows.map((r) => r.coupon.id), ...matchedLegacy.map((c) => c.id)]),
  );

  // Check active global reservations/redemptions & customer eligibility history
  const [allocRows, history] = await Promise.all([
    db
      .select({
        couponId: couponRedemptions.couponId,
        reserved: sql<number>`count(*) filter (where ${couponRedemptions.status} = 'reserved')::int`,
        redeemed: sql<number>`count(*) filter (where ${couponRedemptions.status} = 'redeemed')::int`,
      })
      .from(couponRedemptions)
      .where(
        and(
          inArray(couponRedemptions.couponId, allCouponIds),
          inArray(couponRedemptions.status, ["reserved", "redeemed"]),
        ),
      )
      .groupBy(couponRedemptions.couponId),
    user
      ? resolveCustomerHistory(
          { userId: user.id, email: user.email, phone: user.phone },
          allCouponIds,
        )
      : Promise.resolve(null),
  ]);

  const allocMap = new Map(
    allocRows.map((r) => [
      r.couponId,
      { reserved: Number(r.reserved ?? 0), redeemed: Number(r.redeemed ?? 0) },
    ]),
  );

  const isCouponEligibleForVisitor = (
    c: CouponRow,
  ): { ok: boolean; isPersonalReward: boolean } => {
    if (computeCouponLifecycleStatus(c, now) !== "active") {
      return { ok: false, isPersonalReward: false };
    }
    if (c.usageLimit > 0) {
      const a = allocMap.get(c.id);
      const used = Math.max(c.timesUsed ?? 0, a?.redeemed ?? 0) + (a?.reserved ?? 0);
      if (used >= c.usageLimit) return { ok: false, isPersonalReward: false };
    }

    const targetEmail = (c.customerEmail ?? "").trim().toLowerCase();
    const specificIds = toNumArray(c.eligibleCustomerIds);
    const isSpecific = Boolean(targetEmail) || c.customerEligibility === "specific";

    if (isSpecific) {
      if (!history) return { ok: false, isPersonalReward: false };
      const emailOk = Boolean(targetEmail && history.linkedEmails.includes(targetEmail));
      const idOk = history.linkedUserIds.some((uid) => specificIds.includes(uid));
      if (!emailOk && !idOk) return { ok: false, isPersonalReward: false };
    } else if (!c.isAutomatic && c.type !== "automatic" && !c.isPublic) {
      // Never expose private unlisted codes publicly
      return { ok: false, isPersonalReward: false };
    }

    const isFirstOrder =
      c.type === "first_order" || c.firstOrderOnly || c.customerEligibility === "first_order";

    if (history) {
      if (isFirstOrder && history.priorOrderCount > 0) {
        return { ok: false, isPersonalReward: false };
      }
      if (c.customerEligibility === "returning" && history.priorOrderCount === 0) {
        return { ok: false, isPersonalReward: false };
      }
      const perCust = isFirstOrder ? 1 : Math.max(0, c.perCustomerLimit ?? 0);
      if (perCust > 0 && (history.redemptionsByCouponId.get(c.id) ?? 0) >= perCust) {
        return { ok: false, isPersonalReward: false };
      }
    } else if (c.customerEligibility === "returning") {
      return { ok: false, isPersonalReward: false };
    }

    // Optional contextual scoping on product/category pages when coupon is strictly scoped
    if (location === "product_pages" && options.productId) {
      if (c.appliesTo === "products") {
        const inc = toNumArray(c.eligibleProductIds);
        if (inc.length > 0 && !inc.includes(options.productId)) {
          return { ok: false, isPersonalReward: false };
        }
      }
      if (toNumArray(c.excludedProductIds).includes(options.productId)) {
        return { ok: false, isPersonalReward: false };
      }
      if (options.categoryId && toNumArray(c.excludedCategoryIds).includes(options.categoryId)) {
        return { ok: false, isPersonalReward: false };
      }
      if (
        options.collectionId &&
        toNumArray(c.excludedCollectionIds).includes(options.collectionId)
      ) {
        return { ok: false, isPersonalReward: false };
      }
    }

    if (location === "category_pages" && options.categoryId) {
      if (c.appliesTo === "categories") {
        const inc = toNumArray(c.eligibleCategoryIds);
        if (inc.length > 0 && !inc.includes(options.categoryId)) {
          return { ok: false, isPersonalReward: false };
        }
      }
      if (toNumArray(c.excludedCategoryIds).includes(options.categoryId)) {
        return { ok: false, isPersonalReward: false };
      }
    }

    return { ok: true, isPersonalReward: isSpecific };
  };

  const results: PublicPromoMediaItem[] = [];

  for (const { media, coupon } of mediaRows) {
    const locs = normalizeDisplayLocations(media.displayLocations);
    if (!locs.includes(location) || locs.includes("do_not_display")) continue;

    // Respect per-media start & expiry schedule
    if (media.startsAt) {
      const st = new Date(media.startsAt).getTime();
      if (!Number.isNaN(st) && st > nowMs) continue;
    }
    if (media.expiresAt) {
      const ex = new Date(media.expiresAt).getTime();
      if (!Number.isNaN(ex) && ex <= nowMs) continue;
    }

    if (!media.showDesktop && !media.showMobile) continue;

    const elig = isCouponEligibleForVisitor(coupon);
    if (!elig.ok) continue;

    const effectiveExpiry = media.expiresAt
      ? new Date(media.expiresAt).toISOString()
      : coupon.expiresAt
        ? new Date(coupon.expiresAt).toISOString()
        : null;

    const isAuto = Boolean(coupon.isAutomatic || coupon.type === "automatic");
    const defaultHref =
      location === "promotions_page" ? "/shop" : "/offers-rewards#coupons";

    results.push({
      id: media.id,
      couponId: coupon.id,
      code: coupon.code,
      couponName: coupon.name?.trim() || coupon.title?.trim() || coupon.code,
      campaignName: media.campaignName?.trim() || coupon.campaignName?.trim() || "",
      discountHeadline: buildDiscountHeadline(coupon),
      isAutomatic: isAuto,
      isPersonalReward: elig.isPersonalReward,
      mediaType: media.mediaType === "video" ? "video" : "image",
      mediaUrl: media.mediaUrl.trim(),
      posterUrl: media.posterUrl?.trim() || "",
      width: media.width ?? null,
      height: media.height ?? null,
      altText:
        media.altText?.trim() ||
        media.heading?.trim() ||
        `${coupon.name?.trim() || coupon.code} promotional banner`,
      heading: media.heading?.trim() || "",
      description: media.description?.trim() || "",
      showDesktop: Boolean(media.showDesktop),
      showMobile: Boolean(media.showMobile),
      destinationUrl: media.destinationUrl?.trim() || defaultHref,
      ctaLabel: media.ctaLabel?.trim() || "",
      ctaAction: !isAuto && media.ctaAction === "apply_coupon" ? "apply_coupon" : "link",
      mutedAutoplay: Boolean(media.mutedAutoplay),
      showControls: media.showControls !== false,
      expiresAt: effectiveExpiry,
    });
  }

  for (const coupon of matchedLegacy) {
    const elig = isCouponEligibleForVisitor(coupon);
    if (!elig.ok) continue;
    const isAuto = Boolean(coupon.isAutomatic || coupon.type === "automatic");
    results.push({
      id: -coupon.id,
      couponId: coupon.id,
      code: coupon.code,
      couponName: coupon.name?.trim() || coupon.title?.trim() || coupon.code,
      campaignName: coupon.campaignName?.trim() || "",
      discountHeadline: buildDiscountHeadline(coupon),
      isAutomatic: isAuto,
      isPersonalReward: elig.isPersonalReward,
      mediaType: "image",
      mediaUrl: coupon.bannerImageUrl.trim(),
      posterUrl: "",
      width: null,
      height: null,
      altText: coupon.name?.trim() || coupon.code,
      heading: coupon.name?.trim() || coupon.code,
      description: coupon.description?.trim() || "",
      showDesktop: true,
      showMobile: true,
      destinationUrl: location === "promotions_page" ? "/shop" : "/offers-rewards#coupons",
      ctaLabel: "Shop Now",
      ctaAction: "link",
      mutedAutoplay: false,
      showControls: true,
      expiresAt: coupon.expiresAt ? new Date(coupon.expiresAt).toISOString() : null,
    });
  }

  return results.slice(0, maxItems);
}
