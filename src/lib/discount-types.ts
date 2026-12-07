import type { AppliedPromotionSnapshot, DiscountTier } from "@/db/schema";

export type { AppliedPromotionSnapshot, DiscountTier };

export const COUPON_TYPES = [
  "percentage",
  "fixed",
  "first_order",
  "free_delivery",
  "automatic",
] as const;

export type CouponType = (typeof COUPON_TYPES)[number];

export const DISCOUNT_MODES = [
  "percentage",
  "fixed",
  "free_shipping",
  "tiered",
] as const;

export type DiscountMode = (typeof DISCOUNT_MODES)[number];

export const COUPON_STORED_STATUSES = ["draft", "active", "disabled"] as const;
export type CouponStoredStatus = (typeof COUPON_STORED_STATUSES)[number];

export type CouponEffectiveStatus =
  | "draft"
  | "scheduled"
  | "active"
  | "expired"
  | "disabled";

export const APPLIES_TO_OPTIONS = [
  "all",
  "products",
  "categories",
  "collections",
  "variants",
] as const;
export type AppliesToScope = (typeof APPLIES_TO_OPTIONS)[number];

export const CUSTOMER_ELIGIBILITY_OPTIONS = [
  "all",
  "first_order",
  "registered",
  "returning",
  "specific",
] as const;
export type CustomerEligibility = (typeof CUSTOMER_ELIGIBILITY_OPTIONS)[number];

export const SUPPORTED_CURRENCIES = ["XAF"] as const;
export type CouponCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const DELIVERY_METHOD_OPTIONS = [
  { value: "douala_local", label: "Douala local delivery" },
  { value: "national", label: "National shipping" },
  { value: "pickup", label: "In-store pickup" },
] as const;

export const BANNER_PLACEMENT_OPTIONS = [
  { value: "homepage", label: "Homepage" },
  { value: "offers_page", label: "Offers & Rewards page" },
  { value: "cart", label: "Shopping cart" },
  { value: "checkout", label: "Checkout page" },
] as const;

export type BannerPlacement = (typeof BANNER_PLACEMENT_OPTIONS)[number]["value"];

export type RedemptionStatus = "reserved" | "redeemed" | "released";

export type CouponValidationReasonCode =
  | "invalid_code"
  | "expired"
  | "not_yet_active"
  | "min_subtotal"
  | "min_quantity"
  | "already_redeemed"
  | "not_eligible"
  | "limit_reached"
  | "product_not_eligible"
  | "non_stackable"
  | "unavailable"
  | "identity_conflict"
  | "rate_limited"
  | "automatic_no_code"
  | "delivery_method_ineligible";

export type EvaluatableCartLine = {
  itemId?: number;
  variantId: number;
  productId: number;
  categoryId: number | null;
  collectionId: number | null;
  categorySlug?: string | null;
  name: string;
  slug: string;
  size: string;
  colour: string;
  unitPrice: number;
  quantity: number;
};

export type CustomerIdentityInput = {
  userId?: number | null;
  email?: string | null;
  phone?: string | null;
  /** True when an anonymous customer checks "create account" during checkout. */
  isCreatingAccount?: boolean;
};

export type RejectedCouponInfo = {
  code: string;
  couponId?: number | null;
  reasonCode: CouponValidationReasonCode;
  reason: string;
  identityConflict?: boolean;
};

export type SkippedPromotionInfo = {
  couponId: number;
  code: string;
  name: string;
  isAutomatic: boolean;
  potentialSavings: number;
  reason: string;
};

export type AutomaticPromoHint = {
  couponId: number;
  name: string;
  message: string;
};

export type DiscountEvaluationResult = {
  /** Raw cart product subtotal (sum of unitPrice * quantity) in XAF. */
  subtotal: number;
  /** Discounted product subtotal (Math.max(0, subtotal - productDiscount)) in XAF. */
  discountedSubtotal: number;
  /** Total quantity of items across all cart lines. */
  totalQuantity: number;
  /** Combined eligible subtotal covered by the applied product promotions. */
  eligibleSubtotal: number;
  /** Total product discount applied in XAF (never exceeds subtotal, >= 0). */
  productDiscount: number;
  /** Breakdown of product discount from automatic promotions. */
  automaticDiscount: number;
  /** Breakdown of product discount from entered coupon codes. */
  manualDiscount: number;
  /** Base delivery fee before shipping promotions / thresholds. */
  baseDeliveryFee: number;
  /** Delivery charge waived by promotions or store free-delivery threshold. */
  shippingDiscount: number;
  /** Final delivery charge payable (always baseDeliveryFee - shippingDiscount >= 0). */
  deliveryFee: number;
  /** Reason shipping is 0 if waived. */
  freeDeliveryReason: "pickup" | "coupon" | "threshold" | null;
  /** Final total payable (Math.max(0, subtotal - productDiscount + deliveryFee)). */
  total: number;
  /** Promotions actually applied to this order in application order. */
  appliedPromotions: AppliedPromotionSnapshot[];
  /** Manual coupon codes accepted and applied. */
  appliedCodes: string[];
  /** Manual codes entered that did not qualify with clear user-facing reasons. */
  rejectedCodes: RejectedCouponInfo[];
  /** Valid promotions excluded by non-stackable / better-value rules. */
  skippedPromotions: SkippedPromotionInfo[];
  /** True when a first-order code is previewed on /cart without email/phone yet. */
  pendingVerificationCodes: string[];
  /** Informational note for pending first-order identity check at checkout. */
  pendingVerificationNote: string | null;
  /** True if supplied customer email/phone maps to a conflicting user account. */
  identityConflict: boolean;
  /** Optional closest automatic promotion progress message. */
  automaticHint: AutomaticPromoHint | null;
};

export type SerializedCoupon = {
  id: number;
  name: string;
  code: string;
  title: string;
  description: string;
  type: CouponType;
  discountMode: DiscountMode;
  value: number;
  discountValue: number;
  currency: string;
  isAutomatic: boolean;
  status: CouponStoredStatus;
  effectiveStatus: CouponEffectiveStatus;
  startsAt: string | null;
  expiresAt: string | null;
  minSubtotal: number;
  minQuantity: number;
  maxDiscount: number | null;
  usageLimit: number;
  perCustomerLimit: number;
  timesUsed: number;
  isStackable: boolean;
  priority: number;
  appliesTo: AppliesToScope;
  eligibleProductIds: number[];
  eligibleCategoryIds: number[];
  eligibleCollectionIds: number[];
  eligibleVariantIds: number[];
  excludedProductIds: number[];
  excludedCategoryIds: number[];
  excludedCollectionIds: number[];
  eligibleDeliveryMethods: string[];
  customerEligibility: CustomerEligibility;
  eligibleCustomerIds: number[];
  customerEmail: string;
  isPublic: boolean;
  campaignName: string;
  bannerImageUrl: string;
  bannerPlacements: string[];
  tiers: DiscountTier[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CouponRedemptionRow = {
  id: number;
  couponId: number;
  couponCode: string;
  couponName: string;
  couponType: string;
  campaignName: string;
  orderId: number;
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
  customerEmail: string;
  customerPhone: string;
  discountAmount: number;
  shippingDiscount: number;
  orderSubtotal: number;
  orderTotal: number;
  isAutomatic: boolean;
  status: RedemptionStatus;
  reservedAt: string;
  redeemedAt: string | null;
  releasedAt: string | null;
  releaseReason: string;
  identityConflict: boolean;
  createdAt: string;
};

export type CouponPerformance = {
  couponId: number;
  /** Successful completed redemptions (`status = 'redeemed'`). */
  redemptionsCount: number;
  /** Active reservations on pending/unverified orders (`status = 'reserved'`). */
  reservedCount: number;
  /** Released reservations from cancelled/failed/refunded orders (`status = 'released'`). */
  releasedCount: number;
  /** Total validation/application attempts (`applied + failed + conflict`). */
  totalAttempts: number;
  /** Cart apply events (`outcome = 'applied'`). */
  appliedAttempts: number;
  /** Rejected validation attempts (`outcome = 'failed' | 'conflict'`). */
  failedAttempts: number;
  /** Identity conflict flags (`outcome = 'conflict'`). */
  conflictAttempts: number;
  /** Remaining global allowance (null = unlimited). */
  remainingAllowance: number | null;
  uniqueCustomers: number;
  totalProductDiscount: number;
  totalShippingDiscount: number;
  totalSavings: number;
  attributedRevenue: number;
  averageOrderValue: number;
  /** Conversion % = redeemed / appliedAttempts * 100 (null when no attempt baseline exists). */
  conversionRatePct: number | null;
  recentRedemptions: CouponRedemptionRow[];
};

export type TopCouponSummary = {
  couponId: number;
  code: string;
  name: string;
  type: CouponType;
  redeemed: number;
  reserved: number;
  totalSavings: number;
  revenue: number;
  conversionRatePct: number | null;
};

export type TopCampaignSummary = {
  campaignName: string;
  couponCount: number;
  redeemed: number;
  reserved: number;
  ordersCount: number;
  totalSavings: number;
  revenue: number;
};

export type CouponAnalyticsDashboard = {
  totalCoupons: number;
  activeCoupons: number;
  scheduledCoupons: number;
  expiredCoupons: number;
  draftCoupons: number;
  disabledCoupons: number;
  automaticCoupons: number;
  totalRedeemed: number;
  totalReserved: number;
  totalReleased: number;
  totalAttempts: number;
  totalFailedAttempts: number;
  totalConflictFlags: number;
  totalProductDiscount: number;
  totalShippingWaived: number;
  totalDiscountGranted: number;
  totalOrdersGenerated: number;
  totalAttributedRevenue: number;
  topCoupons: TopCouponSummary[];
  topCampaigns: TopCampaignSummary[];
  campaignNames: string[];
  performanceMap: Record<number, CouponPerformance>;
};

export const COUPON_TYPE_LABELS: Record<CouponType, string> = {
  percentage: "Percentage",
  fixed: "Fixed amount",
  first_order: "First-order / Welcome",
  free_delivery: "Free shipping",
  automatic: "Automatic",
};

export const COUPON_STATUS_LABELS: Record<CouponEffectiveStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  active: "Active",
  expired: "Expired",
  disabled: "Disabled",
};

export function parseDiscountNumber(
  discountValue: string | number | null | undefined,
  fallbackInt: number,
): number {
  if (discountValue !== null && discountValue !== undefined && discountValue !== "") {
    const parsed = Number(discountValue);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed * 100) / 100;
    }
  }
  return Number.isFinite(fallbackInt) && fallbackInt >= 0 ? fallbackInt : 0;
}

/**
 * Computes the real-time lifecycle status of a promotion from its stored status,
 * active flag, start timestamp, and expiry timestamp.
 */
export function computeCouponLifecycleStatus(
  coupon: {
    status?: string | null;
    isActive: boolean;
    startsAt?: Date | string | null;
    expiresAt?: Date | string | null;
  },
  now: Date = new Date(),
): CouponEffectiveStatus {
  const stored = (coupon.status || "").toLowerCase();
  if (stored === "draft") return "draft";
  if (!coupon.isActive || stored === "disabled") return "disabled";

  const expires = coupon.expiresAt ? new Date(coupon.expiresAt) : null;
  if (expires && !Number.isNaN(expires.getTime()) && expires.getTime() < now.getTime()) {
    return "expired";
  }

  const starts = coupon.startsAt ? new Date(coupon.startsAt) : null;
  if (starts && !Number.isNaN(starts.getTime()) && starts.getTime() > now.getTime()) {
    return "scheduled";
  }

  return "active";
}

export function formatDecimalValue(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, "");
}

/**
 * Exact integer-scaled percentage discount using round-half-up BigInt arithmetic
 * (eliminates floating-point drift on decimals like 12.5% or 7.75%).
 */
export function calculatePercentageAmount(eligibleSubtotal: number, percent: number): number {
  if (eligibleSubtotal <= 0 || percent <= 0) return 0;
  const clampedPercent = Math.min(100, Math.max(0, percent));
  const basisPoints = Math.round(clampedPercent * 100); // 100.00% -> 10000
  const numerator = BigInt(Math.round(eligibleSubtotal)) * BigInt(basisPoints) + BigInt(5000);
  const result = Number(numerator / BigInt(10000));
  return Math.min(Math.max(0, result), Math.round(eligibleSubtotal));
}

/**
 * Exact fixed-amount calculation in XAF with round-half-up clamping so discount
 * never exceeds eligible subtotal or drops below 0.
 */
export function calculateFixedAmount(eligibleSubtotal: number, fixedValue: number): number {
  if (eligibleSubtotal <= 0 || fixedValue <= 0) return 0;
  const scaled = Math.round(fixedValue * 100);
  const roundedXaf = Math.floor((scaled + 50) / 100);
  return Math.min(Math.max(0, roundedXaf), Math.round(eligibleSubtotal));
}

export function normalizeCouponCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 64);
}

export function parseCodeList(
  primary: string | null | undefined,
  extra?: string[] | null,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const clean = normalizeCouponCode(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  if (Array.isArray(extra)) {
    for (const c of extra) add(c);
  }
  add(primary);
  return out;
}
