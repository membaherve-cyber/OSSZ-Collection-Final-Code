import { and, desc, eq, gte, inArray, lte, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  couponAttempts,
  couponRedemptions,
  coupons,
  orders,
  users,
  type AppliedPromotionSnapshot,
  type DiscountTier,
} from "@/db/schema";
import {
  calculateFixedAmount,
  calculatePercentageAmount,
  computeCouponLifecycleStatus,
  formatDecimalValue,
  normalizeCouponCode,
  parseDiscountNumber,
  type AppliesToScope,
  type AutomaticPromoHint,
  type BannerPlacement,
  type CouponAnalyticsDashboard,
  type CouponEffectiveStatus,
  type CouponPerformance,
  type CouponRedemptionRow,
  type CouponStoredStatus,
  type CouponType,
  type CouponValidationReasonCode,
  type CustomerEligibility,
  type CustomerIdentityInput,
  type DiscountEvaluationResult,
  type DiscountMode,
  type EvaluatableCartLine,
  type RedemptionStatus,
  type RejectedCouponInfo,
  type SerializedCoupon,
  type SkippedPromotionInfo,
} from "@/lib/discount-types";
import { formatXAF } from "@/lib/utils";

export type CouponRow = typeof coupons.$inferSelect;
export type DbOrTx = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;

const INACTIVE_ORDER_STATUSES = ["cancelled", "returned"] as const;
const ACTIVE_REDEMPTION_STATUSES: RedemptionStatus[] = ["reserved", "redeemed"];

export class CouponRedemptionConflictError extends Error {
  public readonly reasonCode: CouponValidationReasonCode;
  constructor(message: string, reasonCode: CouponValidationReasonCode = "limit_reached") {
    super(message);
    this.name = "CouponRedemptionConflictError";
    this.reasonCode = reasonCode;
  }
}

/* ------------------------------------------------------------------ */
/* Customer identity normalization, matching & conflict detection      */
/* ------------------------------------------------------------------ */

export function normalizeEmail(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().toLowerCase().slice(0, 160);
}

/**
 * Normalizes phone numbers (including Cameroon local 9-digit formats like
 * 694 06 82 19 -> 237694068219) so formatting or country-code variations cannot
 * bypass first-order or per-customer redemption limits.
 */
export function normalizePhone(raw: string | null | undefined): string {
  if (!raw) return "";
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00") && digits.length > 8) {
    digits = digits.slice(2);
  }
  if (digits.length === 9 && (digits.startsWith("6") || digits.startsWith("2"))) {
    digits = `237${digits}`;
  }
  return digits.length >= 7 ? digits : "";
}

function phoneVariantsForMatch(normalized: string): string[] {
  if (!normalized) return [];
  const out = new Set<string>([normalized]);
  if (normalized.startsWith("237") && normalized.length === 12) {
    out.add(normalized.slice(3));
    out.add(`00${normalized}`);
  }
  return Array.from(out);
}

export type ResolvedCustomerHistory = {
  hasAnyIdentifier: boolean;
  primaryUserId: number | null;
  primaryEmail: string;
  primaryPhone: string;
  linkedUserIds: number[];
  linkedEmails: string[];
  linkedPhones: string[];
  /**
   * Completed qualifying orders ONLY — pending, cancelled, returned, refunded,
   * and failed payment orders do NOT count as completed purchases (§4).
   */
  priorOrderCount: number;
  /** Total non-cancelled, non-returned orders (for lifetime stats display). */
  allActiveOrderCount: number;
  lifetimeSpend: number;
  /** True when supplied email/phone belongs to a conflicting registered user account. */
  identityConflict: boolean;
  /** Active per-coupon redemption count (`status IN ('reserved', 'redeemed')`). */
  redemptionsByCouponId: Map<number, number>;
};

/**
 * Identifies a customer across registered customer ID, email address, and
 * normalized phone number — including secondary accounts sharing the same email
 * or phone — and detects conflicting cross-account identity pairs.
 */
export async function resolveCustomerHistory(
  identity: CustomerIdentityInput | undefined,
  couponIdsToCount: number[],
  executor: DbOrTx = db,
): Promise<ResolvedCustomerHistory> {
  const userIds = new Set<number>();
  const emails = new Set<string>();
  const phones = new Set<string>();

  const primaryUserId =
    identity?.userId && Number.isInteger(identity.userId) && identity.userId > 0
      ? identity.userId
      : null;
  const submittedEmail = normalizeEmail(identity?.email);
  const submittedPhone = normalizePhone(identity?.phone);
  let primaryEmail = submittedEmail;
  let primaryPhone = submittedPhone;

  let primaryUserEmail = "";
  let primaryUserPhone = "";

  if (primaryUserId) {
    userIds.add(primaryUserId);
    const u = (
      await executor.select().from(users).where(eq(users.id, primaryUserId)).limit(1)
    )[0];
    if (u) {
      primaryUserEmail = normalizeEmail(u.email);
      primaryUserPhone = normalizePhone(u.phone);
      if (primaryUserEmail) {
        emails.add(primaryUserEmail);
        if (!primaryEmail) primaryEmail = primaryUserEmail;
      }
      if (primaryUserPhone) {
        phones.add(primaryUserPhone);
        if (!primaryPhone) primaryPhone = primaryUserPhone;
      }
    }
  }
  if (submittedEmail) emails.add(submittedEmail);
  if (submittedPhone) phones.add(submittedPhone);

  // Discover registered accounts matching supplied email or normalized phone
  const phoneCandidates = Array.from(phones).flatMap(phoneVariantsForMatch);
  const emailCandidates = Array.from(emails);

  let identityConflict = false;
  const emailOwnerIds = new Set<number>();
  const phoneOwnerIds = new Set<number>();

  if (emailCandidates.length > 0 || phoneCandidates.length > 0) {
    const userClauses = [];
    if (emailCandidates.length > 0) {
      userClauses.push(inArray(sql`lower(trim(${users.email}))`, emailCandidates));
    }
    if (phoneCandidates.length > 0) {
      userClauses.push(
        inArray(
          sql`regexp_replace(coalesce(${users.phone}, ''), '[^0-9]', '', 'g')`,
          phoneCandidates,
        ),
      );
    }
    if (userClauses.length > 0) {
      const linked = await executor
        .select({ id: users.id, email: users.email, phone: users.phone })
        .from(users)
        .where(or(...userClauses));
      for (const row of linked) {
        const le = normalizeEmail(row.email);
        const lp = normalizePhone(row.phone);
        if (submittedEmail && le === submittedEmail) emailOwnerIds.add(row.id);
        if (submittedPhone && lp === submittedPhone) phoneOwnerIds.add(row.id);
        userIds.add(row.id);
        if (le) emails.add(le);
        if (lp) phones.add(lp);
      }
    }
  }

  // Flag identity conflict when:
  // 1) A signed-in user enters an email or phone owned by a DIFFERENT registered account.
  if (primaryUserId) {
    const emailConflict = Array.from(emailOwnerIds).some((id) => id !== primaryUserId);
    const phoneConflict = Array.from(phoneOwnerIds).some((id) => id !== primaryUserId);
    // Only flag conflict when customer explicitly supplied a differing email/phone owned by someone else
    if (
      (emailConflict && submittedEmail && submittedEmail !== primaryUserEmail) ||
      (phoneConflict && submittedPhone && submittedPhone !== primaryUserPhone)
    ) {
      identityConflict = true;
    }
  } else if (emailOwnerIds.size > 0 && phoneOwnerIds.size > 0) {
    // 2) Guest checkout supplies an email registered to User A and a phone registered to User B
    const overlap = Array.from(emailOwnerIds).some((id) => phoneOwnerIds.has(id));
    if (!overlap) {
      identityConflict = true;
    }
  }

  const finalUserIds = Array.from(userIds);
  const finalEmails = Array.from(emails);
  const finalPhones = Array.from(phones);
  const allPhoneVariants = finalPhones.flatMap(phoneVariantsForMatch);
  const hasAnyIdentifier =
    finalUserIds.length > 0 || finalEmails.length > 0 || finalPhones.length > 0;

  let priorOrderCount = 0;
  let allActiveOrderCount = 0;
  let lifetimeSpend = 0;
  const redemptionsByCouponId = new Map<number, number>();

  if (hasAnyIdentifier) {
    const orderIdentityClauses = [];
    if (finalUserIds.length > 0) {
      orderIdentityClauses.push(inArray(orders.userId, finalUserIds));
    }
    if (finalEmails.length > 0) {
      orderIdentityClauses.push(inArray(sql`lower(trim(${orders.guestEmail}))`, finalEmails));
    }
    if (allPhoneVariants.length > 0) {
      orderIdentityClauses.push(
        inArray(
          sql`regexp_replace(coalesce(${orders.guestPhone}, ''), '[^0-9]', '', 'g')`,
          allPhoneVariants,
        ),
      );
    }

    if (orderIdentityClauses.length > 0) {
      // Completed qualifying orders: exclude cancelled, returned, failed, refunded, and unverified pending orders
      const [agg] = await executor
        .select({
          completed: sql<number>`count(*) filter (
            where ${orders.status} not in ('cancelled', 'returned')
              and ${orders.paymentStatus} not in ('failed', 'refunded')
              and (${orders.paymentStatus} = 'paid' or ${orders.status} in ('delivered', 'completed'))
          )::int`,
          active: sql<number>`count(*) filter (
            where ${orders.status} not in ('cancelled', 'returned')
              and ${orders.paymentStatus} <> 'failed'
          )::int`,
          spend: sql<number>`coalesce(sum(${orders.total}) filter (
            where ${orders.status} not in ('cancelled', 'returned')
              and ${orders.paymentStatus} <> 'failed'
          ), 0)::int`,
        })
        .from(orders)
        .where(or(...orderIdentityClauses));

      priorOrderCount = Number(agg?.completed ?? 0);
      allActiveOrderCount = Number(agg?.active ?? 0);
      lifetimeSpend = Number(agg?.spend ?? 0);
    }

    if (couponIdsToCount.length > 0) {
      const redemptionIdentityClauses = [];
      if (finalUserIds.length > 0) {
        redemptionIdentityClauses.push(inArray(couponRedemptions.userId, finalUserIds));
      }
      if (finalEmails.length > 0) {
        redemptionIdentityClauses.push(
          inArray(sql`lower(trim(${couponRedemptions.customerEmail}))`, finalEmails),
        );
      }
      if (allPhoneVariants.length > 0) {
        redemptionIdentityClauses.push(
          inArray(
            sql`regexp_replace(coalesce(${couponRedemptions.customerPhone}, ''), '[^0-9]', '', 'g')`,
            allPhoneVariants,
          ),
        );
      }

      if (redemptionIdentityClauses.length > 0) {
        // Count ONLY reserved or redeemed allocations — released reservations do NOT block reuse
        const rows = await executor
          .select({
            couponId: couponRedemptions.couponId,
            n: sql<number>`count(*)::int`,
          })
          .from(couponRedemptions)
          .where(
            and(
              inArray(couponRedemptions.couponId, couponIdsToCount),
              inArray(couponRedemptions.status, ACTIVE_REDEMPTION_STATUSES),
              or(...redemptionIdentityClauses),
            ),
          )
          .groupBy(couponRedemptions.couponId);

        for (const r of rows) {
          redemptionsByCouponId.set(r.couponId, Number(r.n ?? 0));
        }
      }
    }
  }

  return {
    hasAnyIdentifier,
    primaryUserId,
    primaryEmail,
    primaryPhone,
    linkedUserIds: finalUserIds,
    linkedEmails: finalEmails,
    linkedPhones: finalPhones,
    priorOrderCount,
    allActiveOrderCount,
    lifetimeSpend,
    identityConflict,
    redemptionsByCouponId,
  };
}

/* ------------------------------------------------------------------ */
/* Live allocation count helper (never uses stale cached counters)     */
/* ------------------------------------------------------------------ */

async function getActiveAllocationsByCouponId(
  couponIds: number[],
  executor: DbOrTx = db,
): Promise<Map<number, { reserved: number; redeemed: number }>> {
  const result = new Map<number, { reserved: number; redeemed: number }>();
  if (couponIds.length === 0) return result;
  const rows = await executor
    .select({
      couponId: couponRedemptions.couponId,
      reserved: sql<number>`count(*) filter (where ${couponRedemptions.status} = 'reserved')::int`,
      redeemed: sql<number>`count(*) filter (where ${couponRedemptions.status} = 'redeemed')::int`,
    })
    .from(couponRedemptions)
    .where(
      and(
        inArray(couponRedemptions.couponId, couponIds),
        inArray(couponRedemptions.status, ACTIVE_REDEMPTION_STATUSES),
      ),
    )
    .groupBy(couponRedemptions.couponId);

  for (const r of rows) {
    result.set(r.couponId, {
      reserved: Number(r.reserved ?? 0),
      redeemed: Number(r.redeemed ?? 0),
    });
  }
  return result;
}

function computeTotalUsedAllowance(
  coupon: { timesUsed: number },
  counts: { reserved: number; redeemed: number } | undefined,
): number {
  const reserved = counts?.reserved ?? 0;
  const redeemed = counts?.redeemed ?? 0;
  // Preserve pre-migration timesUsed if higher than tracked redeemed rows
  return Math.max(coupon.timesUsed ?? 0, redeemed) + reserved;
}

/* ------------------------------------------------------------------ */
/* Attempt Logging (§8 Analytics: Applied / Failed / Conflict)         */
/* ------------------------------------------------------------------ */

export async function logCouponAttempt(params: {
  couponId?: number | null;
  attemptedCode: string;
  outcome: "applied" | "failed" | "conflict";
  reasonCode?: CouponValidationReasonCode | "";
  reasonMessage?: string;
  userId?: number | null;
  sessionId?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  cartSubtotal?: number;
}): Promise<void> {
  try {
    await db.insert(couponAttempts).values({
      couponId: params.couponId ?? null,
      attemptedCode: normalizeCouponCode(params.attemptedCode || "").slice(0, 64),
      outcome: params.outcome,
      reasonCode: (params.reasonCode ?? "").slice(0, 60),
      reasonMessage: (params.reasonMessage ?? "").slice(0, 260),
      userId: params.userId && params.userId > 0 ? params.userId : null,
      sessionId: (params.sessionId ?? "").slice(0, 80),
      customerEmail: normalizeEmail(params.customerEmail),
      customerPhone: normalizePhone(params.customerPhone),
      cartSubtotal: Math.max(0, Math.round(params.cartSubtotal ?? 0)),
    });
  } catch {
    // Analytics logging must never interrupt customer checkout
  }
}

/* ------------------------------------------------------------------ */
/* Helpers: eligibility, value modes, tiers & serialization            */
/* ------------------------------------------------------------------ */

export function toNumArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const v of raw) {
    const n = Math.trunc(Number(v));
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function toStrArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((v) => String(v ?? "").trim()).filter(Boolean)));
}

export function toTierArray(raw: unknown): DiscountTier[] {
  if (!Array.isArray(raw)) return [];
  const tiers: DiscountTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const minQty = Math.max(0, Math.trunc(Number(obj.minQty ?? 0) || 0));
    const minSubtotal = Math.max(0, Math.trunc(Number(obj.minSubtotal ?? 0) || 0));
    const mode = obj.mode === "fixed" ? "fixed" : "percentage";
    const rawVal = Number(obj.value ?? 0);
    const value = Number.isFinite(rawVal) && rawVal > 0 ? Math.round(rawVal * 100) / 100 : 0;
    if (value <= 0) continue;
    tiers.push({
      minQty,
      minSubtotal,
      mode,
      value: mode === "percentage" ? Math.min(100, value) : value,
    });
  }
  return tiers.sort((a, b) => a.minQty - b.minQty || a.minSubtotal - b.minSubtotal);
}

export function resolveEffectiveMode(coupon: CouponRow): DiscountMode {
  if (coupon.type === "free_delivery") return "free_shipping";
  if (coupon.type === "percentage") return "percentage";
  if (coupon.type === "fixed") return "fixed";
  if (coupon.discountMode === "fixed") return "fixed";
  if (coupon.discountMode === "tiered" && coupon.type === "automatic") return "tiered";
  return "percentage";
}

function getEligibleLines(
  coupon: CouponRow,
  lines: EvaluatableCartLine[],
): {
  eligibleLines: EvaluatableCartLine[];
  eligibleSubtotal: number;
  eligibleQty: number;
  lineIndices: number[];
} {
  const scope = (coupon.appliesTo || "all") as AppliesToScope;
  const incProducts = new Set(toNumArray(coupon.eligibleProductIds));
  const incCategories = new Set(toNumArray(coupon.eligibleCategoryIds));
  const incCollections = new Set(toNumArray(coupon.eligibleCollectionIds));
  const incVariants = new Set(toNumArray(coupon.eligibleVariantIds));
  const legacyCatSlug = (coupon.categorySlug ?? "").trim().toLowerCase();

  const excProducts = new Set(toNumArray(coupon.excludedProductIds));
  const excCategories = new Set(toNumArray(coupon.excludedCategoryIds));
  const excCollections = new Set(toNumArray(coupon.excludedCollectionIds));

  const eligibleLines: EvaluatableCartLine[] = [];
  const lineIndices: number[] = [];
  let eligibleSubtotal = 0;
  let eligibleQty = 0;

  lines.forEach((line, index) => {
    const qty = Math.max(0, Math.trunc(line.quantity));
    const price = Math.max(0, Math.round(line.unitPrice));
    if (qty <= 0) return;

    let included = true;
    if (scope === "products") {
      included = incProducts.has(line.productId);
    } else if (scope === "categories") {
      included =
        (line.categoryId !== null && incCategories.has(line.categoryId)) ||
        (incCategories.size === 0 &&
          Boolean(legacyCatSlug) &&
          (line.categorySlug ?? "").trim().toLowerCase() === legacyCatSlug);
    } else if (scope === "collections") {
      included = line.collectionId !== null && incCollections.has(line.collectionId);
    } else if (scope === "variants") {
      included = incVariants.has(line.variantId);
    } else if (legacyCatSlug) {
      included = (line.categorySlug ?? "").trim().toLowerCase() === legacyCatSlug;
    }
    if (!included) return;

    if (excProducts.has(line.productId)) return;
    if (line.categoryId !== null && excCategories.has(line.categoryId)) return;
    if (line.collectionId !== null && excCollections.has(line.collectionId)) return;

    eligibleLines.push(line);
    lineIndices.push(index);
    eligibleSubtotal += price * qty;
    eligibleQty += qty;
  });

  return { eligibleLines, eligibleSubtotal, eligibleQty, lineIndices };
}

function selectBestTier(
  tiers: DiscountTier[],
  eligibleQty: number,
  eligibleSubtotal: number,
  maxDiscount: number | null,
): { tier: DiscountTier; amount: number } | null {
  let best: { tier: DiscountTier; amount: number } | null = null;
  for (const tier of tiers) {
    if (eligibleQty < tier.minQty) continue;
    if (eligibleSubtotal < tier.minSubtotal) continue;
    let amount =
      tier.mode === "percentage"
        ? calculatePercentageAmount(eligibleSubtotal, tier.value)
        : calculateFixedAmount(eligibleSubtotal, tier.value);
    if (maxDiscount !== null && maxDiscount > 0) {
      amount = Math.min(amount, maxDiscount);
    }
    if (amount > 0 && (!best || amount > best.amount)) {
      best = { tier, amount };
    }
  }
  return best;
}

function computeRawProductDiscountForAmount(
  coupon: CouponRow,
  eligibleSubtotal: number,
  eligibleQty: number,
): { amount: number; label: string; mode: DiscountMode } {
  const mode = resolveEffectiveMode(coupon);
  const displayName = coupon.name?.trim() || coupon.title?.trim() || coupon.code;
  const numericValue = parseDiscountNumber(coupon.discountValue, coupon.value);
  const cap = coupon.maxDiscount !== null && coupon.maxDiscount > 0 ? coupon.maxDiscount : null;

  if (mode === "free_shipping") {
    return { amount: 0, label: `${displayName} (Free shipping)`, mode };
  }

  if (mode === "tiered") {
    const tiers = toTierArray(coupon.tiers);
    const chosen = selectBestTier(tiers, eligibleQty, eligibleSubtotal, cap);
    if (!chosen) return { amount: 0, label: displayName, mode };
    const tierDesc =
      chosen.tier.mode === "percentage"
        ? `${formatDecimalValue(chosen.tier.value)}% off`
        : `${formatXAF(chosen.tier.value)} off`;
    const qualDesc =
      chosen.tier.minQty > 0
        ? `${chosen.tier.minQty}+ items`
        : `${formatXAF(chosen.tier.minSubtotal)}+`;
    return {
      amount: chosen.amount,
      label: `${displayName} (${qualDesc} · ${tierDesc})`,
      mode,
    };
  }

  if (mode === "percentage") {
    let amount = calculatePercentageAmount(eligibleSubtotal, numericValue);
    if (cap !== null) amount = Math.min(amount, cap);
    const pctLabel = `${formatDecimalValue(numericValue)}%`;
    return {
      amount,
      label: coupon.isAutomatic
        ? `${displayName} (${pctLabel} auto)`
        : `${coupon.code} (${pctLabel}${cap !== null && amount === cap ? ", capped" : ""})`,
      mode,
    };
  }

  let amount = calculateFixedAmount(eligibleSubtotal, numericValue);
  if (cap !== null) amount = Math.min(amount, cap);
  return {
    amount,
    label: coupon.isAutomatic
      ? `${displayName} (${formatXAF(numericValue)} auto)`
      : `${coupon.code} (${formatXAF(numericValue)})`,
    mode,
  };
}

function buildAutomaticHint(
  coupon: CouponRow,
  eligibleSubtotal: number,
  eligibleQty: number,
): { gapScore: number; hint: AutomaticPromoHint } | null {
  const displayName = coupon.name?.trim() || coupon.title?.trim() || coupon.code;
  const mode = resolveEffectiveMode(coupon);

  if (mode === "tiered") {
    const tiers = toTierArray(coupon.tiers);
    const nextTier = tiers.find((t) => eligibleQty < t.minQty || eligibleSubtotal < t.minSubtotal);
    if (!nextTier) return null;
    const reward =
      nextTier.mode === "percentage"
        ? `${formatDecimalValue(nextTier.value)}% off`
        : `${formatXAF(nextTier.value)} off`;
    const needQty = Math.max(0, nextTier.minQty - eligibleQty);
    const needSub = Math.max(0, nextTier.minSubtotal - eligibleSubtotal);
    if (needQty > 0 && needQty <= 3 && needSub === 0) {
      return {
        gapScore: needQty / Math.max(1, nextTier.minQty),
        hint: {
          couponId: coupon.id,
          name: displayName,
          message: `Add ${needQty} more qualifying ${needQty === 1 ? "item" : "items"} to unlock ${displayName} (${reward}) automatically.`,
        },
      };
    }
    if (needSub > 0 && eligibleSubtotal > 0 && needSub <= nextTier.minSubtotal * 0.5) {
      return {
        gapScore: needSub / Math.max(1, nextTier.minSubtotal),
        hint: {
          couponId: coupon.id,
          name: displayName,
          message: `Add ${formatXAF(needSub)} in qualifying items to unlock ${displayName} (${reward}) automatically.`,
        },
      };
    }
    return null;
  }

  const numericValue = parseDiscountNumber(coupon.discountValue, coupon.value);
  const reward =
    mode === "percentage"
      ? `${formatDecimalValue(numericValue)}% off`
      : mode === "fixed"
        ? `${formatXAF(numericValue)} off`
        : "free shipping";

  const needQty = coupon.minQuantity > 0 ? Math.max(0, coupon.minQuantity - eligibleQty) : 0;
  const needSub = coupon.minSubtotal > 0 ? Math.max(0, coupon.minSubtotal - eligibleSubtotal) : 0;

  if (needQty > 0 && needQty <= 3 && needSub === 0) {
    return {
      gapScore: needQty / Math.max(1, coupon.minQuantity),
      hint: {
        couponId: coupon.id,
        name: displayName,
        message: `Add ${needQty} more qualifying ${needQty === 1 ? "item" : "items"} to automatically receive ${reward} (${displayName}).`,
      },
    };
  }
  if (needSub > 0 && eligibleSubtotal > 0 && needSub <= coupon.minSubtotal * 0.5) {
    return {
      gapScore: needSub / Math.max(1, coupon.minSubtotal),
      hint: {
        couponId: coupon.id,
        name: displayName,
        message: `Spend ${formatXAF(needSub)} more on qualifying items to automatically receive ${reward} (${displayName}).`,
      },
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Stackable vs non-stackable candidate solver                         */
/* ------------------------------------------------------------------ */

type QualifyingCandidate = {
  coupon: CouponRow;
  isManual: boolean;
  isAutomatic: boolean;
  isStackable: boolean;
  priority: number;
  eligibleSubtotal: number;
  eligibleQty: number;
  lineIndices: number[];
  standaloneProductDiscount: number;
  standaloneShippingDiscount: number;
  standaloneTotalBenefit: number;
  label: string;
  mode: DiscountMode;
  pendingIdentityCheck: boolean;
};

function computeCombinationOutcome(
  chosen: QualifyingCandidate[],
  lines: EvaluatableCartLine[],
  baseDeliveryFee: number,
  thresholdFreeDelivery: boolean,
): {
  snapshots: AppliedPromotionSnapshot[];
  productDiscount: number;
  shippingDiscount: number;
  usedCouponShipping: boolean;
  totalBenefit: number;
  prioritySum: number;
  manualCount: number;
} {
  const ordered = [...chosen].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (a.mode === "free_shipping" && b.mode !== "free_shipping") return 1;
    if (b.mode === "free_shipping" && a.mode !== "free_shipping") return -1;
    if (b.standaloneTotalBenefit !== a.standaloneTotalBenefit) {
      return b.standaloneTotalBenefit - a.standaloneTotalBenefit;
    }
    if (a.isManual !== b.isManual) return a.isManual ? -1 : 1;
    return a.coupon.id - b.coupon.id;
  });

  const remainingLineTotals = lines.map(
    (l) => Math.max(0, Math.round(l.unitPrice)) * Math.max(0, Math.trunc(l.quantity)),
  );
  let remainingShipping = thresholdFreeDelivery ? 0 : Math.max(0, Math.round(baseDeliveryFee));

  const snapshots: AppliedPromotionSnapshot[] = [];
  let totalProductDiscount = 0;
  let totalCouponShippingDiscount = 0;

  for (const cand of ordered) {
    if (cand.mode === "free_shipping") {
      const shipSaved = cand.standaloneShippingDiscount > 0 ? remainingShipping : 0;
      remainingShipping = Math.max(0, remainingShipping - shipSaved);
      totalCouponShippingDiscount += shipSaved;
      snapshots.push({
        couponId: cand.coupon.id,
        code: cand.coupon.code,
        name: cand.coupon.name?.trim() || cand.coupon.title?.trim() || cand.coupon.code,
        type: cand.coupon.type,
        discountMode: cand.mode,
        isAutomatic: cand.isAutomatic,
        isStackable: cand.isStackable,
        eligibleSubtotal: cand.eligibleSubtotal,
        discountAmount: 0,
        shippingDiscount: shipSaved,
        label: cand.label,
      });
      continue;
    }

    const availableForCand = cand.lineIndices.reduce(
      (sum, idx) => sum + remainingLineTotals[idx],
      0,
    );
    if (availableForCand <= 0) continue;

    const computed = computeRawProductDiscountForAmount(
      cand.coupon,
      availableForCand,
      cand.eligibleQty,
    );
    const applied = Math.min(computed.amount, availableForCand);
    if (applied <= 0) continue;

    let leftToAllocate = applied;
    for (let i = 0; i < cand.lineIndices.length; i += 1) {
      const lineIdx = cand.lineIndices[i];
      const lineRem = remainingLineTotals[lineIdx];
      if (lineRem <= 0) continue;
      const share =
        i === cand.lineIndices.length - 1
          ? Math.min(lineRem, leftToAllocate)
          : Math.min(lineRem, Math.floor((lineRem * applied) / availableForCand));
      remainingLineTotals[lineIdx] -= share;
      leftToAllocate -= share;
    }
    for (const lineIdx of cand.lineIndices) {
      if (leftToAllocate <= 0) break;
      const take = Math.min(remainingLineTotals[lineIdx], leftToAllocate);
      remainingLineTotals[lineIdx] -= take;
      leftToAllocate -= take;
    }

    totalProductDiscount += applied;
    snapshots.push({
      couponId: cand.coupon.id,
      code: cand.coupon.code,
      name: cand.coupon.name?.trim() || cand.coupon.title?.trim() || cand.coupon.code,
      type: cand.coupon.type,
      discountMode: computed.mode,
      isAutomatic: cand.isAutomatic,
      isStackable: cand.isStackable,
      eligibleSubtotal: cand.eligibleSubtotal,
      discountAmount: applied,
      shippingDiscount: 0,
      label: computed.label,
    });
  }

  return {
    snapshots,
    productDiscount: totalProductDiscount,
    shippingDiscount: totalCouponShippingDiscount,
    usedCouponShipping: snapshots.some(
      (s) => s.discountMode === "free_shipping" && s.shippingDiscount > 0,
    ),
    totalBenefit: totalProductDiscount + totalCouponShippingDiscount,
    prioritySum: chosen.reduce((s, c) => s + c.priority, 0),
    manualCount: chosen.filter((c) => c.isManual).length,
  };
}

/* ------------------------------------------------------------------ */
/* Main server-side discount evaluation function                       */
/* ------------------------------------------------------------------ */

export type EvaluateCartDiscountsParams = {
  lines: EvaluatableCartLine[];
  couponCodes?: string[];
  customer?: CustomerIdentityInput;
  deliveryMethod?: string | null;
  baseDeliveryFee?: number;
  freeDeliveryThreshold?: number;
  mode?: "cart_preview" | "checkout_strict";
  now?: Date;
  executor?: DbOrTx;
};

/**
 * Authoritative 5-step server-side promotion calculation (never trusts cached limits or client math):
 *   1. Calculate eligible product subtotal.
 *   2. Evaluate qualifying manual & automatic promotions.
 *   3. Calculate applicable product discount (non-stackable by default; best value wins).
 *   4. Apply eligible shipping discounts (without double-counting or adding back).
 *   5. Calculate final non-negative payable amount.
 */
export async function evaluateCartDiscounts(
  params: EvaluateCartDiscountsParams,
): Promise<DiscountEvaluationResult> {
  const executor = params.executor ?? db;
  const now = params.now ?? new Date();
  const mode = params.mode ?? "cart_preview";
  const lines = params.lines ?? [];
  const deliveryMethod = params.deliveryMethod ?? null;
  const rawBaseFee =
    deliveryMethod === "pickup" ? 0 : Math.max(0, Math.round(params.baseDeliveryFee ?? 0));

  const subtotal = lines.reduce(
    (sum, l) => sum + Math.max(0, Math.round(l.unitPrice)) * Math.max(0, Math.trunc(l.quantity)),
    0,
  );
  const totalQuantity = lines.reduce((sum, l) => sum + Math.max(0, Math.trunc(l.quantity)), 0);

  const threshold = Math.max(0, Math.round(params.freeDeliveryThreshold ?? 0));
  const thresholdFreeDelivery =
    deliveryMethod !== "pickup" &&
    deliveryMethod !== "national" &&
    threshold > 0 &&
    subtotal >= threshold &&
    rawBaseFee > 0;

  const requestedCodes: string[] = [];
  const seenReq = new Set<string>();
  for (const raw of params.couponCodes ?? []) {
    const clean = normalizeCouponCode(raw);
    if (clean && !seenReq.has(clean)) {
      seenReq.add(clean);
      requestedCodes.push(clean);
    }
  }

  if (lines.length === 0 || subtotal <= 0) {
    return {
      subtotal: 0,
      discountedSubtotal: 0,
      totalQuantity: 0,
      eligibleSubtotal: 0,
      productDiscount: 0,
      automaticDiscount: 0,
      manualDiscount: 0,
      baseDeliveryFee: rawBaseFee,
      shippingDiscount: 0,
      deliveryFee: rawBaseFee,
      freeDeliveryReason: deliveryMethod === "pickup" ? "pickup" : null,
      total: rawBaseFee,
      appliedPromotions: [],
      appliedCodes: [],
      rejectedCodes: [],
      skippedPromotions: [],
      pendingVerificationCodes: [],
      pendingVerificationNote: null,
      identityConflict: false,
      automaticHint: null,
    };
  }

  const [manualRows, autoRows] = await Promise.all([
    requestedCodes.length > 0
      ? executor.select().from(coupons).where(inArray(coupons.code, requestedCodes))
      : Promise.resolve([] as CouponRow[]),
    executor
      .select()
      .from(coupons)
      .where(
        and(eq(coupons.isAutomatic, true), eq(coupons.isActive, true), eq(coupons.status, "active")),
      ),
  ]);

  const manualByCode = new Map<string, CouponRow>();
  for (const row of manualRows) {
    manualByCode.set(normalizeCouponCode(row.code), row);
  }

  const allCandidateIds = Array.from(
    new Set([...manualRows.map((r) => r.id), ...autoRows.map((r) => r.id)]),
  );

  const needsHistory = [...manualRows, ...autoRows].some(
    (c) =>
      c.type === "first_order" ||
      c.firstOrderOnly ||
      c.customerEligibility === "first_order" ||
      c.customerEligibility === "returning" ||
      c.customerEligibility === "specific" ||
      Boolean(c.customerEmail?.trim()) ||
      c.perCustomerLimit > 0,
  );

  const limitedIds = [...manualRows, ...autoRows]
    .filter((c) => c.usageLimit > 0)
    .map((c) => c.id);

  const [customerHistory, activeAllocations] = await Promise.all([
    needsHistory
      ? resolveCustomerHistory(params.customer, allCandidateIds, executor)
      : Promise.resolve<ResolvedCustomerHistory>({
          hasAnyIdentifier: Boolean(
            params.customer?.userId ||
              normalizeEmail(params.customer?.email) ||
              normalizePhone(params.customer?.phone),
          ),
          primaryUserId: params.customer?.userId ?? null,
          primaryEmail: normalizeEmail(params.customer?.email),
          primaryPhone: normalizePhone(params.customer?.phone),
          linkedUserIds: params.customer?.userId ? [params.customer.userId] : [],
          linkedEmails: normalizeEmail(params.customer?.email)
            ? [normalizeEmail(params.customer?.email)]
            : [],
          linkedPhones: normalizePhone(params.customer?.phone)
            ? [normalizePhone(params.customer?.phone)]
            : [],
          priorOrderCount: 0,
          allActiveOrderCount: 0,
          lifetimeSpend: 0,
          identityConflict: false,
          redemptionsByCouponId: new Map(),
        }),
    getActiveAllocationsByCouponId(limitedIds, executor),
  ]);

  const rejectedCodes: RejectedCouponInfo[] = [];
  const qualifying: QualifyingCandidate[] = [];
  const seenCouponIds = new Set<number>();
  let bestHint: { gapScore: number; hint: AutomaticPromoHint } | null = null;

  const evaluateSingle = (
    coupon: CouponRow,
    isManual: boolean,
  ):
    | { ok: true; candidate: QualifyingCandidate }
    | { ok: false; reasonCode: CouponValidationReasonCode; reason: string; identityConflict?: boolean } => {
    const lifecycle = computeCouponLifecycleStatus(coupon, now);
    if (lifecycle === "draft") {
      return {
        ok: false,
        reasonCode: "not_yet_active",
        reason: "This coupon is not yet active.",
      };
    }
    if (lifecycle === "disabled") {
      return {
        ok: false,
        reasonCode: "unavailable",
        reason: "This coupon is temporarily unavailable.",
      };
    }
    if (lifecycle === "scheduled") {
      const startLabel = coupon.startsAt
        ? new Date(coupon.startsAt).toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : "soon";
      return {
        ok: false,
        reasonCode: "not_yet_active",
        reason: `This coupon is not yet active — it begins on ${startLabel}.`,
      };
    }
    if (lifecycle === "expired") {
      return {
        ok: false,
        reasonCode: "expired",
        reason: "This coupon has expired and can no longer be applied.",
      };
    }

    // Live global limit check including both redeemed & currently reserved orders
    if (coupon.usageLimit > 0) {
      const usedAllowance = computeTotalUsedAllowance(coupon, activeAllocations.get(coupon.id));
      if (usedAllowance >= coupon.usageLimit) {
        return {
          ok: false,
          reasonCode: "limit_reached",
          reason: "This coupon has reached its total redemption limit and is no longer available.",
        };
      }
    }

    const restrictedEmail = normalizeEmail(coupon.customerEmail);
    if (restrictedEmail && !customerHistory.linkedEmails.includes(restrictedEmail)) {
      return {
        ok: false,
        reasonCode: "not_eligible",
        reason: "You are not eligible for this private coupon.",
      };
    }

    const isFirstOrderRule =
      coupon.type === "first_order" ||
      coupon.firstOrderOnly ||
      coupon.customerEligibility === "first_order";
    const eligibility = (coupon.customerEligibility || "all") as CustomerEligibility;
    let pendingIdentityCheck = false;

    if (isFirstOrderRule) {
      // Flag conflicting cross-account identity instead of automatically granting welcome discount (§4)
      if (customerHistory.identityConflict) {
        return {
          ok: false,
          reasonCode: "identity_conflict",
          reason:
            "We could not automatically verify first-order eligibility because the supplied contact details match another account. Please check your details or contact our concierge.",
          identityConflict: true,
        };
      }
      if (customerHistory.hasAnyIdentifier) {
        if (customerHistory.priorOrderCount > 0) {
          return {
            ok: false,
            reasonCode: "not_eligible",
            reason:
              "Exclusively for first-time customers — a previously completed order matches your account, email, or phone number.",
          };
        }
      } else if (mode === "checkout_strict") {
        return {
          ok: false,
          reasonCode: "not_eligible",
          reason:
            "Enter your email address or phone number so we can verify first-order eligibility.",
        };
      } else {
        pendingIdentityCheck = true;
      }
    }

    if (eligibility === "registered") {
      if (!customerHistory.primaryUserId && !params.customer?.isCreatingAccount) {
        return {
          ok: false,
          reasonCode: "not_eligible",
          reason: "Please sign in or create an account to use this coupon.",
        };
      }
    }

    if (eligibility === "returning") {
      if (!customerHistory.hasAnyIdentifier) {
        return {
          ok: false,
          reasonCode: "not_eligible",
          reason:
            mode === "checkout_strict"
              ? "This coupon is reserved for returning customers. Please sign in or enter your details."
              : "Sign in to verify returning-customer eligibility.",
        };
      }
      if (customerHistory.priorOrderCount === 0) {
        return {
          ok: false,
          reasonCode: "not_eligible",
          reason: "This coupon is reserved for returning customers with a completed order.",
        };
      }
    }

    if (eligibility === "specific") {
      const allowedUsers = toNumArray(coupon.eligibleCustomerIds);
      const matchedUser = customerHistory.linkedUserIds.some((uid) => allowedUsers.includes(uid));
      const matchedEmail = Boolean(
        restrictedEmail && customerHistory.linkedEmails.includes(restrictedEmail),
      );
      if (!matchedUser && !matchedEmail) {
        return {
          ok: false,
          reasonCode: "not_eligible",
          reason: "Your account is not eligible for this promotion.",
        };
      }
    }

    // Per-customer redemption limit (counts reserved + redeemed; released reservations free up allowance)
    const effectivePerCustomerLimit = isFirstOrderRule
      ? 1
      : Math.max(0, coupon.perCustomerLimit);

    if (effectivePerCustomerLimit > 0) {
      if (customerHistory.hasAnyIdentifier) {
        const usedByCustomer = customerHistory.redemptionsByCouponId.get(coupon.id) ?? 0;
        if (usedByCustomer >= effectivePerCustomerLimit) {
          return {
            ok: false,
            reasonCode: "already_redeemed",
            reason:
              effectivePerCustomerLimit === 1
                ? "This coupon has already been redeemed or reserved on your account."
                : `You have reached the limit of ${effectivePerCustomerLimit} redemptions for this coupon.`,
          };
        }
      } else if (mode === "cart_preview") {
        pendingIdentityCheck = true;
      }
    }

    // Eligible products / categories / collections / variants & exclusions
    const { eligibleSubtotal, eligibleQty, lineIndices } = getEligibleLines(coupon, lines);
    if (eligibleQty <= 0 || eligibleSubtotal <= 0) {
      return {
        ok: false,
        reasonCode: "product_not_eligible",
        reason: "The products currently in your cart are not eligible for this coupon.",
      };
    }

    if (coupon.minQuantity > 0 && eligibleQty < coupon.minQuantity) {
      return {
        ok: false,
        reasonCode: "min_quantity",
        reason: `Minimum item quantity not met — add ${coupon.minQuantity - eligibleQty} more qualifying ${
          coupon.minQuantity - eligibleQty === 1 ? "item" : "items"
        } (requires ${coupon.minQuantity}).`,
      };
    }

    if (coupon.minSubtotal > 0 && eligibleSubtotal < coupon.minSubtotal) {
      const remaining = coupon.minSubtotal - eligibleSubtotal;
      return {
        ok: false,
        reasonCode: "min_subtotal",
        reason: `Minimum purchase requirement of ${formatXAF(coupon.minSubtotal)} not met — add ${formatXAF(remaining)} more in qualifying items.`,
      };
    }

    const effectiveMode = resolveEffectiveMode(coupon);

    if (effectiveMode === "free_shipping") {
      const allowedMethods = toStrArray(coupon.eligibleDeliveryMethods);
      if (
        deliveryMethod &&
        allowedMethods.length > 0 &&
        !allowedMethods.includes(deliveryMethod)
      ) {
        const labels = allowedMethods
          .map((m) =>
            m === "douala_local"
              ? "Douala local delivery"
              : m === "national"
                ? "National shipping"
                : "In-store pickup",
          )
          .join(", ");
        return {
          ok: false,
          reasonCode: "delivery_method_ineligible",
          reason: `Free shipping applies only to: ${labels}.`,
        };
      }
      const standaloneShippingDiscount = thresholdFreeDelivery ? 0 : rawBaseFee;
      return {
        ok: true,
        candidate: {
          coupon,
          isManual,
          isAutomatic: coupon.isAutomatic,
          isStackable: Boolean(coupon.isStackable),
          priority: coupon.priority ?? 0,
          eligibleSubtotal,
          eligibleQty,
          lineIndices,
          standaloneProductDiscount: 0,
          standaloneShippingDiscount,
          standaloneTotalBenefit: standaloneShippingDiscount,
          label: coupon.isAutomatic
            ? `${coupon.name?.trim() || coupon.code} (Free shipping)`
            : `${coupon.code} (Free shipping)`,
          mode: "free_shipping",
          pendingIdentityCheck,
        },
      };
    }

    const computed = computeRawProductDiscountForAmount(coupon, eligibleSubtotal, eligibleQty);
    if (computed.amount <= 0) {
      if (effectiveMode === "tiered") {
        const tiers = toTierArray(coupon.tiers);
        const firstTier = tiers[0];
        if (firstTier) {
          return {
            ok: false,
            reasonCode: firstTier.minQty > 0 ? "min_quantity" : "min_subtotal",
            reason:
              firstTier.minQty > 0
                ? `Add ${Math.max(1, firstTier.minQty - eligibleQty)} more qualifying item(s) to unlock this promotion.`
                : `Minimum ${formatXAF(firstTier.minSubtotal)} required to unlock this promotion.`,
          };
        }
      }
      return {
        ok: false,
        reasonCode: "unavailable",
        reason: "This coupon is temporarily unavailable for your current cart.",
      };
    }

    return {
      ok: true,
      candidate: {
        coupon,
        isManual,
        isAutomatic: coupon.isAutomatic,
        isStackable: Boolean(coupon.isStackable),
        priority: coupon.priority ?? 0,
        eligibleSubtotal,
        eligibleQty,
        lineIndices,
        standaloneProductDiscount: computed.amount,
        standaloneShippingDiscount: 0,
        standaloneTotalBenefit: computed.amount,
        label: computed.label,
        mode: computed.mode,
        pendingIdentityCheck,
      },
    };
  };

  for (const code of requestedCodes) {
    const coupon = manualByCode.get(code);
    if (!coupon) {
      rejectedCodes.push({
        code,
        couponId: null,
        reasonCode: "invalid_code",
        reason: "Invalid coupon code. Please check the spelling and try again.",
      });
      continue;
    }
    if (coupon.isAutomatic || coupon.type === "automatic") {
      rejectedCodes.push({
        code,
        couponId: coupon.id,
        reasonCode: "automatic_no_code",
        reason:
          "This promotion applies automatically when qualifying items are in your cart — no code needed.",
      });
      continue;
    }
    if (seenCouponIds.has(coupon.id)) continue;
    const res = evaluateSingle(coupon, true);
    if (res.ok) {
      seenCouponIds.add(coupon.id);
      qualifying.push(res.candidate);
    } else {
      rejectedCodes.push({
        code,
        couponId: coupon.id,
        reasonCode: res.reasonCode,
        reason: res.reason,
        identityConflict: res.identityConflict,
      });
    }
  }

  for (const coupon of autoRows) {
    if (seenCouponIds.has(coupon.id)) continue;
    const res = evaluateSingle(coupon, false);
    if (res.ok) {
      seenCouponIds.add(coupon.id);
      qualifying.push(res.candidate);
    } else {
      const lifecycle = computeCouponLifecycleStatus(coupon, now);
      const usedAllowance = computeTotalUsedAllowance(coupon, activeAllocations.get(coupon.id));
      if (lifecycle === "active" && (coupon.usageLimit === 0 || usedAllowance < coupon.usageLimit)) {
        const { eligibleSubtotal, eligibleQty } = getEligibleLines(coupon, lines);
        const h = buildAutomaticHint(coupon, eligibleSubtotal, eligibleQty);
        if (h && (!bestHint || h.gapScore < bestHint.gapScore)) {
          bestHint = h;
        }
      }
    }
  }

  // Combination solver (non-stackable by default; best value wins)
  let bestChoice: QualifyingCandidate[] = [];
  let bestOutcome = computeCombinationOutcome([], lines, rawBaseFee, thresholdFreeDelivery);

  const isBetterOutcome = (
    candOutcome: ReturnType<typeof computeCombinationOutcome>,
    candSet: QualifyingCandidate[],
    currOutcome: ReturnType<typeof computeCombinationOutcome>,
    currSet: QualifyingCandidate[],
  ): boolean => {
    if (currSet.length === 0 && candSet.length > 0) return true;
    if (candOutcome.totalBenefit !== currOutcome.totalBenefit) {
      return candOutcome.totalBenefit > currOutcome.totalBenefit;
    }
    if (candOutcome.manualCount !== currOutcome.manualCount) {
      return candOutcome.manualCount > currOutcome.manualCount;
    }
    if (candOutcome.prioritySum !== currOutcome.prioritySum) {
      return candOutcome.prioritySum > currOutcome.prioritySum;
    }
    return candSet.length < currSet.length;
  };

  for (const cand of qualifying) {
    const set = [cand];
    const outcome = computeCombinationOutcome(set, lines, rawBaseFee, thresholdFreeDelivery);
    if (isBetterOutcome(outcome, set, bestOutcome, bestChoice)) {
      bestChoice = set;
      bestOutcome = outcome;
    }
  }

  const stackables = qualifying.filter((c) => c.isStackable);
  if (stackables.length >= 2) {
    const combinedSet = stackables.slice(0, 10);
    const outcome = computeCombinationOutcome(
      combinedSet,
      lines,
      rawBaseFee,
      thresholdFreeDelivery,
    );
    if (isBetterOutcome(outcome, combinedSet, bestOutcome, bestChoice)) {
      bestChoice = combinedSet;
      bestOutcome = outcome;
    }
  }

  const appliedIds = new Set(bestOutcome.snapshots.map((s) => s.couponId));
  const skippedPromotions: SkippedPromotionInfo[] = [];
  for (const cand of qualifying) {
    if (appliedIds.has(cand.coupon.id)) continue;
    const chosenHasNonStackable = bestChoice.some((c) => !c.isStackable);
    skippedPromotions.push({
      couponId: cand.coupon.id,
      code: cand.coupon.code,
      name: cand.coupon.name?.trim() || cand.coupon.title?.trim() || cand.coupon.code,
      isAutomatic: cand.isAutomatic,
      potentialSavings: cand.standaloneTotalBenefit,
      reason:
        !cand.isStackable || chosenHasNonStackable
          ? "This coupon cannot be combined with another promotion — the highest-value eligible discount was applied."
          : "Superseded by a higher-value eligible promotion.",
    });
  }

  const productDiscount = Math.min(Math.max(0, Math.round(bestOutcome.productDiscount)), subtotal);
  const discountedSubtotal = Math.max(0, subtotal - productDiscount);
  const automaticDiscount = bestOutcome.snapshots
    .filter((s) => s.isAutomatic)
    .reduce((sum, s) => sum + s.discountAmount, 0);
  const manualDiscount = bestOutcome.snapshots
    .filter((s) => !s.isAutomatic)
    .reduce((sum, s) => sum + s.discountAmount, 0);

  let shippingDiscount = 0;
  let freeDeliveryReason: "pickup" | "coupon" | "threshold" | null = null;
  if (deliveryMethod === "pickup") {
    shippingDiscount = 0;
    freeDeliveryReason = "pickup";
  } else if (thresholdFreeDelivery) {
    shippingDiscount = rawBaseFee;
    freeDeliveryReason = "threshold";
  } else if (bestOutcome.usedCouponShipping && rawBaseFee > 0) {
    shippingDiscount = Math.min(rawBaseFee, bestOutcome.shippingDiscount);
    freeDeliveryReason = "coupon";
  }

  const finalDeliveryFee = Math.max(0, rawBaseFee - shippingDiscount);
  const total = Math.max(0, discountedSubtotal + finalDeliveryFee);

  const appliedLineSet = new Set<number>();
  for (const cand of bestChoice) {
    if (appliedIds.has(cand.coupon.id)) {
      for (const idx of cand.lineIndices) appliedLineSet.add(idx);
    }
  }
  const eligibleSubtotal = Array.from(appliedLineSet).reduce(
    (sum, idx) =>
      sum +
      Math.max(0, Math.round(lines[idx].unitPrice)) * Math.max(0, Math.trunc(lines[idx].quantity)),
    0,
  );

  const pendingVerificationCodes = bestChoice
    .filter((c) => appliedIds.has(c.coupon.id) && c.pendingIdentityCheck)
    .map((c) => c.coupon.code);

  const pendingVerificationNote =
    pendingVerificationCodes.length > 0
      ? `Eligibility for ${pendingVerificationCodes.join(", ")} will be verified at checkout using your email address and phone number.`
      : null;

  const appliedCodes = bestOutcome.snapshots
    .filter((s) => !s.isAutomatic)
    .map((s) => s.code);

  return {
    subtotal,
    discountedSubtotal,
    totalQuantity,
    eligibleSubtotal,
    productDiscount,
    automaticDiscount,
    manualDiscount,
    baseDeliveryFee: rawBaseFee,
    shippingDiscount,
    deliveryFee: finalDeliveryFee,
    freeDeliveryReason,
    total,
    appliedPromotions: bestOutcome.snapshots,
    appliedCodes,
    rejectedCodes,
    skippedPromotions,
    pendingVerificationCodes,
    pendingVerificationNote,
    identityConflict: customerHistory.identityConflict,
    automaticHint: bestHint?.hint ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Redemption Lifecycle with Row-Level Locking (FOR UPDATE) (§5 & §6)  */
/* ------------------------------------------------------------------ */

/**
 * Secures coupon allocations inside a database transaction using PostgreSQL
 * row-level locks (`SELECT ... FROM coupons WHERE id = $1 FOR UPDATE`) sorted
 * by coupon ID (deadlock-free). Concurrent checkout requests competing for the
 * last remaining redemption serialize strictly: only one succeeds.
 *
 * - `initialStatus = 'reserved'`: for pending / manual proof-of-payment orders.
 *   Secures allowance WITHOUT incrementing `coupons.times_used` yet.
 * - `initialStatus = 'redeemed'`: only when payment is immediately verified/paid.
 */
export async function reserveCouponRedemptionsTx(
  tx: DbOrTx,
  params: {
    orderId: number;
    orderNumber: string;
    userId: number | null;
    email: string;
    phone: string;
    subtotal: number;
    total: number;
    appliedPromotions: AppliedPromotionSnapshot[];
    initialStatus?: "reserved" | "redeemed";
    identityConflict?: boolean;
  },
): Promise<"none" | "reserved" | "redeemed"> {
  const activePromos = params.appliedPromotions.filter(
    (p) => p.discountAmount > 0 || p.shippingDiscount > 0,
  );
  if (activePromos.length === 0) return "none";

  const statusToWrite: "reserved" | "redeemed" = params.initialStatus ?? "reserved";
  const normEmail = normalizeEmail(params.email);
  const normPhone = normalizePhone(params.phone);
  const now = new Date();

  // Deduplicate and lock in ascending couponId order to prevent deadlocks
  const dedupedMap = new Map<number, AppliedPromotionSnapshot>();
  for (const promo of activePromos) {
    if (!dedupedMap.has(promo.couponId)) dedupedMap.set(promo.couponId, promo);
  }
  const orderedPromos = Array.from(dedupedMap.values()).sort((a, b) => a.couponId - b.couponId);
  const promoIds = orderedPromos.map((p) => p.couponId);

  // Acquire exclusive row-level FOR UPDATE lock on each coupon row
  const lockedRows = new Map<
    number,
    {
      id: number;
      code: string;
      name: string;
      type: string;
      campaignName: string;
      status: string;
      isActive: boolean;
      startsAt: Date | null;
      expiresAt: Date | null;
      usageLimit: number;
      perCustomerLimit: number;
      timesUsed: number;
      firstOrderOnly: boolean;
      customerEligibility: string;
    }
  >();

  for (const cid of promoIds) {
    const res = await tx.execute(sql`
      SELECT
        id, code, name, type, campaign_name, status, is_active,
        starts_at, expires_at, usage_limit, per_customer_limit,
        times_used, first_order_only, customer_eligibility
      FROM public.coupons
      WHERE id = ${cid}
      FOR UPDATE
    `);
    const row = (res.rows as Array<Record<string, unknown>>)[0];
    if (!row) {
      throw new CouponRedemptionConflictError(
        "This promotion is no longer available. Please review your cart and try again.",
        "unavailable",
      );
    }
    lockedRows.set(cid, {
      id: Number(row.id),
      code: String(row.code ?? ""),
      name: String(row.name ?? ""),
      type: String(row.type ?? "percentage"),
      campaignName: String(row.campaign_name ?? ""),
      status: String(row.status ?? "active"),
      isActive: Boolean(row.is_active),
      startsAt: row.starts_at ? new Date(String(row.starts_at)) : null,
      expiresAt: row.expires_at ? new Date(String(row.expires_at)) : null,
      usageLimit: Number(row.usage_limit ?? 0),
      perCustomerLimit: Number(row.per_customer_limit ?? 0),
      timesUsed: Number(row.times_used ?? 0),
      firstOrderOnly: Boolean(row.first_order_only),
      customerEligibility: String(row.customer_eligibility ?? "all"),
    });
  }

  // Fresh locked check of customer history & active allocations inside transaction
  const [allocMap, history] = await Promise.all([
    getActiveAllocationsByCouponId(promoIds, tx),
    resolveCustomerHistory(
      { userId: params.userId, email: normEmail, phone: normPhone },
      promoIds,
      tx,
    ),
  ]);

  let recordedAny = false;

  for (const promo of orderedPromos) {
    const locked = lockedRows.get(promo.couponId)!;
    const lifecycle = computeCouponLifecycleStatus(locked, now);
    if (lifecycle !== "active") {
      throw new CouponRedemptionConflictError(
        lifecycle === "expired"
          ? `Promotion "${locked.code}" has just expired. Please review your cart and try again.`
          : `Promotion "${locked.code}" is temporarily unavailable. Please review your cart and try again.`,
        lifecycle === "expired" ? "expired" : "unavailable",
      );
    }

    // Check existing redemption for this exact (coupon_id, order_id) first (idempotency)
    const alreadyForOrder = (
      await tx
        .select({ id: couponRedemptions.id })
        .from(couponRedemptions)
        .where(
          and(
            eq(couponRedemptions.couponId, locked.id),
            eq(couponRedemptions.orderId, params.orderId),
          ),
        )
        .limit(1)
    )[0];
    if (alreadyForOrder) {
      recordedAny = true;
      continue;
    }

    // Strict global redemption allowance check (reserved + redeemed)
    if (locked.usageLimit > 0) {
      const usedAllowance = computeTotalUsedAllowance(locked, allocMap.get(locked.id));
      if (usedAllowance >= locked.usageLimit) {
        throw new CouponRedemptionConflictError(
          `Promotion "${locked.code}" has reached its redemption limit and is no longer available.`,
          "limit_reached",
        );
      }
    }

    // Strict first-order & per-customer allowance check inside the lock
    const isFirstOrder =
      locked.type === "first_order" ||
      locked.firstOrderOnly ||
      locked.customerEligibility === "first_order";

    if (isFirstOrder) {
      if (history.identityConflict) {
        throw new CouponRedemptionConflictError(
          `We could not confirm first-order eligibility for "${locked.code}" because the supplied contact details match another account.`,
          "identity_conflict",
        );
      }
      if (history.priorOrderCount > 0) {
        throw new CouponRedemptionConflictError(
          `Promotion "${locked.code}" is exclusively for first-time customers without a previously completed order.`,
          "not_eligible",
        );
      }
    }

    const perCustLimit = isFirstOrder ? 1 : Math.max(0, locked.perCustomerLimit);
    if (perCustLimit > 0 && history.hasAnyIdentifier) {
      const usedByCust = history.redemptionsByCouponId.get(locked.id) ?? 0;
      if (usedByCust >= perCustLimit) {
        throw new CouponRedemptionConflictError(
          `You have already used or reserved promotion "${locked.code}" the maximum allowed number of times.`,
          "already_redeemed",
        );
      }
    }

    const inserted = await tx
      .insert(couponRedemptions)
      .values({
        couponId: locked.id,
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        couponCode: locked.code,
        couponName: locked.name || locked.code,
        couponType: locked.type,
        campaignName: locked.campaignName,
        userId: params.userId,
        customerEmail: normEmail,
        customerPhone: normPhone,
        discountAmount: promo.discountAmount,
        shippingDiscount: promo.shippingDiscount,
        orderSubtotal: params.subtotal,
        orderTotal: params.total,
        isAutomatic: promo.isAutomatic,
        status: statusToWrite,
        reservedAt: now,
        redeemedAt: statusToWrite === "redeemed" ? now : null,
        releasedAt: null,
        releaseReason: "",
        identityConflict: Boolean(params.identityConflict || history.identityConflict),
      })
      .onConflictDoNothing({
        target: [couponRedemptions.couponId, couponRedemptions.orderId],
      })
      .returning({ id: couponRedemptions.id });

    if (inserted.length > 0) {
      recordedAny = true;
      if (statusToWrite === "redeemed") {
        await tx
          .update(coupons)
          .set({
            timesUsed: sql`${coupons.timesUsed} + 1`,
            updatedAt: now,
          })
          .where(eq(coupons.id, locked.id));
      }
    }
  }

  return recordedAny ? statusToWrite : "none";
}

/** Backwards-compatible alias retaining `recordCouponRedemptionsTx` callers. */
export const recordCouponRedemptionsTx = reserveCouponRedemptionsTx;

/**
 * Transitions all `reserved` coupon redemptions on an order to `redeemed`
 * exactly once (idempotent under duplicate callbacks or repeated status clicks).
 * Increments `coupons.times_used` strictly when moving from `reserved` -> `redeemed`.
 */
export async function markOrderRedemptionsRedeemed(orderId: number): Promise<number> {
  if (!Number.isInteger(orderId) || orderId <= 0) return 0;

  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT id, coupon_id, status
      FROM public.coupon_redemptions
      WHERE order_id = ${orderId}
      ORDER BY coupon_id ASC
      FOR UPDATE
    `);
    const rows = res.rows as Array<{ id: number; coupon_id: number; status: string }>;
    if (rows.length === 0) return 0;

    const now = new Date();
    let transitioned = 0;

    for (const r of rows) {
      if (r.status !== "reserved") continue;
      await tx
        .update(couponRedemptions)
        .set({
          status: "redeemed",
          redeemedAt: now,
        })
        .where(and(eq(couponRedemptions.id, r.id), eq(couponRedemptions.status, "reserved")));

      await tx
        .update(coupons)
        .set({
          timesUsed: sql`${coupons.timesUsed} + 1`,
          updatedAt: now,
        })
        .where(eq(coupons.id, r.coupon_id));

      transitioned += 1;
    }

    const hasRedeemed = transitioned > 0 || rows.some((r) => r.status === "redeemed");
    if (hasRedeemed) {
      await tx
        .update(orders)
        .set({ redemptionStatus: "redeemed", updatedAt: now })
        .where(eq(orders.id, orderId));
    }

    return transitioned;
  });
}

/**
 * Releases `reserved` (or previously `redeemed` upon refund/cancel/return)
 * coupon allocations for an order, immediately returning allowance to the pool.
 * Idempotent: already-`released` rows are untouched.
 */
export async function releaseOrderRedemptions(orderId: number, reason: string): Promise<number> {
  if (!Number.isInteger(orderId) || orderId <= 0) return 0;

  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT id, coupon_id, status
      FROM public.coupon_redemptions
      WHERE order_id = ${orderId}
      ORDER BY coupon_id ASC
      FOR UPDATE
    `);
    const rows = res.rows as Array<{ id: number; coupon_id: number; status: string }>;
    if (rows.length === 0) return 0;

    const now = new Date();
    const cleanReason = reason.trim().slice(0, 180) || "Order cancelled or payment failed";
    let released = 0;

    for (const r of rows) {
      if (r.status === "released") continue;
      const wasRedeemed = r.status === "redeemed";

      await tx
        .update(couponRedemptions)
        .set({
          status: "released",
          releasedAt: now,
          releaseReason: cleanReason,
        })
        .where(eq(couponRedemptions.id, r.id));

      if (wasRedeemed) {
        await tx
          .update(coupons)
          .set({
            timesUsed: sql`greatest(${coupons.timesUsed} - 1, 0)`,
            updatedAt: now,
          })
          .where(eq(coupons.id, r.coupon_id));
      }

      released += 1;
    }

    if (released > 0 || rows.every((r) => r.status === "released")) {
      await tx
        .update(orders)
        .set({ redemptionStatus: "released", updatedAt: now })
        .where(eq(orders.id, orderId));
    }

    return released;
  });
}

/* ------------------------------------------------------------------ */
/* Active Promotional Media Banners (ImageKit placements §12 #22-23)   */
/* ------------------------------------------------------------------ */

export type PromoBannerItem = {
  couponId: number;
  code: string;
  name: string;
  campaignName: string;
  description: string;
  headline: string;
  isAutomatic: boolean;
  bannerImageUrl: string;
  expiresAt: string | null;
  ctaHref: string;
};

/**
 * Returns active, currently scheduled, non-expired, non-exhausted public
 * promotional banners targeting a specific website placement.
 * Private / customer-restricted / draft / expired coupons are NEVER exposed.
 */
export async function listActivePromoBanners(
  placement: BannerPlacement,
  now: Date = new Date(),
): Promise<PromoBannerItem[]> {
  const rows = await db
    .select()
    .from(coupons)
    .where(
      and(
        eq(coupons.isActive, true),
        eq(coupons.status, "active"),
        sql`trim(coalesce(${coupons.bannerImageUrl}, '')) <> ''`,
        sql`${coupons.bannerPlacements} @> ${JSON.stringify([placement])}::jsonb`,
      ),
    )
    .orderBy(desc(coupons.priority), desc(coupons.updatedAt));

  if (rows.length === 0) return [];
  const allocMap = await getActiveAllocationsByCouponId(
    rows.filter((r) => r.usageLimit > 0).map((r) => r.id),
  );

  const items: PromoBannerItem[] = [];
  for (const c of rows) {
    if (computeCouponLifecycleStatus(c, now) !== "active") continue;
    // Never leak customer-restricted or private manual coupons
    if (c.customerEligibility === "specific" || Boolean(c.customerEmail?.trim())) continue;
    if (!c.isAutomatic && !c.isPublic) continue;
    if (c.usageLimit > 0) {
      const used = computeTotalUsedAllowance(c, allocMap.get(c.id));
      if (used >= c.usageLimit) continue;
    }

    const mode = resolveEffectiveMode(c);
    const val = parseDiscountNumber(c.discountValue, c.value);
    const headline =
      mode === "free_shipping"
        ? "Complimentary Delivery"
        : mode === "tiered"
          ? "Buy More, Save More"
          : mode === "fixed"
            ? `Save ${formatXAF(val)}`
            : `Save ${formatDecimalValue(val)}%`;

    items.push({
      couponId: c.id,
      code: c.code,
      name: c.name?.trim() || c.title?.trim() || c.code,
      campaignName: c.campaignName?.trim() || "",
      description: c.description?.trim() || "",
      headline,
      isAutomatic: Boolean(c.isAutomatic || c.type === "automatic"),
      bannerImageUrl: c.bannerImageUrl.trim(),
      expiresAt: c.expiresAt ? new Date(c.expiresAt).toISOString() : null,
      ctaHref: placement === "offers_page" ? "#coupons" : "/offers-rewards#coupons",
    });
  }

  return items.slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Serialization & Comprehensive Backoffice Analytics (§8 & §9)        */
/* ------------------------------------------------------------------ */

export function serializeCoupon(row: CouponRow, now: Date = new Date()): SerializedCoupon {
  const effectiveStatus: CouponEffectiveStatus = computeCouponLifecycleStatus(row, now);
  const type = (
    ["percentage", "fixed", "first_order", "free_delivery", "automatic"].includes(row.type)
      ? row.type
      : "percentage"
  ) as CouponType;
  const discountMode = resolveEffectiveMode(row);
  const status = (
    row.status === "draft" || row.status === "disabled"
      ? row.status
      : row.isActive
        ? "active"
        : "disabled"
  ) as CouponStoredStatus;
  const appliesTo = (
    ["all", "products", "categories", "collections", "variants"].includes(row.appliesTo)
      ? row.appliesTo
      : "all"
  ) as AppliesToScope;
  const customerEligibility = (
    ["all", "first_order", "registered", "returning", "specific"].includes(row.customerEligibility)
      ? row.customerEligibility
      : type === "first_order" || row.firstOrderOnly
        ? "first_order"
        : row.customerEmail?.trim()
          ? "specific"
          : "all"
  ) as CustomerEligibility;

  return {
    id: row.id,
    name: row.name?.trim() || row.title?.trim() || row.code,
    code: row.code,
    title: row.title?.trim() || "",
    description: row.description ?? "",
    type,
    discountMode,
    value: row.value,
    discountValue: parseDiscountNumber(row.discountValue, row.value),
    currency: row.currency || "XAF",
    isAutomatic: Boolean(row.isAutomatic || type === "automatic"),
    status,
    effectiveStatus,
    startsAt: row.startsAt ? new Date(row.startsAt).toISOString() : null,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    minSubtotal: row.minSubtotal ?? 0,
    minQuantity: row.minQuantity ?? 0,
    maxDiscount: row.maxDiscount ?? null,
    usageLimit: row.usageLimit ?? 0,
    perCustomerLimit:
      type === "first_order" || row.firstOrderOnly ? 1 : (row.perCustomerLimit ?? 0),
    timesUsed: row.timesUsed ?? 0,
    isStackable: Boolean(row.isStackable),
    priority: row.priority ?? 0,
    appliesTo,
    eligibleProductIds: toNumArray(row.eligibleProductIds),
    eligibleCategoryIds: toNumArray(row.eligibleCategoryIds),
    eligibleCollectionIds: toNumArray(row.eligibleCollectionIds),
    eligibleVariantIds: toNumArray(row.eligibleVariantIds),
    excludedProductIds: toNumArray(row.excludedProductIds),
    excludedCategoryIds: toNumArray(row.excludedCategoryIds),
    excludedCollectionIds: toNumArray(row.excludedCollectionIds),
    eligibleDeliveryMethods: toStrArray(row.eligibleDeliveryMethods),
    customerEligibility,
    eligibleCustomerIds: toNumArray(row.eligibleCustomerIds),
    customerEmail: row.customerEmail?.trim() || "",
    isPublic: Boolean(row.isPublic),
    campaignName: row.campaignName?.trim() || "",
    bannerImageUrl: row.bannerImageUrl?.trim() || "",
    bannerPlacements: toStrArray(row.bannerPlacements),
    tiers: toTierArray(row.tiers),
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

export type AnalyticsFilterParams = {
  from?: Date | null;
  to?: Date | null;
  status?: RedemptionStatus | "all";
  couponId?: number | null;
  campaign?: string | null;
  couponType?: CouponType | "all";
};

export async function getCouponAnalyticsDashboard(
  couponRows: CouponRow[],
  filters: AnalyticsFilterParams = {},
  now: Date = new Date(),
): Promise<CouponAnalyticsDashboard> {
  const performanceMap: Record<number, CouponPerformance> = {};
  const customerKeys = new Map<number, Set<string>>();
  const seenOrdersByCoupon = new Map<number, Set<number>>();
  const globalOrderRevenue = new Map<number, number>();
  const codeToCoupon = new Map<string, CouponRow>();

  let activeCoupons = 0;
  let scheduledCoupons = 0;
  let expiredCoupons = 0;
  let draftCoupons = 0;
  let disabledCoupons = 0;
  let automaticCoupons = 0;
  const campaignSet = new Set<string>();

  for (const c of couponRows) {
    const st = computeCouponLifecycleStatus(c, now);
    if (st === "active") activeCoupons += 1;
    else if (st === "scheduled") scheduledCoupons += 1;
    else if (st === "expired") expiredCoupons += 1;
    else if (st === "draft") draftCoupons += 1;
    else disabledCoupons += 1;
    if (c.isAutomatic || c.type === "automatic") automaticCoupons += 1;
    if (c.campaignName?.trim()) campaignSet.add(c.campaignName.trim());

    performanceMap[c.id] = {
      couponId: c.id,
      redemptionsCount: 0,
      reservedCount: 0,
      releasedCount: 0,
      totalAttempts: 0,
      appliedAttempts: 0,
      failedAttempts: 0,
      conflictAttempts: 0,
      remainingAllowance: c.usageLimit > 0 ? Math.max(0, c.usageLimit - (c.timesUsed ?? 0)) : null,
      uniqueCustomers: 0,
      totalProductDiscount: 0,
      totalShippingDiscount: 0,
      totalSavings: 0,
      attributedRevenue: 0,
      averageOrderValue: 0,
      conversionRatePct: null,
      recentRedemptions: [],
    };
    customerKeys.set(c.id, new Set());
    seenOrdersByCoupon.set(c.id, new Set());
    codeToCoupon.set(normalizeCouponCode(c.code), c);
  }

  // Always load live all-time active allocations for accurate remaining allowance
  const liveAllocMap = await getActiveAllocationsByCouponId(couponRows.map((c) => c.id));
  for (const c of couponRows) {
    if (c.usageLimit > 0) {
      const used = computeTotalUsedAllowance(c, liveAllocMap.get(c.id));
      performanceMap[c.id].remainingAllowance = Math.max(0, c.usageLimit - used);
    }
  }

  const redConds = [];
  if (filters.from) redConds.push(gte(couponRedemptions.createdAt, filters.from));
  if (filters.to) redConds.push(lte(couponRedemptions.createdAt, filters.to));
  if (filters.couponId && filters.couponId > 0) {
    redConds.push(eq(couponRedemptions.couponId, filters.couponId));
  }

  const attConds = [];
  if (filters.from) attConds.push(gte(couponAttempts.createdAt, filters.from));
  if (filters.to) attConds.push(lte(couponAttempts.createdAt, filters.to));
  if (filters.couponId && filters.couponId > 0) {
    attConds.push(eq(couponAttempts.couponId, filters.couponId));
  }

  const [redRows, attemptRows] = await Promise.all([
    db
      .select({
        r: couponRedemptions,
        orderStatus: orders.status,
        paymentStatus: orders.paymentStatus,
      })
      .from(couponRedemptions)
      .innerJoin(orders, eq(couponRedemptions.orderId, orders.id))
      .where(redConds.length > 0 ? and(...redConds) : undefined)
      .orderBy(desc(couponRedemptions.createdAt)),
    db
      .select({
        couponId: couponAttempts.couponId,
        outcome: couponAttempts.outcome,
        n: sql<number>`count(*)::int`,
      })
      .from(couponAttempts)
      .where(attConds.length > 0 ? and(...attConds) : undefined)
      .groupBy(couponAttempts.couponId, couponAttempts.outcome),
  ]);

  let totalAttempts = 0;
  let totalFailedAttempts = 0;
  let totalConflictFlags = 0;

  for (const a of attemptRows) {
    const cnt = Number(a.n ?? 0);
    totalAttempts += cnt;
    if (a.outcome === "failed") totalFailedAttempts += cnt;
    if (a.outcome === "conflict") {
      totalFailedAttempts += cnt;
      totalConflictFlags += cnt;
    }
    if (a.couponId && performanceMap[a.couponId]) {
      const p = performanceMap[a.couponId];
      p.totalAttempts += cnt;
      if (a.outcome === "applied") p.appliedAttempts += cnt;
      else if (a.outcome === "failed") p.failedAttempts += cnt;
      else if (a.outcome === "conflict") {
        p.failedAttempts += cnt;
        p.conflictAttempts += cnt;
      }
    }
  }

  let totalRedeemed = 0;
  let totalReserved = 0;
  let totalReleased = 0;
  let totalProductDiscount = 0;
  let totalShippingWaived = 0;

  const couponById = new Map(couponRows.map((c) => [c.id, c]));
  const campaignAgg = new Map<
    string,
    {
      couponIds: Set<number>;
      orderIds: Set<number>;
      redeemed: number;
      reserved: number;
      totalSavings: number;
      revenue: number;
    }
  >();

  for (const c of couponRows) {
    const camp = c.campaignName?.trim() || c.name?.trim() || c.code;
    if (!campaignAgg.has(camp)) {
      campaignAgg.set(camp, {
        couponIds: new Set(),
        orderIds: new Set(),
        redeemed: 0,
        reserved: 0,
        totalSavings: 0,
        revenue: 0,
      });
    }
    campaignAgg.get(camp)!.couponIds.add(c.id);
  }

  for (const { r, orderStatus, paymentStatus } of redRows) {
    const rowStatus: RedemptionStatus =
      r.status === "redeemed" ? "redeemed" : r.status === "released" ? "released" : "reserved";
    const c = couponById.get(r.couponId);
    const campLabel = r.campaignName?.trim() || c?.campaignName?.trim() || r.couponName?.trim() || c?.name?.trim() || r.couponCode || c?.code || "General";

    if (filters.campaign && filters.campaign !== "all" && campLabel !== filters.campaign) continue;
    if (filters.couponType && filters.couponType !== "all" && (r.couponType || c?.type) !== filters.couponType) {
      continue;
    }
    if (filters.status && filters.status !== "all" && rowStatus !== filters.status) continue;

    if (r.campaignName?.trim()) campaignSet.add(r.campaignName.trim());

    const perf = performanceMap[r.couponId];
    if (perf) {
      seenOrdersByCoupon.get(r.couponId)!.add(r.orderId);
      if (rowStatus === "redeemed") {
        perf.redemptionsCount += 1;
        totalRedeemed += 1;
        perf.totalProductDiscount += r.discountAmount;
        perf.totalShippingDiscount += r.shippingDiscount;
        perf.totalSavings += r.discountAmount + r.shippingDiscount;
        perf.attributedRevenue += r.orderTotal;
        totalProductDiscount += r.discountAmount;
        totalShippingWaived += r.shippingDiscount;
        globalOrderRevenue.set(r.orderId, r.orderTotal);

        const cKey = r.userId
          ? `u:${r.userId}`
          : r.customerEmail
            ? `e:${normalizeEmail(r.customerEmail)}`
            : r.customerPhone
              ? `p:${normalizePhone(r.customerPhone)}`
              : `o:${r.orderId}`;
        customerKeys.get(r.couponId)!.add(cKey);
      } else if (rowStatus === "reserved") {
        perf.reservedCount += 1;
        totalReserved += 1;
      } else {
        perf.releasedCount += 1;
        totalReleased += 1;
      }

      if (perf.recentRedemptions.length < 25) {
        perf.recentRedemptions.push({
          id: r.id,
          couponId: r.couponId,
          couponCode: r.couponCode || c?.code || "",
          couponName: r.couponName || c?.name || r.couponCode || "",
          couponType: r.couponType || c?.type || "percentage",
          campaignName: campLabel,
          orderId: r.orderId,
          orderNumber: r.orderNumber,
          orderStatus,
          paymentStatus,
          customerEmail: r.customerEmail,
          customerPhone: r.customerPhone,
          discountAmount: r.discountAmount,
          shippingDiscount: r.shippingDiscount,
          orderSubtotal: r.orderSubtotal,
          orderTotal: r.orderTotal,
          isAutomatic: r.isAutomatic,
          status: rowStatus,
          reservedAt: new Date(r.reservedAt).toISOString(),
          redeemedAt: r.redeemedAt ? new Date(r.redeemedAt).toISOString() : null,
          releasedAt: r.releasedAt ? new Date(r.releasedAt).toISOString() : null,
          releaseReason: r.releaseReason || "",
          identityConflict: Boolean(r.identityConflict),
          createdAt: new Date(r.createdAt).toISOString(),
        });
      }
    }

    if (!campaignAgg.has(campLabel)) {
      campaignAgg.set(campLabel, {
        couponIds: new Set(c ? [c.id] : []),
        orderIds: new Set(),
        redeemed: 0,
        reserved: 0,
        totalSavings: 0,
        revenue: 0,
      });
    }
    const ca = campaignAgg.get(campLabel)!;
    if (rowStatus === "redeemed") {
      ca.redeemed += 1;
      ca.totalSavings += r.discountAmount + r.shippingDiscount;
      if (!ca.orderIds.has(r.orderId)) {
        ca.orderIds.add(r.orderId);
        ca.revenue += r.orderTotal;
      }
    } else if (rowStatus === "reserved") {
      ca.reserved += 1;
    }
  }

  // Include legacy pre-migration paid/delivered orders carrying coupon_code without double-counting
  if (!filters.status || filters.status === "all" || filters.status === "redeemed") {
    const legConds = [
      notInArray(orders.status, [...INACTIVE_ORDER_STATUSES]),
      sql`trim(coalesce(${orders.couponCode}, '')) <> ''`,
      sql`(${orders.paymentStatus} = 'paid' OR ${orders.status} = 'delivered')`,
    ];
    if (filters.from) legConds.push(gte(orders.createdAt, filters.from));
    if (filters.to) legConds.push(lte(orders.createdAt, filters.to));

    const legacyOrders = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        userId: orders.userId,
        guestEmail: orders.guestEmail,
        guestPhone: orders.guestPhone,
        couponCode: orders.couponCode,
        discount: orders.discount,
        shippingDiscount: orders.shippingDiscount,
        subtotal: orders.subtotal,
        total: orders.total,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(and(...legConds))
      .orderBy(desc(orders.createdAt));

    for (const o of legacyOrders) {
      const codes = o.couponCode
        .split(",")
        .map((s) => normalizeCouponCode(s))
        .filter(Boolean);
      for (const code of codes) {
        const c = codeToCoupon.get(code);
        if (!c || seenOrdersByCoupon.get(c.id)?.has(o.id)) continue;
        if (filters.couponId && filters.couponId !== c.id) continue;
        if (filters.couponType && filters.couponType !== "all" && c.type !== filters.couponType) {
          continue;
        }
        seenOrdersByCoupon.get(c.id)!.add(o.id);
        const perf = performanceMap[c.id];
        perf.redemptionsCount += 1;
        perf.totalProductDiscount += o.discount;
        perf.totalShippingDiscount += o.shippingDiscount;
        perf.totalSavings += o.discount + o.shippingDiscount;
        perf.attributedRevenue += o.total;
        totalRedeemed += 1;
        totalProductDiscount += o.discount;
        totalShippingWaived += o.shippingDiscount;
        globalOrderRevenue.set(o.id, o.total);
        const key = o.userId
          ? `u:${o.userId}`
          : o.guestEmail
            ? `e:${normalizeEmail(o.guestEmail)}`
            : o.guestPhone
              ? `p:${normalizePhone(o.guestPhone)}`
              : `o:${o.id}`;
        customerKeys.get(c.id)!.add(key);
        if (perf.recentRedemptions.length < 25) {
          perf.recentRedemptions.push({
            id: -o.id,
            couponId: c.id,
            couponCode: c.code,
            couponName: c.name || c.code,
            couponType: c.type,
            campaignName: c.campaignName || c.name || c.code,
            orderId: o.id,
            orderNumber: o.orderNumber,
            orderStatus: o.status,
            paymentStatus: o.paymentStatus,
            customerEmail: o.guestEmail,
            customerPhone: o.guestPhone,
            discountAmount: o.discount,
            shippingDiscount: o.shippingDiscount,
            orderSubtotal: o.subtotal,
            orderTotal: o.total,
            isAutomatic: false,
            status: "redeemed",
            reservedAt: new Date(o.createdAt).toISOString(),
            redeemedAt: new Date(o.createdAt).toISOString(),
            releasedAt: null,
            releaseReason: "",
            identityConflict: false,
            createdAt: new Date(o.createdAt).toISOString(),
          });
        }
      }
    }
  }

  for (const c of couponRows) {
    const perf = performanceMap[c.id];
    perf.uniqueCustomers = customerKeys.get(c.id)?.size ?? 0;
    perf.averageOrderValue =
      perf.redemptionsCount > 0 ? Math.round(perf.attributedRevenue / perf.redemptionsCount) : 0;
    perf.conversionRatePct =
      perf.appliedAttempts > 0
        ? Math.min(100, Math.round((perf.redemptionsCount / perf.appliedAttempts) * 1000) / 10)
        : null;
  }

  const totalOrdersGenerated = globalOrderRevenue.size;
  let totalAttributedRevenue = 0;
  for (const rev of globalOrderRevenue.values()) totalAttributedRevenue += rev;

  const topCoupons = couponRows
    .map((c) => {
      const p = performanceMap[c.id];
      return {
        couponId: c.id,
        code: c.code,
        name: c.name?.trim() || c.code,
        type: (["percentage", "fixed", "first_order", "free_delivery", "automatic"].includes(c.type)
          ? c.type
          : "percentage") as CouponType,
        redeemed: p.redemptionsCount,
        reserved: p.reservedCount,
        totalSavings: p.totalSavings,
        revenue: p.attributedRevenue,
        conversionRatePct: p.conversionRatePct,
      };
    })
    .filter((item) => item.redeemed > 0 || item.reserved > 0)
    .sort((a, b) => b.redeemed - a.redeemed || b.revenue - a.revenue)
    .slice(0, 5);

  const topCampaigns = Array.from(campaignAgg.entries())
    .map(([campaignName, agg]) => ({
      campaignName,
      couponCount: agg.couponIds.size,
      redeemed: agg.redeemed,
      reserved: agg.reserved,
      ordersCount: agg.orderIds.size,
      totalSavings: agg.totalSavings,
      revenue: agg.revenue,
    }))
    .filter((item) => item.redeemed > 0 || item.reserved > 0)
    .sort((a, b) => b.revenue - a.revenue || b.redeemed - a.redeemed)
    .slice(0, 5);

  return {
    totalCoupons: couponRows.length,
    activeCoupons,
    scheduledCoupons,
    expiredCoupons,
    draftCoupons,
    disabledCoupons,
    automaticCoupons,
    totalRedeemed,
    totalReserved,
    totalReleased,
    totalAttempts,
    totalFailedAttempts,
    totalConflictFlags,
    totalProductDiscount,
    totalShippingWaived,
    totalDiscountGranted: totalProductDiscount + totalShippingWaived,
    totalOrdersGenerated,
    totalAttributedRevenue,
    topCoupons,
    topCampaigns,
    campaignNames: Array.from(campaignSet).sort((a, b) => a.localeCompare(b)),
    performanceMap,
  };
}

export async function getCouponPerformanceMap(
  couponRows: CouponRow[],
): Promise<Record<number, CouponPerformance>> {
  const dashboard = await getCouponAnalyticsDashboard(couponRows);
  return dashboard.performanceMap;
}

export async function listRedemptionsForExport(
  filters: AnalyticsFilterParams = {},
): Promise<CouponRedemptionRow[]> {
  const conds = [];
  if (filters.from) conds.push(gte(couponRedemptions.createdAt, filters.from));
  if (filters.to) conds.push(lte(couponRedemptions.createdAt, filters.to));
  if (filters.couponId && filters.couponId > 0) {
    conds.push(eq(couponRedemptions.couponId, filters.couponId));
  }
  if (filters.status && filters.status !== "all") {
    conds.push(eq(couponRedemptions.status, filters.status));
  }

  const rows = await db
    .select({
      r: couponRedemptions,
      orderStatus: orders.status,
      paymentStatus: orders.paymentStatus,
      liveCode: coupons.code,
      liveName: coupons.name,
      liveType: coupons.type,
      liveCampaign: coupons.campaignName,
    })
    .from(couponRedemptions)
    .innerJoin(orders, eq(couponRedemptions.orderId, orders.id))
    .leftJoin(coupons, eq(couponRedemptions.couponId, coupons.id))
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(desc(couponRedemptions.createdAt));

  return rows
    .map(({ r, orderStatus, paymentStatus, liveCode, liveName, liveType, liveCampaign }) => {
      const code = r.couponCode || liveCode || "";
      const name = r.couponName || liveName || code;
      const type = r.couponType || liveType || "percentage";
      const campaignName = r.campaignName || liveCampaign || name;
      const status: RedemptionStatus =
        r.status === "redeemed" ? "redeemed" : r.status === "released" ? "released" : "reserved";
      return {
        id: r.id,
        couponId: r.couponId,
        couponCode: code,
        couponName: name,
        couponType: type,
        campaignName,
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        orderStatus,
        paymentStatus,
        customerEmail: r.customerEmail,
        customerPhone: r.customerPhone,
        discountAmount: r.discountAmount,
        shippingDiscount: r.shippingDiscount,
        orderSubtotal: r.orderSubtotal,
        orderTotal: r.orderTotal,
        isAutomatic: r.isAutomatic,
        status,
        reservedAt: new Date(r.reservedAt).toISOString(),
        redeemedAt: r.redeemedAt ? new Date(r.redeemedAt).toISOString() : null,
        releasedAt: r.releasedAt ? new Date(r.releasedAt).toISOString() : null,
        releaseReason: r.releaseReason || "",
        identityConflict: Boolean(r.identityConflict),
        createdAt: new Date(r.createdAt).toISOString(),
      };
    })
    .filter((row) => {
      if (filters.campaign && filters.campaign !== "all" && row.campaignName !== filters.campaign) {
        return false;
      }
      if (
        filters.couponType &&
        filters.couponType !== "all" &&
        row.couponType !== filters.couponType
      ) {
        return false;
      }
      return true;
    });
}
