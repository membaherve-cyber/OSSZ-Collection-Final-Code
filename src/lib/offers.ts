import { and, asc, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  categories,
  collections,
  coupons,
  homeBlocks,
  loyaltyTransactions,
  orders,
  productImages,
  productVariants,
  products,
  users,
} from "@/db/schema";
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
} from "@/lib/discounts";
import { pick, type Locale } from "@/lib/i18n";
import { formatXAF } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Promotional Badges & Product Pricing                                */
/* ------------------------------------------------------------------ */

export const PROMO_BADGES = [
  "HOT DEAL",
  "LIMITED OFFER",
  "BEST PRICE",
  "FLASH SALE",
  "NEW PROMOTION",
] as const;

export type PromoBadge = (typeof PROMO_BADGES)[number];

const VALID_PROMO_BADGES = new Set<string>(PROMO_BADGES);

export function sanitizePromoBadge(raw: string | null | undefined): string {
  const clean = String(raw ?? "").trim().toUpperCase();
  return VALID_PROMO_BADGES.has(clean) ? clean : "";
}

export type PromoPricing = {
  isActive: boolean;
  originalPrice: number;
  effectivePrice: number;
  savings: number;
  discountPercent: number;
  badge: string;
  startsAt: string | null;
  endsAt: string | null;
};

export function computeProductPromoPricing(
  product: {
    basePrice: number;
    promoPrice?: number | null;
    promoBadge?: string | null;
    promoStartsAt?: Date | string | null;
    promoEndsAt?: Date | string | null;
  },
  now: Date = new Date(),
): PromoPricing {
  const base = Math.max(0, Math.round(product.basePrice || 0));
  const rawPromo = product.promoPrice ?? null;
  const starts = product.promoStartsAt ? new Date(product.promoStartsAt) : null;
  const ends = product.promoEndsAt ? new Date(product.promoEndsAt) : null;

  const startsValid = !starts || Number.isNaN(starts.getTime()) || starts.getTime() <= now.getTime();
  const endsValid = !ends || Number.isNaN(ends.getTime()) || ends.getTime() > now.getTime();
  const priceValid = rawPromo !== null && Number.isFinite(rawPromo) && rawPromo > 0 && rawPromo < base;

  if (!priceValid || !startsValid || !endsValid) {
    return {
      isActive: false,
      originalPrice: base,
      effectivePrice: base,
      savings: 0,
      discountPercent: 0,
      badge: "",
      startsAt: starts && !Number.isNaN(starts.getTime()) ? starts.toISOString() : null,
      endsAt: ends && !Number.isNaN(ends.getTime()) ? ends.toISOString() : null,
    };
  }

  const promo = Math.round(rawPromo);
  const savings = base - promo;
  const discountPercent = base > 0 ? Math.max(1, Math.round((savings / base) * 100)) : 0;

  return {
    isActive: true,
    originalPrice: base,
    effectivePrice: promo,
    savings,
    discountPercent,
    badge: sanitizePromoBadge(product.promoBadge),
    startsAt: starts && !Number.isNaN(starts.getTime()) ? starts.toISOString() : null,
    endsAt: ends && !Number.isNaN(ends.getTime()) ? ends.toISOString() : null,
  };
}

export type PromotionalProductCard = {
  id: number;
  name: string;
  slug: string;
  image: string;
  imageAlt: string;
  categoryName: string | null;
  categorySlug: string | null;
  collectionName: string | null;
  collectionSlug: string | null;
  originalPrice: number;
  promoPrice: number;
  savings: number;
  discountPercent: number;
  badge: string;
  promoStartsAt: string | null;
  promoEndsAt: string | null;
  sizes: string[];
  colours: string[];
  totalStock: number;
  lowStock: boolean;
  inStock: boolean;
};

/**
 * Fetches all published products with a currently active Backoffice promotional price.
 * Automatically hides expired and not-yet-started promotions.
 */
export async function listPromotionalProducts(
  locale: Locale = "en",
  now: Date = new Date(),
): Promise<PromotionalProductCard[]> {
  const rows = await db
    .select({
      product: products,
      categoryName: categories.name,
      categoryNameFr: categories.nameFr,
      categorySlug: categories.slug,
      collectionName: collections.name,
      collectionNameFr: collections.nameFr,
      collectionSlug: collections.slug,
    })
    .from(products)
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(collections, eq(products.collectionId, collections.id))
    .where(and(eq(products.isPublished, true), sql`${products.promoPrice} IS NOT NULL`))
    .orderBy(desc(products.createdAt));

  const activeRows = rows
    .map((row) => ({
      row,
      pricing: computeProductPromoPricing(row.product, now),
    }))
    .filter((entry) => entry.pricing.isActive);

  if (activeRows.length === 0) return [];

  const ids = activeRows.map((e) => e.row.product.id);
  const [images, variants] = await Promise.all([
    db
      .select()
      .from(productImages)
      .where(inArray(productImages.productId, ids))
      .orderBy(asc(productImages.sortOrder)),
    db.select().from(productVariants).where(inArray(productVariants.productId, ids)),
  ]);

  return activeRows
    .map(({ row, pricing }) => {
      const p = row.product;
      const img = images.find((i) => i.productId === p.id);
      const vs = variants.filter((v) => v.productId === p.id);
      const totalStock = vs.reduce((sum, v) => sum + Math.max(0, v.stockQty), 0);
      const lowStockThreshold = vs.reduce(
        (max, v) => Math.max(max, v.lowStockThreshold ?? 3),
        3,
      );
      const pname = pick(locale, p.name, p.nameFr);

      return {
        id: p.id,
        name: pname,
        slug: p.slug,
        image: img?.url ?? "",
        imageAlt: img?.altText || pname,
        categoryName: row.categoryName ? pick(locale, row.categoryName, row.categoryNameFr) : null,
        categorySlug: row.categorySlug ?? null,
        collectionName: row.collectionName
          ? pick(locale, row.collectionName, row.collectionNameFr)
          : null,
        collectionSlug: row.collectionSlug ?? null,
        originalPrice: pricing.originalPrice,
        promoPrice: pricing.effectivePrice,
        savings: pricing.savings,
        discountPercent: pricing.discountPercent,
        badge: pricing.badge,
        promoStartsAt: pricing.startsAt,
        promoEndsAt: pricing.endsAt,
        sizes: Array.from(new Set(vs.filter((v) => v.stockQty > 0).map((v) => v.size))),
        colours: Array.from(new Set(vs.map((v) => v.colour))),
        totalStock,
        lowStock: totalStock > 0 && totalStock <= lowStockThreshold,
        inStock: totalStock > 0,
      };
    })
    .sort((a, b) => b.discountPercent - a.discountPercent || b.savings - a.savings);
}

/* ------------------------------------------------------------------ */
/* Customer Order Identification & Coupon Eligibility                  */
/* ------------------------------------------------------------------ */

const INACTIVE_ORDER_STATUSES = ["cancelled", "returned"] as const;

export function normalizePhoneDigits(raw: string | null | undefined): string {
  if (!raw) return "";
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00") && d.length > 8) d = d.slice(2);
  if (d.length === 9 && (d.startsWith("6") || d.startsWith("2"))) {
    d = `237${d}`;
  }
  return d.length >= 7 ? d : "";
}

function phoneVariants(norm: string): string[] {
  if (!norm) return [];
  const out = new Set<string>([norm]);
  if (norm.startsWith("237") && norm.length === 12) {
    out.add(norm.slice(3));
    out.add(`00${norm}`);
  }
  return Array.from(out);
}

export async function getCustomerOrderStats(identity: {
  userId?: number | null;
  email?: string | null;
  phone?: string | null;
}): Promise<{ orderCount: number; lifetimeSpend: number; hasIdentifier: boolean }> {
  const userIds = new Set<number>();
  const emails = new Set<string>();
  const phones = new Set<string>();

  if (identity.userId && identity.userId > 0) userIds.add(identity.userId);
  const cleanEmail = (identity.email ?? "").trim().toLowerCase();
  if (cleanEmail) emails.add(cleanEmail);
  const cleanPhone = normalizePhoneDigits(identity.phone);
  if (cleanPhone) phones.add(cleanPhone);

  // Include secondary accounts sharing the same email or normalized phone
  const phoneList = Array.from(phones).flatMap(phoneVariants);
  const emailList = Array.from(emails);
  if (emailList.length > 0 || phoneList.length > 0) {
    const uClauses = [];
    if (emailList.length > 0) {
      uClauses.push(inArray(sql`lower(trim(${users.email}))`, emailList));
    }
    if (phoneList.length > 0) {
      uClauses.push(
        inArray(
          sql`regexp_replace(coalesce(${users.phone}, ''), '[^0-9]', '', 'g')`,
          phoneList,
        ),
      );
    }
    const linked = await db
      .select({ id: users.id, email: users.email, phone: users.phone })
      .from(users)
      .where(or(...uClauses));
    for (const u of linked) {
      userIds.add(u.id);
      if (u.email?.trim()) emails.add(u.email.trim().toLowerCase());
      const p = normalizePhoneDigits(u.phone);
      if (p) phones.add(p);
    }
  }

  const finalUids = Array.from(userIds);
  const finalEmails = Array.from(emails);
  const finalPhoneVariants = Array.from(phones).flatMap(phoneVariants);
  const hasIdentifier =
    finalUids.length > 0 || finalEmails.length > 0 || finalPhoneVariants.length > 0;

  if (!hasIdentifier) {
    return { orderCount: 0, lifetimeSpend: 0, hasIdentifier: false };
  }

  const clauses = [];
  if (finalUids.length > 0) clauses.push(inArray(orders.userId, finalUids));
  if (finalEmails.length > 0) {
    clauses.push(inArray(sql`lower(trim(${orders.guestEmail}))`, finalEmails));
  }
  if (finalPhoneVariants.length > 0) {
    clauses.push(
      inArray(
        sql`regexp_replace(coalesce(${orders.guestPhone}, ''), '[^0-9]', '', 'g')`,
        finalPhoneVariants,
      ),
    );
  }

  const [agg] = await db
    .select({
      orderCount: sql<number>`count(*)::int`,
      lifetimeSpend: sql<number>`coalesce(sum(${orders.total}), 0)::int`,
    })
    .from(orders)
    .where(and(notInArray(orders.status, [...INACTIVE_ORDER_STATUSES]), or(...clauses)));

  return {
    orderCount: Number(agg?.orderCount ?? 0),
    lifetimeSpend: Number(agg?.lifetimeSpend ?? 0),
    hasIdentifier: true,
  };
}

export type CouponRow = typeof coupons.$inferSelect;

export type CouponEligibilityResult = {
  valid: boolean;
  reason?: string;
  eligibleSubtotal: number;
  discountAmount: number;
  waivesDelivery: boolean;
};

/**
 * Validates a coupon code against all active Backoffice rules:
 * active flag, expiry timestamp, usage limit, customer email restriction,
 * first-order-only restriction, eligible category slug, and minimum subtotal.
 */
export async function evaluateCouponForCart(params: {
  coupon: CouponRow | null;
  subtotal: number;
  lines?: Array<{ categorySlug?: string | null; unitPrice: number; quantity: number }>;
  user?: { id: number; email: string; phone: string | null } | null;
  email?: string | null;
  phone?: string | null;
  strictIdentity?: boolean;
  now?: Date;
}): Promise<CouponEligibilityResult> {
  const now = params.now ?? new Date();
  const c = params.coupon;
  if (!c || !c.isActive) {
    return { valid: false, reason: "That code is not recognised.", eligibleSubtotal: 0, discountAmount: 0, waivesDelivery: false };
  }
  if (c.expiresAt && new Date(c.expiresAt).getTime() < now.getTime()) {
    return { valid: false, reason: "That code has expired.", eligibleSubtotal: 0, discountAmount: 0, waivesDelivery: false };
  }
  if (c.usageLimit > 0 && c.timesUsed >= c.usageLimit) {
    return { valid: false, reason: "That code has reached its usage limit.", eligibleSubtotal: 0, discountAmount: 0, waivesDelivery: false };
  }

  // Customer-specific email restriction (never usable by another customer)
  const restrictedEmail = (c.customerEmail ?? "").trim().toLowerCase();
  if (restrictedEmail) {
    const candidateEmails = [
      (params.user?.email ?? "").trim().toLowerCase(),
      (params.email ?? "").trim().toLowerCase(),
    ].filter(Boolean);
    if (!candidateEmails.includes(restrictedEmail)) {
      return {
        valid: false,
        reason: "This code is reserved for a specific customer account.",
        eligibleSubtotal: 0,
        discountAmount: 0,
        waivesDelivery: false,
      };
    }
  }

  // First-order restriction across userId, email, and normalized phone
  if (c.firstOrderOnly) {
    const stats = await getCustomerOrderStats({
      userId: params.user?.id ?? null,
      email: params.email || params.user?.email || null,
      phone: params.phone || params.user?.phone || null,
    });
    if (stats.hasIdentifier && stats.orderCount > 0) {
      return {
        valid: false,
        reason: "This code is valid on a customer's first qualifying order only.",
        eligibleSubtotal: 0,
        discountAmount: 0,
        waivesDelivery: false,
      };
    }
    if (!stats.hasIdentifier && params.strictIdentity) {
      return {
        valid: false,
        reason: "Enter your email address or phone number to verify first-order eligibility.",
        eligibleSubtotal: 0,
        discountAmount: 0,
        waivesDelivery: false,
      };
    }
  }

  // Category scope check
  const targetCat = (c.categorySlug ?? "").trim().toLowerCase();
  let eligibleSubtotal = Math.max(0, Math.round(params.subtotal));
  if (targetCat && Array.isArray(params.lines)) {
    eligibleSubtotal = params.lines
      .filter((l) => (l.categorySlug ?? "").trim().toLowerCase() === targetCat)
      .reduce((sum, l) => sum + Math.round(l.unitPrice) * Math.max(0, l.quantity), 0);
    if (eligibleSubtotal <= 0) {
      return {
        valid: false,
        reason: `This code applies to eligible items in the "${targetCat.replace(/-/g, " ")}" category.`,
        eligibleSubtotal: 0,
        discountAmount: 0,
        waivesDelivery: false,
      };
    }
  }

  // Minimum purchase requirement
  const minSub = Math.max(0, Math.round(c.minSubtotal ?? 0));
  if (minSub > 0 && eligibleSubtotal < minSub) {
    const diff = minSub - eligibleSubtotal;
    return {
      valid: false,
      reason: `Minimum qualifying spend of ${formatXAF(minSub)} required (add ${formatXAF(diff)} more).`,
      eligibleSubtotal,
      discountAmount: 0,
      waivesDelivery: false,
    };
  }

  let discountAmount = 0;
  let waivesDelivery = false;
  if (c.type === "percentage") {
    const pct = Math.min(100, Math.max(0, c.value));
    discountAmount = Math.min(eligibleSubtotal, Math.round((eligibleSubtotal * pct) / 100));
  } else if (c.type === "fixed") {
    discountAmount = Math.min(eligibleSubtotal, Math.max(0, c.value));
  } else if (c.type === "free_delivery") {
    waivesDelivery = true;
  }

  return {
    valid: true,
    eligibleSubtotal,
    discountAmount,
    waivesDelivery,
  };
}

export type PublicCouponCard = {
  id: number;
  code: string;
  title: string;
  categoryLabel: string;
  description: string;
  type: "percentage" | "fixed" | "free_delivery";
  value: number;
  valueHeadline: string;
  minSubtotal: number;
  categorySlug: string;
  categoryName: string | null;
  shopHref: string;
  expiresAt: string | null;
  usageLimit: number;
  timesUsed: number;
  remainingUses: number | null;
  firstOrderOnly: boolean;
  isPersonalReward: boolean;
  conditions: string[];
};

function deriveCouponCategoryLabel(c: CouponRow, fr: boolean): string {
  if (c.customerEmail?.trim() || c.customerEligibility === "specific") {
    return fr ? "Récompense personnelle" : "Personal Reward";
  }
  if (c.type === "first_order" || c.firstOrderOnly || c.customerEligibility === "first_order") {
    return fr ? "Première commande" : "First Purchase";
  }
  if (/WELCOME|BIENVENUE/i.test(c.code)) return fr ? "Offre de bienvenue" : "Welcome Discount";
  if (/SEASON|SAISON|NOEL|EID|SUMMER|WINTER/i.test(c.code)) {
    return fr ? "Offre saisonnière" : "Seasonal Offer";
  }
  if (c.type === "free_delivery") return fr ? "Livraison offerte" : "Free Delivery";
  if (c.minSubtotal > 0 || c.minQuantity > 0) return fr ? "Achat minimum" : "Minimum Purchase";
  if (resolveEffectiveMode(c) === "fixed") return fr ? "Remise fixe" : "Fixed Amount";
  return fr ? "Remise en pourcentage" : "Percentage Discount";
}

function deriveCouponTitle(c: CouponRow, fr: boolean): string {
  if (c.title?.trim()) return c.title.trim();
  if (c.name?.trim() && c.name.trim().toUpperCase() !== c.code.trim().toUpperCase()) {
    return c.name.trim();
  }
  if (c.customerEmail?.trim() || c.customerEligibility === "specific") {
    return fr ? "PRIVILÈGE MEMBRE" : "MEMBER EXCLUSIVE";
  }
  if (
    c.type === "first_order" ||
    c.firstOrderOnly ||
    c.customerEligibility === "first_order" ||
    /WELCOME|BIENVENUE/i.test(c.code)
  ) {
    return fr ? "OFFRE DE BIENVENUE" : "WELCOME OFFER";
  }
  if (c.type === "free_delivery") return fr ? "LIVRAISON COMPLIMENTAIRE" : "COMPLIMENTARY DELIVERY";
  if (/SEASON/i.test(c.code)) return fr ? "OFFRE DE SAISON" : "SEASONAL OFFER";
  return fr ? "OFFRE PRIVILÈGE" : "EXCLUSIVE OFFER";
}

/**
 * Returns ONLY active, currently scheduled, non-expired, non-exhausted manual
 * coupons visible to the current visitor — powered directly by the unified
 * discounts engine lifecycle & eligibility rules.
 * STRICT PRIVACY: Draft, scheduled, expired, disabled, unlisted (`isPublic === false`),
 * and customer-restricted codes are NEVER exposed to anonymous or unauthorized users.
 */
export async function listVisibleCoupons(params: {
  user: SessionUser | null;
  locale?: Locale;
  now?: Date;
}): Promise<PublicCouponCard[]> {
  const now = params.now ?? new Date();
  const locale = params.locale ?? "en";
  const fr = locale === "fr";

  const [rows, catRows, colRows] = await Promise.all([
    db.select().from(coupons).where(eq(coupons.isActive, true)).orderBy(asc(coupons.id)),
    db.select().from(categories),
    db.select().from(collections),
  ]);

  const catNameBySlug = new Map<string, string>();
  const catById = new Map<number, { slug: string; name: string }>();
  for (const cat of catRows) {
    const localized = pick(locale, cat.name, cat.nameFr);
    catNameBySlug.set(cat.slug.toLowerCase(), localized);
    catById.set(cat.id, { slug: cat.slug.toLowerCase(), name: localized });
  }
  const colById = new Map<number, { slug: string; name: string }>();
  for (const col of colRows) {
    colById.set(col.id, { slug: col.slug.toLowerCase(), name: pick(locale, col.name, col.nameFr) });
  }

  const history = params.user
    ? await resolveCustomerHistory(
        { userId: params.user.id, email: params.user.email, phone: params.user.phone },
        rows.map((r) => r.id),
      )
    : null;

  const visible: PublicCouponCard[] = [];
  for (const c of rows) {
    // 1. Automatic cart discounts do not require entering a coupon code
    if (c.isAutomatic || c.type === "automatic") continue;
    // 2. Enforce real-time lifecycle status (hides draft, scheduled, expired, disabled)
    if (computeCouponLifecycleStatus(c, now) !== "active") continue;
    // 3. Hide exhausted promotions
    if (c.usageLimit > 0 && c.timesUsed >= c.usageLimit) continue;

    // 4. Enforce private & customer-specific authorization
    const targetEmail = (c.customerEmail ?? "").trim().toLowerCase();
    const specificIds = toNumArray(c.eligibleCustomerIds);
    const isSpecificAccount = Boolean(targetEmail) || c.customerEligibility === "specific";

    if (isSpecificAccount) {
      if (!history) continue;
      const emailOk = Boolean(targetEmail && history.linkedEmails.includes(targetEmail));
      const idOk = history.linkedUserIds.some((uid) => specificIds.includes(uid));
      if (!emailOk && !idOk) continue;
    } else if (!c.isPublic) {
      continue;
    }

    const isFirstOrder =
      c.type === "first_order" || c.firstOrderOnly || c.customerEligibility === "first_order";

    if (history) {
      if (isFirstOrder && history.priorOrderCount > 0) continue;
      if (c.customerEligibility === "returning" && history.priorOrderCount === 0) continue;
      const perCustCap = isFirstOrder ? 1 : Math.max(0, c.perCustomerLimit ?? 0);
      if (perCustCap > 0 && (history.redemptionsByCouponId.get(c.id) ?? 0) >= perCustCap) {
        continue;
      }
    } else {
      if (c.customerEligibility === "returning") continue;
    }

    const effMode = resolveEffectiveMode(c);
    const type: "percentage" | "fixed" | "free_delivery" =
      effMode === "fixed"
        ? "fixed"
        : effMode === "free_shipping"
          ? "free_delivery"
          : "percentage";
    const numVal = parseDiscountNumber(c.discountValue, c.value);

    const valueHeadline =
      type === "percentage"
        ? fr
          ? `−${formatDecimalValue(numVal)}%`
          : `SAVE ${formatDecimalValue(numVal)}%`
        : type === "fixed"
          ? fr
            ? `−${formatXAF(numVal)}`
            : `SAVE ${formatXAF(numVal)}`
          : fr
            ? "LIVRAISON OFFERTE"
            : "FREE DELIVERY";

    const eligCatIds = toNumArray(c.eligibleCategoryIds);
    const eligColIds = toNumArray(c.eligibleCollectionIds);
    let catSlug = (c.categorySlug ?? "").trim().toLowerCase();
    let categoryName = catSlug ? catNameBySlug.get(catSlug) ?? catSlug : null;
    let shopHref = catSlug ? `/shop?category=${encodeURIComponent(catSlug)}` : "/shop";

    if (c.appliesTo === "categories" && eligCatIds.length > 0) {
      const firstCat = catById.get(eligCatIds[0]);
      if (firstCat) {
        catSlug = firstCat.slug;
        categoryName = eligCatIds
          .map((id) => catById.get(id)?.name)
          .filter(Boolean)
          .join(", ");
        shopHref = `/shop?category=${encodeURIComponent(firstCat.slug)}`;
      }
    } else if (c.appliesTo === "collections" && eligColIds.length > 0) {
      const firstCol = colById.get(eligColIds[0]);
      if (firstCol) {
        categoryName = eligColIds
          .map((id) => colById.get(id)?.name)
          .filter(Boolean)
          .join(", ");
        shopHref = `/collections/${encodeURIComponent(firstCol.slug)}`;
      }
    }

    const conditions: string[] = [];
    if (isFirstOrder) {
      conditions.push(fr ? "Première commande uniquement" : "Valid on first qualifying purchase only");
    }
    if (c.minSubtotal > 0) {
      conditions.push(
        fr
          ? `Achat minimum de ${formatXAF(c.minSubtotal)}`
          : `Minimum order of ${formatXAF(c.minSubtotal)}`,
      );
    }
    if (c.minQuantity > 0) {
      conditions.push(
        fr ? `Minimum ${c.minQuantity} articles` : `Minimum ${c.minQuantity} qualifying items`,
      );
    }
    if (c.maxDiscount && c.maxDiscount > 0 && type === "percentage") {
      conditions.push(
        fr ? `Plafond : ${formatXAF(c.maxDiscount)}` : `Max discount ${formatXAF(c.maxDiscount)}`,
      );
    }
    if (categoryName) {
      conditions.push(fr ? `Éligible : ${categoryName}` : `Eligible: ${categoryName}`);
    } else {
      conditions.push(fr ? "Valable sur toute la boutique" : "Valid on all published pieces");
    }
    if (c.usageLimit > 0) {
      const rem = Math.max(0, c.usageLimit - c.timesUsed);
      conditions.push(
        fr
          ? `${rem} utilisation${rem > 1 ? "s" : ""} restante${rem > 1 ? "s" : ""}`
          : `${rem} of ${c.usageLimit} redemptions remaining`,
      );
    }
    if (isSpecificAccount) {
      conditions.push(fr ? "Réservé à votre compte" : "Reserved exclusively for your account");
    }

    const fallbackDesc =
      type === "percentage"
        ? fr
          ? `Profitez de ${formatDecimalValue(numVal)}% de remise sur votre commande éligible.`
          : `Enjoy ${formatDecimalValue(numVal)}% off your eligible OSSZ Collection order.`
        : type === "fixed"
          ? fr
            ? `Bénéficiez de ${formatXAF(numVal)} de réduction sur votre commande éligible.`
            : `Take ${formatXAF(numVal)} off your eligible OSSZ Collection order.`
          : fr
            ? "Frais de livraison offerts à la commande."
            : "Complimentary delivery applied directly at checkout.";

    visible.push({
      id: c.id,
      code: c.code,
      title: deriveCouponTitle(c, fr),
      categoryLabel: deriveCouponCategoryLabel(c, fr),
      description: c.description?.trim() || fallbackDesc,
      type,
      value: numVal,
      valueHeadline,
      minSubtotal: Math.max(0, c.minSubtotal ?? 0),
      categorySlug: catSlug,
      categoryName,
      shopHref,
      expiresAt: c.expiresAt ? new Date(c.expiresAt).toISOString() : null,
      usageLimit: c.usageLimit,
      timesUsed: c.timesUsed,
      remainingUses: c.usageLimit > 0 ? Math.max(0, c.usageLimit - c.timesUsed) : null,
      firstOrderOnly: isFirstOrder,
      isPersonalReward: isSpecificAccount,
      conditions,
    });
  }

  // Personal rewards first for authenticated users
  return visible.sort((a, b) => Number(b.isPersonalReward) - Number(a.isPersonalReward));
}

/* ------------------------------------------------------------------ */
/* Loyalty Program Configuration & Ledger (Zero Invented Numbers)      */
/* ------------------------------------------------------------------ */

export type LoyaltyBenefitKey =
  | "exclusive_discounts"
  | "birthday_rewards"
  | "shopping_privileges"
  | "redemption_offers"
  | "early_access"
  | "personalized_offers";

export type LoyaltyBenefitConfig = {
  key: LoyaltyBenefitKey;
  title: string;
  description: string;
  active: boolean;
};

export type LoyaltyTierConfig = {
  name: string;
  minPoints: number;
  note: string;
};

export const LOYALTY_BENEFIT_TEMPLATES: ReadonlyArray<{
  key: LoyaltyBenefitKey;
  defaultTitle: string;
  defaultTitleFr: string;
  placeholder: string;
}> = [
  {
    key: "exclusive_discounts",
    defaultTitle: "Exclusive member discounts",
    defaultTitleFr: "Remises exclusives membres",
    placeholder: "Member-only promotional codes and seasonal privileges.",
  },
  {
    key: "birthday_rewards",
    defaultTitle: "Birthday rewards",
    defaultTitleFr: "Avantages anniversaire",
    placeholder: "A tailored birthday gesture from our Douala atelier.",
  },
  {
    key: "shopping_privileges",
    defaultTitle: "Special shopping privileges",
    defaultTitleFr: "Privilèges shopping",
    placeholder: "Priority booking for private styling sessions and fittings.",
  },
  {
    key: "redemption_offers",
    defaultTitle: "Loyalty redemption offers",
    defaultTitleFr: "Offres d'échange fidélité",
    placeholder: "Redeem accumulated points on eligible OSSZ pieces.",
  },
  {
    key: "early_access",
    defaultTitle: "Early access to promotions",
    defaultTitleFr: "Accès anticipé aux promotions",
    placeholder: "Preview new capsules and limited offers before public launch.",
  },
  {
    key: "personalized_offers",
    defaultTitle: "Personalized offers",
    defaultTitleFr: "Offres personnalisées",
    placeholder: "Private rewards curated around your wardrobe preferences.",
  },
];

export type LoyaltyConfig = {
  enabled: boolean;
  programName: string;
  pointsPerUnit: number;
  spendUnitXaf: number;
  pointValueXaf: number;
  minRedeemPoints: number;
  awardOn: "delivered" | "paid" | "placed";
  eligibilityNote: string;
  redemptionNote: string;
  tiers: LoyaltyTierConfig[];
  benefits: LoyaltyBenefitConfig[];
  activeBenefits: LoyaltyBenefitConfig[];
};

export function parseLoyaltyConfig(settings: Record<string, string>): LoyaltyConfig {
  const enabled = settings.loyalty_enabled === "true";
  const programName = (settings.loyalty_program_name ?? "").trim() || "OSSZ Rewards";
  const pointsPerUnit = Math.max(0, Math.trunc(Number(settings.loyalty_points_per_unit ?? 0) || 0));
  const spendUnitXaf = Math.max(0, Math.trunc(Number(settings.loyalty_spend_unit_xaf ?? 0) || 0));
  const pointValueXaf = Math.max(0, Math.trunc(Number(settings.loyalty_point_value_xaf ?? 0) || 0));
  const minRedeemPoints = Math.max(0, Math.trunc(Number(settings.loyalty_min_redeem_points ?? 0) || 0));
  const rawAwardOn = (settings.loyalty_award_on ?? "delivered").trim();
  const awardOn: "delivered" | "paid" | "placed" =
    rawAwardOn === "paid" || rawAwardOn === "placed" ? rawAwardOn : "delivered";
  const eligibilityNote = (settings.loyalty_eligibility_note ?? "").trim();
  const redemptionNote = (settings.loyalty_redemption_note ?? "").trim();

  let tiers: LoyaltyTierConfig[] = [];
  if (settings.loyalty_tiers_json) {
    try {
      const parsed = JSON.parse(settings.loyalty_tiers_json);
      if (Array.isArray(parsed)) {
        tiers = parsed
          .filter((t) => t && typeof t === "object" && String((t as Record<string, unknown>).name ?? "").trim())
          .map((t) => {
            const obj = t as Record<string, unknown>;
            return {
              name: String(obj.name).trim().slice(0, 60),
              minPoints: Math.max(0, Math.trunc(Number(obj.minPoints ?? 0) || 0)),
              note: String(obj.note ?? "").trim().slice(0, 180),
            };
          })
          .sort((a, b) => a.minPoints - b.minPoints);
      }
    } catch {
      tiers = [];
    }
  }

  let storedBenefitsMap = new Map<string, LoyaltyBenefitConfig>();
  if (settings.loyalty_benefits_json) {
    try {
      const parsed = JSON.parse(settings.loyalty_benefits_json);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const obj = item as Record<string, unknown>;
          const key = String(obj.key ?? "") as LoyaltyBenefitKey;
          if (!LOYALTY_BENEFIT_TEMPLATES.some((tpl) => tpl.key === key)) continue;
          storedBenefitsMap.set(key, {
            key,
            title: String(obj.title ?? "").trim().slice(0, 80),
            description: String(obj.description ?? "").trim().slice(0, 220),
            active: Boolean(obj.active),
          });
        }
      }
    } catch {
      storedBenefitsMap = new Map();
    }
  }

  const benefits: LoyaltyBenefitConfig[] = LOYALTY_BENEFIT_TEMPLATES.map((tpl) => {
    const existing = storedBenefitsMap.get(tpl.key);
    return {
      key: tpl.key,
      title: existing?.title || tpl.defaultTitle,
      description: existing?.description || "",
      active: Boolean(existing?.active),
    };
  });

  // Only show benefits that OSSZ has explicitly activated in the Backoffice
  const activeBenefits = enabled ? benefits.filter((b) => b.active) : [];

  return {
    enabled,
    programName,
    pointsPerUnit,
    spendUnitXaf,
    pointValueXaf,
    minRedeemPoints,
    awardOn,
    eligibilityNote,
    redemptionNote,
    tiers,
    benefits,
    activeBenefits,
  };
}

export type CustomerLoyaltySummary = {
  availablePoints: number;
  lifetimeEarned: number;
  lifetimeRedeemed: number;
  orderCount: number;
  lifetimeSpend: number;
  currentTier: LoyaltyTierConfig | null;
  nextTier: LoyaltyTierConfig | null;
  pointsToNextTier: number;
  redeemableValueXaf: number | null;
  canRedeemNow: boolean;
  recentActivity: Array<{
    id: number;
    points: number;
    type: string;
    description: string;
    orderId: number | null;
    createdAt: string;
  }>;
};

/**
 * Loads personalized loyalty balance & activity strictly for an authenticated user.
 * Never invents points or monetary values.
 */
export async function getCustomerLoyaltySummary(
  user: SessionUser,
  config: LoyaltyConfig,
): Promise<CustomerLoyaltySummary> {
  const [txRows, orderStats] = await Promise.all([
    db
      .select()
      .from(loyaltyTransactions)
      .where(eq(loyaltyTransactions.userId, user.id))
      .orderBy(desc(loyaltyTransactions.createdAt))
      .limit(20),
    getCustomerOrderStats({
      userId: user.id,
      email: user.email,
      phone: user.phone,
    }),
  ]);

  const [totals] = await db
    .select({
      balance: sql<number>`coalesce(sum(${loyaltyTransactions.points}), 0)::int`,
      earned: sql<number>`coalesce(sum(case when ${loyaltyTransactions.points} > 0 then ${loyaltyTransactions.points} else 0 end), 0)::int`,
      redeemed: sql<number>`coalesce(sum(case when ${loyaltyTransactions.points} < 0 then abs(${loyaltyTransactions.points}) else 0 end), 0)::int`,
    })
    .from(loyaltyTransactions)
    .where(eq(loyaltyTransactions.userId, user.id));

  const availablePoints = Math.max(0, Number(totals?.balance ?? 0));
  const lifetimeEarned = Math.max(0, Number(totals?.earned ?? 0));
  const lifetimeRedeemed = Math.max(0, Number(totals?.redeemed ?? 0));

  let currentTier: LoyaltyTierConfig | null = null;
  let nextTier: LoyaltyTierConfig | null = null;
  if (config.enabled && config.tiers.length > 0) {
    for (const tier of config.tiers) {
      if (lifetimeEarned >= tier.minPoints) {
        currentTier = tier;
      } else if (!nextTier) {
        nextTier = tier;
      }
    }
  }

  const pointsToNextTier = nextTier ? Math.max(0, nextTier.minPoints - lifetimeEarned) : 0;
  const redeemableValueXaf =
    config.enabled && config.pointValueXaf > 0
      ? availablePoints * config.pointValueXaf
      : null;
  const canRedeemNow =
    config.enabled &&
    availablePoints > 0 &&
    (config.minRedeemPoints === 0 || availablePoints >= config.minRedeemPoints);

  return {
    availablePoints,
    lifetimeEarned,
    lifetimeRedeemed,
    orderCount: orderStats.orderCount,
    lifetimeSpend: orderStats.lifetimeSpend,
    currentTier,
    nextTier,
    pointsToNextTier,
    redeemableValueXaf,
    canRedeemNow,
    recentActivity: txRows.map((tx) => ({
      id: tx.id,
      points: tx.points,
      type: tx.type,
      description: tx.description,
      orderId: tx.orderId,
      createdAt: new Date(tx.createdAt).toISOString(),
    })),
  };
}

/**
 * Automatically credits loyalty points for an order ONLY when the Backoffice
 * loyalty program is enabled with a configured earning ratio (> 0) and matching
 * trigger (`delivered` | `paid` | `placed`). Idempotent via unique (order_id, type).
 */
export async function awardLoyaltyPointsForOrder(
  orderId: number,
  trigger: "delivered" | "paid" | "placed",
  settings: Record<string, string>,
): Promise<number> {
  const config = parseLoyaltyConfig(settings);
  if (!config.enabled || config.awardOn !== trigger) return 0;
  if (config.pointsPerUnit <= 0 || config.spendUnitXaf <= 0) return 0;

  const order = (await db.select().from(orders).where(eq(orders.id, orderId)).limit(1))[0];
  if (!order || order.status === "cancelled" || order.status === "returned") return 0;

  let targetUserId = order.userId;
  if (!targetUserId && order.guestEmail?.trim()) {
    const matched = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(trim(${users.email}))`, order.guestEmail.trim().toLowerCase()))
        .limit(1)
    )[0];
    targetUserId = matched?.id ?? null;
  }
  if (!targetUserId) return 0;

  const netProductSpend = Math.max(0, order.subtotal - order.discount);
  const earned = Math.floor(netProductSpend / config.spendUnitXaf) * config.pointsPerUnit;
  if (earned <= 0) return 0;

  const inserted = await db
    .insert(loyaltyTransactions)
    .values({
      userId: targetUserId,
      orderId: order.id,
      points: earned,
      type: "earn",
      description: `Points earned from order ${order.orderNumber}`,
    })
    .onConflictDoNothing({
      target: [loyaltyTransactions.orderId, loyaltyTransactions.type],
    })
    .returning({ id: loyaltyTransactions.id });

  return inserted.length > 0 ? earned : 0;
}

/* ------------------------------------------------------------------ */
/* Active Campaigns & Announcements (Reusing home_blocks & collections) */
/* ------------------------------------------------------------------ */

export type CampaignAnnouncementItem = {
  id: string;
  source: "announcement" | "banner" | "collection";
  eyebrow: string;
  title: string;
  description: string;
  imageUrl: string;
  ctaLabel: string;
  ctaHref: string;
  startsAt: string | null;
  expiresAt: string | null;
};

/**
 * Retrieves active Backoffice-managed campaign announcements (home_blocks of type
 * `announcement` and `banner` respecting optional `starts_at` / `expires_at` schedules)
 * along with published house collections.
 */
export async function listActiveCampaigns(
  locale: Locale = "en",
  now: Date = new Date(),
): Promise<CampaignAnnouncementItem[]> {
  const fr = locale === "fr";
  const [blocks, colRows] = await Promise.all([
    db
      .select()
      .from(homeBlocks)
      .where(eq(homeBlocks.isPublished, true))
      .orderBy(asc(homeBlocks.sortOrder), desc(homeBlocks.id)),
    db
      .select()
      .from(collections)
      .where(eq(collections.isPublished, true))
      .orderBy(desc(collections.isFeatured), asc(collections.id))
      .limit(4),
  ]);

  const nowMs = now.getTime();
  const scheduledBlocks = blocks.filter((b) => {
    if (b.type !== "announcement" && b.type !== "banner" && b.type !== "editorial") {
      return false;
    }
    if (!b.heading?.trim() && !b.headingFr?.trim()) return false;
    const starts = b.startsAt ? new Date(b.startsAt).getTime() : null;
    const ends = b.expiresAt ? new Date(b.expiresAt).getTime() : null;
    if (starts !== null && !Number.isNaN(starts) && starts > nowMs) return false;
    if (ends !== null && !Number.isNaN(ends) && ends <= nowMs) return false;
    return true;
  });

  // Put explicit `announcement` blocks first, then `banner`/`editorial`
  scheduledBlocks.sort((a, b) => {
    if (a.type === "announcement" && b.type !== "announcement") return -1;
    if (b.type === "announcement" && a.type !== "announcement") return 1;
    return a.sortOrder - b.sortOrder;
  });

  const items: CampaignAnnouncementItem[] = scheduledBlocks.map((b) => ({
    id: `block-${b.id}`,
    source: b.type === "announcement" ? "announcement" : "banner",
    eyebrow:
      pick(locale, b.eyebrow, b.eyebrowFr) ||
      (b.type === "announcement"
        ? fr
          ? "Campagne OSSZ"
          : "Campaign Announcement"
        : fr
          ? "À la une"
          : "Featured Campaign"),
    title: pick(locale, b.heading, b.headingFr),
    description: pick(locale, b.body, b.bodyFr),
    imageUrl: b.imageUrl || "",
    ctaLabel: pick(locale, b.ctaLabel, b.ctaLabelFr) || (fr ? "Découvrir" : "Explore"),
    ctaHref: b.ctaHref || "/shop",
    startsAt: b.startsAt ? new Date(b.startsAt).toISOString() : null,
    expiresAt: b.expiresAt ? new Date(b.expiresAt).toISOString() : null,
  }));

  // Complement with published seasonal collections from the catalogue
  for (const col of colRows) {
    const href = `/collections/${col.slug}`;
    if (items.some((i) => i.ctaHref === href)) continue;
    items.push({
      id: `col-${col.id}`,
      source: "collection",
      eyebrow:
        pick(locale, col.season, col.seasonFr) ||
        (fr ? "Collection exclusive" : "Exclusive Collection"),
      title: pick(locale, col.name, col.nameFr),
      description: pick(locale, col.description, col.descriptionFr),
      imageUrl: col.coverImage || "",
      ctaLabel: fr ? "Voir la collection" : "View collection",
      ctaHref: href,
      startsAt: null,
      expiresAt: null,
    });
  }

  return items.slice(0, 6);
}
