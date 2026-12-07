"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Award,
  BarChart3,
  Calendar,
  Check,
  Copy,
  Download,
  Edit3,
  FileSpreadsheet,
  Image as ImageIcon,
  Layers,
  Lock,
  Percent,
  Plus,
  Search,
  ShoppingBag,
  Sparkles,
  Tag,
  Trash2,
  TrendingUp,
  Truck,
  UserCheck,
  Wallet,
  X,
} from "lucide-react";
import {
  deleteCouponAction,
  duplicateCouponAction,
  saveCouponAction,
  toggleCouponAction,
} from "@/lib/admin-actions";
import {
  COUPON_STATUS_LABELS,
  COUPON_TYPE_LABELS,
  DELIVERY_METHOD_OPTIONS,
  formatDecimalValue,
  type AppliesToScope,
  type CouponAnalyticsDashboard,
  type CouponEffectiveStatus,
  type CouponStoredStatus,
  type CouponType,
  type CustomerEligibility,
  type DiscountMode,
  type DiscountTier,
  type RedemptionStatus,
  type SerializedCoupon,
} from "@/lib/discount-types";
import type { SerializedPromoMedia } from "@/lib/promo-media-types";
import {
  SearchableMultiSelect,
  type MultiSelectOption,
} from "@/components/admin/searchable-multi-select";
import {
  PromoMediaFormCard,
  createEmptyPromoMediaDraft,
  serializedToPromoMediaDraft,
  type PromoMediaDraft,
} from "@/components/admin/promo-media-editor";
import { PromoMediaOverview } from "@/components/admin/promo-media-overview";
import { formatDate, formatDateTime, formatXAF } from "@/lib/utils";

type CatalogOptions = {
  products: MultiSelectOption[];
  categories: MultiSelectOption[];
  collections: MultiSelectOption[];
  variants: MultiSelectOption[];
  customers: MultiSelectOption[];
};

type FormDraft = {
  id: number | null;
  name: string;
  code: string;
  description: string;
  type: CouponType;
  discountMode: DiscountMode;
  discountValue: string;
  currency: string;
  isAutomatic: boolean;
  status: CouponStoredStatus;
  startsAt: string;
  expiresAt: string;
  minSubtotal: string;
  minQuantity: string;
  maxDiscount: string;
  usageLimit: string;
  perCustomerLimit: string;
  isStackable: boolean;
  priority: string;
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
  promotionalMedia: PromoMediaDraft[];
  tiers: DiscountTier[];
};

type DateFilterPreset =
  | "all"
  | "live_today"
  | "starting_soon"
  | "expiring_7d"
  | "expired"
  | "no_expiry";

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function emptyDraft(): FormDraft {
  return {
    id: null,
    name: "",
    code: "",
    description: "",
    type: "percentage",
    discountMode: "percentage",
    discountValue: "10",
    currency: "XAF",
    isAutomatic: false,
    status: "active",
    startsAt: "",
    expiresAt: "",
    minSubtotal: "0",
    minQuantity: "0",
    maxDiscount: "",
    usageLimit: "0",
    perCustomerLimit: "0",
    isStackable: false,
    priority: "0",
    appliesTo: "all",
    eligibleProductIds: [],
    eligibleCategoryIds: [],
    eligibleCollectionIds: [],
    eligibleVariantIds: [],
    excludedProductIds: [],
    excludedCategoryIds: [],
    excludedCollectionIds: [],
    eligibleDeliveryMethods: [],
    customerEligibility: "all",
    eligibleCustomerIds: [],
    customerEmail: "",
    isPublic: true,
    campaignName: "",
    bannerImageUrl: "",
    bannerPlacements: [],
    promotionalMedia: [],
    tiers: [
      { minQty: 2, minSubtotal: 0, mode: "percentage", value: 5 },
      { minQty: 3, minSubtotal: 0, mode: "percentage", value: 10 },
    ],
  };
}

function couponToDraft(c: SerializedCoupon): FormDraft {
  return {
    id: c.id,
    name: c.name || c.title || c.code,
    code: c.code,
    description: c.description || "",
    type: c.type,
    discountMode: c.discountMode,
    discountValue: formatDecimalValue(c.discountValue),
    currency: c.currency || "XAF",
    isAutomatic: c.isAutomatic || c.type === "automatic",
    status: c.status,
    startsAt: toLocalDateTimeInput(c.startsAt),
    expiresAt: toLocalDateTimeInput(c.expiresAt),
    minSubtotal: String(c.minSubtotal || 0),
    minQuantity: String(c.minQuantity || 0),
    maxDiscount: c.maxDiscount && c.maxDiscount > 0 ? String(c.maxDiscount) : "",
    usageLimit: String(c.usageLimit || 0),
    perCustomerLimit: String(c.type === "first_order" ? 1 : c.perCustomerLimit || 0),
    isStackable: Boolean(c.isStackable),
    priority: String(c.priority || 0),
    appliesTo: c.appliesTo,
    eligibleProductIds: [...c.eligibleProductIds],
    eligibleCategoryIds: [...c.eligibleCategoryIds],
    eligibleCollectionIds: [...c.eligibleCollectionIds],
    eligibleVariantIds: [...c.eligibleVariantIds],
    excludedProductIds: [...c.excludedProductIds],
    excludedCategoryIds: [...c.excludedCategoryIds],
    excludedCollectionIds: [...c.excludedCollectionIds],
    eligibleDeliveryMethods: [...c.eligibleDeliveryMethods],
    customerEligibility: c.type === "first_order" ? "first_order" : c.customerEligibility,
    eligibleCustomerIds: [...c.eligibleCustomerIds],
    customerEmail: c.customerEmail || "",
    isPublic: Boolean(c.isPublic),
    campaignName: c.campaignName || "",
    bannerImageUrl: c.bannerImageUrl || "",
    bannerPlacements: [...(c.bannerPlacements ?? [])],
    promotionalMedia: [],
    tiers:
      c.tiers.length > 0
        ? c.tiers.map((t) => ({ ...t }))
        : [{ minQty: 3, minSubtotal: 0, mode: "percentage", value: 10 }],
  };
}

function generateRandomCode(prefix = "OSSZ"): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}${suffix}`;
}

function statusBadgeTone(status: CouponEffectiveStatus): string {
  switch (status) {
    case "active":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "scheduled":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "draft":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "expired":
      return "border-red-200 bg-red-50 text-red-700";
    case "disabled":
    default:
      return "border-line bg-accent-soft text-ink-soft";
  }
}

function typeBadgeMeta(type: CouponType) {
  switch (type) {
    case "percentage":
      return { Icon: Percent, label: "Percentage", tone: "bg-[#f5f2ee] text-ink border-line" };
    case "fixed":
      return { Icon: Wallet, label: "Fixed amount", tone: "bg-[#f5f2ee] text-ink border-line" };
    case "first_order":
      return {
        Icon: UserCheck,
        label: "First-order",
        tone: "bg-[#fbf4ed] text-accent border-accent/25",
      };
    case "free_delivery":
      return {
        Icon: Truck,
        label: "Free shipping",
        tone: "bg-emerald-50/70 text-emerald-900 border-emerald-200/80",
      };
    case "automatic":
      return { Icon: Sparkles, label: "Automatic", tone: "bg-ink text-white border-ink" };
  }
}

function formatCouponValueSummary(c: SerializedCoupon): { primary: string; secondary?: string } {
  if (c.type === "free_delivery" || c.discountMode === "free_shipping") {
    const methods =
      c.eligibleDeliveryMethods.length === 0
        ? "All delivery methods"
        : c.eligibleDeliveryMethods
            .map((m) =>
              m === "douala_local" ? "Douala local" : m === "national" ? "National" : "Pickup",
            )
            .join(", ");
    return { primary: "Free shipping", secondary: methods };
  }

  if (c.discountMode === "tiered") {
    if (c.tiers.length === 0) return { primary: "Tiered (unconfigured)" };
    const top = c.tiers[c.tiers.length - 1];
    const topLabel =
      top.mode === "percentage"
        ? `Up to ${formatDecimalValue(top.value)}% off`
        : `Up to ${formatXAF(top.value)} off`;
    const first = c.tiers[0];
    const startLabel =
      first.minQty > 0
        ? `${c.tiers.length} tier${c.tiers.length > 1 ? "s" : ""} · from ${first.minQty}+ items`
        : `${c.tiers.length} tier${c.tiers.length > 1 ? "s" : ""} · from ${formatXAF(first.minSubtotal)}`;
    return { primary: topLabel, secondary: startLabel };
  }

  if (c.discountMode === "fixed") {
    return { primary: `${formatXAF(c.discountValue)} off`, secondary: c.currency || "XAF" };
  }

  return {
    primary: `${formatDecimalValue(c.discountValue)}% off`,
    secondary: c.maxDiscount && c.maxDiscount > 0 ? `Max ${formatXAF(c.maxDiscount)}` : undefined,
  };
}

function formatScopeSummary(c: SerializedCoupon): string[] {
  const parts: string[] = [];
  if (c.appliesTo === "all") parts.push("All products");
  else if (c.appliesTo === "products") parts.push(`${c.eligibleProductIds.length} product(s)`);
  else if (c.appliesTo === "categories") parts.push(`${c.eligibleCategoryIds.length} category(ies)`);
  else if (c.appliesTo === "collections") parts.push(`${c.eligibleCollectionIds.length} collection(s)`);
  else if (c.appliesTo === "variants") parts.push(`${c.eligibleVariantIds.length} variant(s)`);

  const excTotal =
    c.excludedProductIds.length +
    c.excludedCategoryIds.length +
    c.excludedCollectionIds.length;
  if (excTotal > 0) parts.push(`Excl. ${excTotal}`);

  if (c.minSubtotal > 0) parts.push(`Min ${formatXAF(c.minSubtotal)}`);
  if (c.minQuantity > 0) parts.push(`Min ${c.minQuantity} qty`);

  if (c.type === "first_order" || c.customerEligibility === "first_order") {
    parts.push("1st order only");
  } else if (c.customerEligibility === "registered") {
    parts.push("Signed-in only");
  } else if (c.customerEligibility === "returning") {
    parts.push("Returning only");
  } else if (c.customerEligibility === "specific" || c.customerEmail) {
    parts.push(
      c.customerEmail
        ? c.customerEmail
        : `${c.eligibleCustomerIds.length} customer(s)`,
    );
  }

  return parts;
}

export function CouponsManager({
  coupons,
  promoMedia = [],
  analytics,
  initialAnalyticsFilters,
  catalog,
  serverNowMs,
  activePromoProductsCount = 0,
}: {
  coupons: SerializedCoupon[];
  promoMedia?: SerializedPromoMedia[];
  analytics: CouponAnalyticsDashboard;
  initialAnalyticsFilters: {
    from: string;
    to: string;
    status: RedemptionStatus | "all";
    campaign: string;
  };
  catalog: CatalogOptions;
  serverNowMs: number;
  activePromoProductsCount?: number;
}) {
  const performanceMap = analytics.performanceMap;
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | CouponType>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | CouponEffectiveStatus>("all");
  const [datePreset, setDatePreset] = useState<DateFilterPreset>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // Analytics & Report Export Filters (§8 & §9)
  const [repFrom, setRepFrom] = useState(initialAnalyticsFilters.from);
  const [repTo, setRepTo] = useState(initialAnalyticsFilters.to);
  const [repStatus, setRepStatus] = useState<RedemptionStatus | "all">(
    initialAnalyticsFilters.status,
  );
  const [repCampaign, setRepCampaign] = useState(initialAnalyticsFilters.campaign || "all");
  const [repCouponId, setRepCouponId] = useState("all");
  const [repType, setRepType] = useState<"all" | CouponType>("all");

  function buildExportUrl(
    reportType: "coupons" | "coupon_redemptions",
    format: "csv" | "xls",
  ): string {
    const qs = new URLSearchParams({ type: reportType, format });
    if (repFrom) qs.set("from", repFrom);
    if (repTo) qs.set("to", repTo);
    if (repStatus !== "all") qs.set("status", repStatus);
    if (repCampaign !== "all") qs.set("campaign", repCampaign);
    if (repCouponId !== "all") qs.set("couponId", repCouponId);
    if (repType !== "all") qs.set("couponType", repType);
    return `/api/admin/export?${qs.toString()}`;
  }

  function applyServerAnalyticsRange() {
    const qs = new URLSearchParams();
    if (repFrom) qs.set("from", repFrom);
    if (repTo) qs.set("to", repTo);
    if (repStatus !== "all") qs.set("rStatus", repStatus);
    if (repCampaign !== "all") qs.set("campaign", repCampaign);
    const query = qs.toString();
    router.push(query ? `/admin/coupons?${query}` : "/admin/coupons");
  }

  function resetServerAnalyticsRange() {
    setRepFrom("");
    setRepTo("");
    setRepStatus("all");
    setRepCampaign("all");
    setRepCouponId("all");
    setRepType("all");
    router.push("/admin/coupons");
  }

  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<FormDraft>(emptyDraft);
  const [formError, setFormError] = useState("");
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [perfCouponId, setPerfCouponId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [showExclusions, setShowExclusions] = useState(false);

  useEffect(() => {
    if (!editorOpen && perfCouponId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditorOpen(false);
        setPerfCouponId(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editorOpen, perfCouponId]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const kpis = useMemo(() => {
    let active = 0;
    let scheduled = 0;
    let drafts = 0;
    let autoCount = 0;
    let totalRedemptions = 0;
    let totalSavings = 0;
    let totalShippingWaived = 0;
    let totalRevenue = 0;

    for (const c of coupons) {
      if (c.effectiveStatus === "active") active += 1;
      else if (c.effectiveStatus === "scheduled") scheduled += 1;
      else if (c.effectiveStatus === "draft") drafts += 1;
      if (c.isAutomatic) autoCount += 1;

      const perf = performanceMap[c.id];
      totalRedemptions += Math.max(c.timesUsed, perf?.redemptionsCount ?? 0);
      totalSavings += perf?.totalSavings ?? 0;
      totalShippingWaived += perf?.totalShippingDiscount ?? 0;
      totalRevenue += perf?.attributedRevenue ?? 0;
    }

    return {
      active,
      scheduled,
      drafts,
      autoCount,
      totalRedemptions,
      totalSavings,
      totalShippingWaived,
      totalRevenue,
    };
  }, [coupons, performanceMap]);

  const statusCounts = useMemo(() => {
    const counts: Record<"all" | CouponEffectiveStatus, number> = {
      all: coupons.length,
      active: 0,
      scheduled: 0,
      draft: 0,
      expired: 0,
      disabled: 0,
    };
    for (const c of coupons) counts[c.effectiveStatus] += 1;
    return counts;
  }, [coupons]);

  const filteredCoupons = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = serverNowMs;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const fromTs = dateFrom ? Date.parse(`${dateFrom}T00:00:00`) : null;
    const toTs = dateTo ? Date.parse(`${dateTo}T23:59:59`) : null;

    return coupons.filter((c) => {
      if (typeFilter !== "all" && c.type !== typeFilter) return false;
      if (statusFilter !== "all" && c.effectiveStatus !== statusFilter) return false;

      if (q) {
        const hay = `${c.name} ${c.code} ${c.description} ${COUPON_TYPE_LABELS[c.type]}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      const startTs = c.startsAt ? Date.parse(c.startsAt) : null;
      const expTs = c.expiresAt ? Date.parse(c.expiresAt) : null;

      if (datePreset === "live_today") {
        const started = startTs === null || startTs <= now;
        const notEnded = expTs === null || expTs >= now;
        if (!(started && notEnded && c.effectiveStatus === "active")) return false;
      } else if (datePreset === "starting_soon") {
        if (startTs === null || startTs <= now) return false;
      } else if (datePreset === "expiring_7d") {
        if (expTs === null || expTs < now || expTs > now + sevenDaysMs) return false;
      } else if (datePreset === "expired") {
        if (expTs === null || expTs >= now) return false;
      } else if (datePreset === "no_expiry") {
        if (expTs !== null) return false;
      }

      if (fromTs !== null && !Number.isNaN(fromTs)) {
        const refTs = expTs ?? startTs ?? Date.parse(c.createdAt);
        if (expTs !== null && expTs < fromTs) return false;
        if (expTs === null && refTs < fromTs && startTs !== null && startTs < fromTs) return false;
      }
      if (toTs !== null && !Number.isNaN(toTs)) {
        const refStart = startTs ?? Date.parse(c.createdAt);
        if (refStart > toTs) return false;
      }

      return true;
    });
  }, [coupons, dateFrom, datePreset, dateTo, search, serverNowMs, statusFilter, typeFilter]);

  const hasActiveFilters =
    search.trim() !== "" ||
    typeFilter !== "all" ||
    statusFilter !== "all" ||
    datePreset !== "all" ||
    dateFrom !== "" ||
    dateTo !== "";

  function resetFilters() {
    setSearch("");
    setTypeFilter("all");
    setStatusFilter("all");
    setDatePreset("all");
    setDateFrom("");
    setDateTo("");
  }

  function openCreate() {
    setDraft(emptyDraft());
    setFormError("");
    setShowExclusions(false);
    setEditorOpen(true);
  }

  const mediaCountByCouponId = useMemo(() => {
    const map = new Map<number, number>();
    for (const m of promoMedia) {
      map.set(m.couponId, (map.get(m.couponId) ?? 0) + 1);
    }
    return map;
  }, [promoMedia]);

  function openEdit(c: SerializedCoupon) {
    const next = couponToDraft(c);
    const attached = promoMedia
      .filter((m) => m.couponId === c.id)
      .map(serializedToPromoMediaDraft);
    next.promotionalMedia = attached;
    setDraft(next);
    setFormError("");
    setShowExclusions(
      next.excludedProductIds.length > 0 ||
        next.excludedCategoryIds.length > 0 ||
        next.excludedCollectionIds.length > 0,
    );
    setEditorOpen(true);
  }

  function selectType(nextType: CouponType) {
    setDraft((prev) => {
      const next: FormDraft = { ...prev, type: nextType };
      if (nextType === "percentage") {
        next.discountMode = "percentage";
        next.isAutomatic = false;
        if (prev.discountMode === "free_shipping" || prev.discountValue === "0") {
          next.discountValue = "15";
        }
      } else if (nextType === "fixed") {
        next.discountMode = "fixed";
        next.isAutomatic = false;
        if (prev.discountMode !== "fixed") next.discountValue = "5000";
      } else if (nextType === "first_order") {
        next.isAutomatic = false;
        next.customerEligibility = "first_order";
        next.perCustomerLimit = "1";
        if (next.discountMode !== "percentage" && next.discountMode !== "fixed") {
          next.discountMode = "percentage";
          next.discountValue = "10";
        }
      } else if (nextType === "free_delivery") {
        next.discountMode = "free_shipping";
        next.discountValue = "0";
        next.isAutomatic = false;
      } else if (nextType === "automatic") {
        next.isAutomatic = true;
        if (next.discountMode === "free_shipping") {
          next.discountMode = "percentage";
          next.discountValue = "10";
        }
      }
      return next;
    });
  }

  function handleSave(targetStatus?: CouponStoredStatus) {
    setFormError("");
    const effectiveStatus = targetStatus ?? draft.status;
    startTransition(async () => {
      const fd = new FormData();
      if (draft.id) fd.set("id", String(draft.id));
      fd.set("name", draft.name.trim());
      fd.set("code", draft.code.trim().toUpperCase());
      fd.set("description", draft.description.trim());
      fd.set("type", draft.type);
      fd.set("discountMode", draft.discountMode);
      fd.set("discountValue", draft.discountValue || "0");
      fd.set("value", draft.discountValue || "0");
      fd.set("currency", draft.currency || "XAF");
      fd.set("isAutomatic", String(draft.type === "automatic"));
      fd.set("status", effectiveStatus);
      fd.set("startsAt", draft.startsAt ? new Date(draft.startsAt).toISOString() : "");
      fd.set("expiresAt", draft.expiresAt ? new Date(draft.expiresAt).toISOString() : "");
      fd.set("minSubtotal", draft.minSubtotal || "0");
      fd.set("minQuantity", draft.minQuantity || "0");
      fd.set("maxDiscount", draft.maxDiscount || "");
      fd.set("usageLimit", draft.usageLimit || "0");
      fd.set(
        "perCustomerLimit",
        draft.type === "first_order" ? "1" : draft.perCustomerLimit || "0",
      );
      fd.set("isStackable", String(draft.isStackable));
      fd.set("priority", draft.priority || "0");
      fd.set("appliesTo", draft.appliesTo);
      fd.set("eligibleProductIds", JSON.stringify(draft.eligibleProductIds));
      fd.set("eligibleCategoryIds", JSON.stringify(draft.eligibleCategoryIds));
      fd.set("eligibleCollectionIds", JSON.stringify(draft.eligibleCollectionIds));
      fd.set("eligibleVariantIds", JSON.stringify(draft.eligibleVariantIds));
      fd.set("excludedProductIds", JSON.stringify(draft.excludedProductIds));
      fd.set("excludedCategoryIds", JSON.stringify(draft.excludedCategoryIds));
      fd.set("excludedCollectionIds", JSON.stringify(draft.excludedCollectionIds));
      fd.set("eligibleDeliveryMethods", JSON.stringify(draft.eligibleDeliveryMethods));
      fd.set(
        "customerEligibility",
        draft.type === "first_order" ? "first_order" : draft.customerEligibility,
      );
      fd.set("eligibleCustomerIds", JSON.stringify(draft.eligibleCustomerIds));
      fd.set("customerEmail", draft.customerEmail.trim().toLowerCase());
      fd.set("isPublic", String(draft.isPublic));
      fd.set("campaignName", draft.campaignName.trim());
      fd.set("bannerImageUrl", draft.bannerImageUrl.trim());
      fd.set("bannerPlacements", JSON.stringify(draft.bannerPlacements));
      fd.set("promotionalMediaManaged", "1");
      const preparedMedia = draft.promotionalMedia
        .filter((m) => Boolean(m.mediaUrl.trim()))
        .map((m, i) => ({
          id: m.id,
          campaignName: m.campaignName.trim() || draft.campaignName.trim(),
          mediaType: m.mediaType,
          mediaUrl: m.mediaUrl.trim(),
          posterUrl: m.posterUrl.trim(),
          imagekitFileId: m.imagekitFileId.trim(),
          contentHash: m.contentHash.trim(),
          mimeType: m.mimeType.trim(),
          fileSize: m.fileSize || 0,
          width: m.width,
          height: m.height,
          altText: m.altText.trim(),
          heading: m.heading.trim(),
          description: m.description.trim(),
          displayLocations: m.displayLocations,
          showDesktop: m.showDesktop,
          showMobile: m.showMobile,
          sortOrder: Number.isFinite(m.sortOrder) ? m.sortOrder : i,
          priority: m.priority || 0,
          startsAt: m.startsAt ? new Date(m.startsAt).toISOString() : null,
          expiresAt: m.expiresAt ? new Date(m.expiresAt).toISOString() : null,
          isActive: m.isActive,
          destinationUrl: m.destinationUrl.trim(),
          ctaLabel: m.ctaLabel.trim(),
          ctaAction: m.ctaAction,
          mutedAutoplay: m.mutedAutoplay,
          showControls: m.showControls,
        }));
      fd.set("promotionalMedia", JSON.stringify(preparedMedia));
      fd.set("tiers", JSON.stringify(draft.tiers));

      const res = await saveCouponAction({ ok: false, message: "" }, fd);
      if (!res.ok) {
        setFormError(res.message);
        return;
      }
      setEditorOpen(false);
      setToast({ ok: true, text: res.message });
      router.refresh();
    });
  }

  function handleToggle(c: SerializedCoupon) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("id", String(c.id));
      fd.set("isActive", String(c.isActive));
      const res = await toggleCouponAction(fd);
      setToast({ ok: res.ok, text: res.message });
      router.refresh();
    });
  }

  function handleDuplicate(c: SerializedCoupon) {
    startTransition(async () => {
      const res = await duplicateCouponAction(c.id);
      setToast({ ok: res.ok, text: res.message });
      router.refresh();
    });
  }

  function handleDelete(id: number) {
    startTransition(async () => {
      const res = await deleteCouponAction(id);
      setConfirmDeleteId(null);
      if (perfCouponId === id) setPerfCouponId(null);
      setToast({ ok: res.ok, text: res.message });
      router.refresh();
    });
  }

  function copyCode(c: SerializedCoupon) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(c.code).catch(() => {});
    }
    setCopiedId(c.id);
    window.setTimeout(() => setCopiedId((prev) => (prev === c.id ? null : prev)), 1800);
  }

  const activePerfCoupon = perfCouponId ? coupons.find((c) => c.id === perfCouponId) ?? null : null;
  const activePerfStats = activePerfCoupon ? performanceMap[activePerfCoupon.id] : null;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line/80 pb-6">
        <div>
          <p className="eyebrow">Business · Promotions &amp; Loyalty</p>
          <h1 className="display mt-1 text-3xl text-ink sm:text-4xl">Discounts &amp; coupons</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-soft">
            Manage percentage, fixed-amount, first-order welcome, free shipping, and automatic cart
            promotions feeding checkout,{" "}
            <Link href="/offers-rewards" className="text-accent link-underline">
              /offers-rewards
            </Link>
            , and the OSSZ AI Concierge.
          </p>
          <div className="mt-3 flex flex-wrap gap-3 text-xs">
            <Link href="/offers-rewards" target="_blank" className="text-accent link-underline">
              Preview Offers &amp; Rewards ↗
            </Link>
            <Link href="/admin/products" className="text-ink-soft link-underline">
              Product promos ({activePromoProductsCount} active)
            </Link>
            <Link href="/admin/homepage" className="text-ink-soft link-underline">
              Campaign announcements
            </Link>
            <a href="#promotional-media" className="text-ink-soft link-underline">
              Promotional media ({promoMedia.length}) ↓
            </a>
            <a href="#loyalty-config" className="text-ink-soft link-underline">
              Loyalty rules ↓
            </a>
          </div>
        </div>
        <button type="button" onClick={openCreate} className="btn btn-primary shrink-0">
          <Plus className="h-4 w-4" />
          Create coupon
        </button>
      </header>

      {/* Feedback Toast */}
      {toast ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            toast.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="rounded-md p-1 hover:bg-black/5"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* KPI Row (§8 Coupon Analytics Overview) */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="admin-kpi admin-kpi-accent">
          <div className="flex items-center justify-between text-white/70">
            <span className="text-[0.66rem] font-medium uppercase tracking-[0.15em]">
              Active / Total
            </span>
            <Tag className="h-4 w-4 text-white/60" />
          </div>
          <p className="display mt-3 text-3xl text-white">
            {analytics.activeCoupons}
            <span className="text-lg text-white/60"> / {analytics.totalCoupons}</span>
          </p>
          <p className="mt-1.5 text-[0.7rem] text-white/75">
            {analytics.scheduledCoupons} scheduled · {analytics.expiredCoupons} expired ·{" "}
            {analytics.draftCoupons} draft
          </p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between text-muted">
            <span className="text-[0.66rem] font-medium uppercase tracking-[0.15em]">
              Redeemed
            </span>
            <BarChart3 className="h-4 w-4 text-accent" />
          </div>
          <p className="display mt-3 text-3xl text-ink">{analytics.totalRedeemed}</p>
          <p className="mt-1.5 text-[0.7rem] text-muted">
            {analytics.totalReserved} reserved · {analytics.totalReleased} released
          </p>
        </div>

        <div className="admin-kpi admin-kpi-warm">
          <div className="flex items-center justify-between text-muted">
            <span className="text-[0.66rem] font-medium uppercase tracking-[0.15em]">
              Discount granted
            </span>
            <Percent className="h-4 w-4 text-accent" />
          </div>
          <p className="display mt-3 text-2xl text-ink sm:text-3xl">
            {formatXAF(analytics.totalDiscountGranted)}
          </p>
          <p className="mt-1.5 text-[0.7rem] text-muted">
            Incl. {formatXAF(analytics.totalShippingWaived)} shipping waived
          </p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between text-muted">
            <span className="text-[0.66rem] font-medium uppercase tracking-[0.15em]">
              Coupon orders
            </span>
            <ShoppingBag className="h-4 w-4 text-accent" />
          </div>
          <p className="display mt-3 text-3xl text-ink">{analytics.totalOrdersGenerated}</p>
          <p className="mt-1.5 text-[0.7rem] text-muted">
            {analytics.totalAttempts} attempts · {analytics.totalFailedAttempts} failed
            {analytics.totalConflictFlags > 0
              ? ` · ${analytics.totalConflictFlags} conflict`
              : ""}
          </p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between text-muted">
            <span className="text-[0.66rem] font-medium uppercase tracking-[0.15em]">
              Coupon revenue
            </span>
            <Wallet className="h-4 w-4 text-accent" />
          </div>
          <p className="display mt-3 text-2xl text-ink sm:text-3xl">
            {formatXAF(analytics.totalAttributedRevenue)}
          </p>
          <p className="mt-1.5 text-[0.7rem] text-muted">
            Verified paid/delivered orders ({kpis.autoCount} auto)
          </p>
        </div>
      </section>

      {/* Top Coupons & Best-Performing Campaigns (§8) */}
      {analytics.topCoupons.length > 0 || analytics.topCampaigns.length > 0 ? (
        <section className="grid gap-4 lg:grid-cols-2">
          <div className="card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="eyebrow flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-accent" />
                Most frequently used coupons
              </p>
              <span className="text-[0.68rem] text-muted">Top {analytics.topCoupons.length}</span>
            </div>
            {analytics.topCoupons.length === 0 ? (
              <p className="mt-3 text-xs text-muted">No redemptions in selected period.</p>
            ) : (
              <ul className="mt-3 divide-y divide-line/60 text-xs">
                {analytics.topCoupons.map((tc) => (
                  <li key={tc.couponId} className="flex items-center justify-between gap-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => setPerfCouponId(tc.couponId)}
                      className="min-w-0 cursor-pointer text-left hover:text-accent"
                    >
                      <span className="font-mono font-semibold text-ink">{tc.code}</span>
                      <span className="ml-2 text-muted">{tc.name}</span>
                    </button>
                    <div className="shrink-0 text-right">
                      <span className="font-medium text-ink">
                        {tc.redeemed} redeemed
                        {tc.reserved > 0 ? ` · ${tc.reserved} res.` : ""}
                      </span>
                      <span className="block text-[0.68rem] text-muted">
                        {formatXAF(tc.revenue)} rev · −{formatXAF(tc.totalSavings)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="eyebrow flex items-center gap-1.5">
                <Award className="h-3.5 w-3.5 text-accent" />
                Best-performing campaigns
              </p>
              <span className="text-[0.68rem] text-muted">By revenue</span>
            </div>
            {analytics.topCampaigns.length === 0 ? (
              <p className="mt-3 text-xs text-muted">No campaign activity in selected period.</p>
            ) : (
              <ul className="mt-3 divide-y divide-line/60 text-xs">
                {analytics.topCampaigns.map((camp) => (
                  <li
                    key={camp.campaignName}
                    className="flex items-center justify-between gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <span className="truncate font-medium text-ink">{camp.campaignName}</span>
                      <span className="block text-[0.68rem] text-muted">
                        {camp.couponCount} coupon{camp.couponCount === 1 ? "" : "s"} ·{" "}
                        {camp.ordersCount} order{camp.ordersCount === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="shrink-0 text-right">
                      <span className="font-medium text-ink">{formatXAF(camp.revenue)}</span>
                      <span className="block text-[0.68rem] text-emerald-800">
                        {camp.redeemed} redeemed · −{formatXAF(camp.totalSavings)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : null}

      {/* Analytics Date-Range & Filterable CSV / Excel Reports (§9) */}
      <details className="card p-4 sm:p-5">
        <summary className="cursor-pointer text-xs font-semibold uppercase tracking-[0.14em] text-ink">
          <span className="inline-flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-accent" />
            Analytics period, reports &amp; CSV / Excel exports
            {initialAnalyticsFilters.from ||
            initialAnalyticsFilters.to ||
            initialAnalyticsFilters.status !== "all" ||
            initialAnalyticsFilters.campaign !== "all" ? (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.62rem] font-normal text-accent">
                Filtered
              </span>
            ) : null}
          </span>
          <span className="text-accent">Configure</span>
        </summary>
        <div className="mt-4 space-y-4 border-t border-line/60 pt-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <div>
              <label className="label" htmlFor="rep-from">From date</label>
              <input
                id="rep-from"
                type="date"
                value={repFrom}
                onChange={(e) => setRepFrom(e.target.value)}
                className="field !py-1.5 !text-xs"
              />
            </div>
            <div>
              <label className="label" htmlFor="rep-to">To date</label>
              <input
                id="rep-to"
                type="date"
                value={repTo}
                onChange={(e) => setRepTo(e.target.value)}
                className="field !py-1.5 !text-xs"
              />
            </div>
            <div>
              <label className="label" htmlFor="rep-status">Redemption status</label>
              <select
                id="rep-status"
                value={repStatus}
                onChange={(e) => setRepStatus(e.target.value as RedemptionStatus | "all")}
                className="field !py-1.5 !text-xs"
              >
                <option value="all">All statuses</option>
                <option value="redeemed">Redeemed (verified)</option>
                <option value="reserved">Reserved (pending)</option>
                <option value="released">Released (cancelled/failed)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rep-coupon">Coupon</label>
              <select
                id="rep-coupon"
                value={repCouponId}
                onChange={(e) => setRepCouponId(e.target.value)}
                className="field !py-1.5 !text-xs"
              >
                <option value="all">All coupons</option>
                {coupons.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rep-campaign">Campaign</label>
              <select
                id="rep-campaign"
                value={repCampaign}
                onChange={(e) => setRepCampaign(e.target.value)}
                className="field !py-1.5 !text-xs"
              >
                <option value="all">All campaigns</option>
                {analytics.campaignNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rep-type">Coupon type</label>
              <select
                id="rep-type"
                value={repType}
                onChange={(e) => setRepType(e.target.value as "all" | CouponType)}
                className="field !py-1.5 !text-xs"
              >
                <option value="all">All types</option>
                <option value="percentage">Percentage</option>
                <option value="fixed">Fixed amount</option>
                <option value="first_order">First-order</option>
                <option value="free_delivery">Free shipping</option>
                <option value="automatic">Automatic</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={applyServerAnalyticsRange}
                className="btn btn-primary btn-sm"
              >
                Update analytics
              </button>
              <button
                type="button"
                onClick={resetServerAnalyticsRange}
                className="btn btn-ghost btn-sm"
              >
                Reset
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href={buildExportUrl("coupons", "csv")}
                className="btn btn-secondary btn-sm"
              >
                <Download className="h-3.5 w-3.5" />
                Performance CSV
              </a>
              <a
                href={buildExportUrl("coupons", "xls")}
                className="btn btn-secondary btn-sm"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Performance Excel
              </a>
              <a
                href={buildExportUrl("coupon_redemptions", "csv")}
                className="btn btn-secondary btn-sm"
              >
                <Download className="h-3.5 w-3.5" />
                Redemptions CSV
              </a>
              <a
                href={buildExportUrl("coupon_redemptions", "xls")}
                className="btn btn-secondary btn-sm"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Redemptions Excel
              </a>
            </div>
          </div>
        </div>
      </details>

      {/* Filters Toolbar */}
      <section className="card space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "active", "scheduled", "draft", "expired", "disabled"] as const).map((st) => {
            const active = statusFilter === st;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`chip cursor-pointer ${
                  active ? "!border-ink !bg-ink !text-white" : "hover:!border-ink/40"
                }`}
              >
                <span>{st === "all" ? "All" : COUPON_STATUS_LABELS[st]}</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[0.65rem] ${
                    active ? "bg-white/20 text-white" : "bg-accent-soft text-ink-soft"
                  }`}
                >
                  {statusCounts[st]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, code, or description…"
              className="field !pl-9"
              aria-label="Search coupons"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as "all" | CouponType)}
            className="field"
            aria-label="Filter by coupon type"
          >
            <option value="all">All promotion types</option>
            <option value="percentage">Percentage off</option>
            <option value="fixed">Fixed amount (XAF)</option>
            <option value="first_order">First-order / Welcome</option>
            <option value="free_delivery">Free shipping</option>
            <option value="automatic">Automatic cart discount</option>
          </select>

          <select
            value={datePreset}
            onChange={(e) => setDatePreset(e.target.value as DateFilterPreset)}
            className="field"
            aria-label="Filter by schedule date"
          >
            <option value="all">All dates</option>
            <option value="live_today">Active today</option>
            <option value="starting_soon">Starting in the future</option>
            <option value="expiring_7d">Expiring within 7 days</option>
            <option value="expired">Expired</option>
            <option value="no_expiry">No expiry date</option>
          </select>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={resetFilters}
              className="btn btn-ghost btn-sm whitespace-nowrap"
            >
              Reset filters
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line/60 pt-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider">
            <Calendar className="h-3.5 w-3.5" />
            Date range
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Filter from date"
              className="field !w-auto !py-1.5 !text-xs"
            />
            <span>to</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Filter to date"
              className="field !w-auto !py-1.5 !text-xs"
            />
          </div>
          <span className="ml-auto text-[0.72rem]">
            Showing <strong className="text-ink">{filteredCoupons.length}</strong> of{" "}
            {coupons.length}
          </span>
        </div>
      </section>

      {/* Desktop Table & Mobile Cards */}
      {filteredCoupons.length === 0 ? (
        <div className="card flex flex-col items-center gap-3 px-6 py-16 text-center">
          <Tag className="h-7 w-7 text-muted" />
          <h3 className="display text-2xl">
            {coupons.length === 0 ? "No promotions yet" : "No promotions match these filters"}
          </h3>
          <p className="max-w-md text-sm text-ink-soft">
            {coupons.length === 0
              ? "Create your first percentage, fixed-amount, welcome, free shipping, or automatic cart discount."
              : "Adjust your search query, status pill, promotion type, or date range."}
          </p>
          {hasActiveFilters ? (
            <button type="button" onClick={resetFilters} className="btn btn-secondary btn-sm mt-2">
              Clear filters
            </button>
          ) : (
            <button type="button" onClick={openCreate} className="btn btn-primary btn-sm mt-2">
              Create coupon
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[940px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase text-muted">
                  <th>Promotion</th>
                  <th>Type</th>
                  <th>Value &amp; Scope</th>
                  <th>Redemptions</th>
                  <th>Schedule</th>
                  <th>Status</th>
                  <th>Enabled</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredCoupons.map((c) => {
                  const meta = typeBadgeMeta(c.type);
                  const TypeIcon = meta.Icon;
                  const val = formatCouponValueSummary(c);
                  const scopeTags = formatScopeSummary(c);
                  const perf = performanceMap[c.id];
                  const used = Math.max(c.timesUsed, perf?.redemptionsCount ?? 0);
                  const pct =
                    c.usageLimit > 0 ? Math.min(100, Math.round((used / c.usageLimit) * 100)) : 0;

                  return (
                    <tr key={c.id} className="border-b border-line/60 last:border-b-0">
                      <td className="max-w-[240px]">
                        <div className="font-medium text-ink">{c.name}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {c.isAutomatic ? (
                            <span className="inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[0.68rem] text-ink-soft">
                              Auto · {c.code}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => copyCode(c)}
                              title="Copy coupon code"
                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-[#fafafa] px-1.5 py-0.5 font-mono text-[0.7rem] font-medium text-ink hover:border-accent"
                            >
                              {c.code}
                              {copiedId === c.id ? (
                                <Check className="h-3 w-3 text-emerald-700" />
                              ) : (
                                <Copy className="h-2.5 w-2.5 text-muted" />
                              )}
                            </button>
                          )}
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[0.6rem] uppercase tracking-wide ${
                              c.isStackable
                                ? "bg-emerald-50 text-emerald-800"
                                : "bg-accent-soft text-muted"
                            }`}
                          >
                            {c.isStackable ? "Stackable" : "Non-stackable"}
                          </span>
                          {!c.isAutomatic && !c.isPublic ? (
                            <span
                              title="Hidden from public /offers-rewards listing"
                              className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[0.6rem] uppercase tracking-wide text-amber-900"
                            >
                              <Lock className="h-2.5 w-2.5" />
                              Private
                            </span>
                          ) : null}
                          {(mediaCountByCouponId.get(c.id) ?? 0) > 0 ? (
                            <span
                              title="Attached promotional media assets"
                              className="inline-flex items-center gap-0.5 rounded-full border border-accent/25 bg-[#fbf7f3] px-1.5 py-0.5 text-[0.6rem] text-accent"
                            >
                              <ImageIcon className="h-2.5 w-2.5" />
                              {mediaCountByCouponId.get(c.id)} media
                            </span>
                          ) : null}
                        </div>
                        {c.description ? (
                          <p className="mt-1 truncate text-[0.7rem] text-muted" title={c.description}>
                            {c.description}
                          </p>
                        ) : null}
                      </td>

                      <td>
                        <span
                          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[0.68rem] font-medium ${meta.tone}`}
                        >
                          <TypeIcon className="h-3 w-3" />
                          {meta.label}
                        </span>
                      </td>

                      <td className="max-w-[230px]">
                        <div className="font-medium text-ink">{val.primary}</div>
                        {val.secondary ? (
                          <div className="text-[0.72rem] text-muted">{val.secondary}</div>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-1">
                          {scopeTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded border border-line/80 bg-[#fafafa] px-1.5 py-0.5 text-[0.62rem] text-ink-soft"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td>
                        <div className="text-xs font-medium text-ink">
                          {used}
                          {c.usageLimit > 0 ? ` / ${c.usageLimit}` : " / ∞"}
                        </div>
                        {c.usageLimit > 0 ? (
                          <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-accent-soft">
                            <div
                              className={`h-full rounded-full ${
                                pct >= 100 ? "bg-red-500" : "bg-accent"
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        ) : null}
                        {(perf?.reservedCount ?? 0) > 0 ? (
                          <div className="mt-0.5 text-[0.65rem] text-amber-800">
                            {perf.reservedCount} reserved
                          </div>
                        ) : null}
                        {c.perCustomerLimit > 0 ? (
                          <div className="mt-0.5 text-[0.65rem] text-muted">
                            {c.perCustomerLimit}/customer
                          </div>
                        ) : null}
                        {(perf?.totalSavings ?? 0) > 0 ? (
                          <div className="mt-0.5 text-[0.65rem] text-emerald-800">
                            {formatXAF(perf.totalSavings)} saved
                          </div>
                        ) : null}
                      </td>

                      <td className="whitespace-nowrap text-xs text-ink-soft">
                        <div>
                          <span className="text-muted">Start: </span>
                          {c.startsAt ? formatDate(c.startsAt) : "Immediate"}
                        </div>
                        <div className="mt-0.5">
                          <span className="text-muted">End: </span>
                          {c.expiresAt ? formatDate(c.expiresAt) : "No expiry"}
                        </div>
                      </td>

                      <td>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[0.68rem] font-medium ${statusBadgeTone(
                            c.effectiveStatus,
                          )}`}
                        >
                          {COUPON_STATUS_LABELS[c.effectiveStatus]}
                        </span>
                      </td>

                      <td>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={c.isActive}
                          aria-label={`${c.isActive ? "Deactivate" : "Activate"} ${c.code}`}
                          disabled={pending}
                          onClick={() => handleToggle(c)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                            c.isActive ? "bg-ink" : "bg-line"
                          } ${pending ? "opacity-50" : ""}`}
                        >
                          <span
                            className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                              c.isActive ? "translate-x-6" : "translate-x-1"
                            }`}
                          />
                        </button>
                      </td>

                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setPerfCouponId(c.id)}
                            title="Performance & redemptions"
                            aria-label={`View performance for ${c.code}`}
                            className="rounded-lg p-2 text-ink-soft hover:bg-accent-soft hover:text-ink"
                          >
                            <BarChart3 className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(c)}
                            title="Edit promotion"
                            aria-label={`Edit ${c.code}`}
                            className="rounded-lg p-2 text-ink-soft hover:bg-accent-soft hover:text-ink"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicate(c)}
                            disabled={pending}
                            title="Duplicate as draft"
                            aria-label={`Duplicate ${c.code}`}
                            className="rounded-lg p-2 text-ink-soft hover:bg-accent-soft hover:text-ink"
                          >
                            <Copy className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(c.id)}
                            disabled={pending}
                            title="Delete promotion"
                            aria-label={`Delete ${c.code}`}
                            className="rounded-lg p-2 text-muted hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card List */}
          <div className="space-y-3 md:hidden">
            {filteredCoupons.map((c) => {
              const meta = typeBadgeMeta(c.type);
              const TypeIcon = meta.Icon;
              const val = formatCouponValueSummary(c);
              const scopeTags = formatScopeSummary(c);
              const perf = performanceMap[c.id];
              const used = Math.max(c.timesUsed, perf?.redemptionsCount ?? 0);

              return (
                <div key={c.id} className="card space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{c.name}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="rounded border border-line bg-[#fafafa] px-1.5 py-0.5 font-mono text-[0.7rem]">
                          {c.code}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[0.65rem] font-medium ${statusBadgeTone(
                            c.effectiveStatus,
                          )}`}
                        >
                          {COUPON_STATUS_LABELS[c.effectiveStatus]}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={c.isActive}
                      aria-label={`${c.isActive ? "Deactivate" : "Activate"} ${c.code}`}
                      disabled={pending}
                      onClick={() => handleToggle(c)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                        c.isActive ? "bg-ink" : "bg-line"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                          c.isActive ? "translate-x-6" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.66rem] font-medium ${meta.tone}`}
                    >
                      <TypeIcon className="h-3 w-3" />
                      {meta.label}
                    </span>
                    <span className="font-medium text-ink">{val.primary}</span>
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {scopeTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-line bg-[#fafafa] px-1.5 py-0.5 text-[0.62rem] text-ink-soft"
                      >
                        {tag}
                      </span>
                    ))}
                    <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[0.62rem] text-muted">
                      {c.isStackable ? "Stackable" : "Non-stackable"}
                    </span>
                  </div>

                  <div className="flex items-center justify-between border-t border-line/70 pt-2.5 text-xs text-muted">
                    <span>
                      Used: <strong className="text-ink">{used}</strong>
                      {c.usageLimit > 0 ? ` / ${c.usageLimit}` : ""}
                    </span>
                    <span>{c.expiresAt ? `Ends ${formatDate(c.expiresAt)}` : "No expiry"}</span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setPerfCouponId(c.id)}
                      className="btn btn-secondary btn-sm !px-2 !py-2 !text-[0.62rem]"
                    >
                      Stats
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(c)}
                      className="btn btn-secondary btn-sm !px-2 !py-2 !text-[0.62rem]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(c)}
                      className="btn btn-secondary btn-sm !px-2 !py-2 !text-[0.62rem]"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(c.id)}
                      className="btn btn-secondary btn-sm !border-red-200 !px-2 !py-2 !text-[0.62rem] !text-red-700 hover:!bg-red-600 hover:!text-white"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Embedded Promotional Media Overview Section (§7) */}
      <PromoMediaOverview
        mediaItems={promoMedia}
        couponOptions={coupons.map((c) => ({
          id: c.id,
          code: c.code,
          name: c.name,
          isAutomatic: c.isAutomatic,
        }))}
        onToast={(msg) => setToast(msg)}
      />

      {/* Delete Confirmation Modal */}
      {confirmDeleteId !== null ? (
        <div
          className="fixed inset-0 z-[95] flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete promotion"
        >
          <div className="card w-full max-w-md p-6">
            <h3 className="display text-2xl">Delete promotion?</h3>
            <p className="mt-2 text-sm text-ink-soft">
              This permanently removes the promotion and its redemption links. Existing orders keep
              their historical discount totals untouched.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => handleDelete(confirmDeleteId)}
                className="btn btn-sm !bg-red-700 !text-white hover:!bg-red-800"
              >
                {pending ? "Deleting…" : "Delete promotion"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Create / Edit Slide-Over Drawer */}
      {editorOpen ? (
        <div
          className="fixed inset-0 z-[90] flex justify-end bg-ink/45 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={draft.id ? "Edit promotion" : "Create promotion"}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditorOpen(false);
          }}
        >
          <div className="flex h-full w-full max-w-2xl flex-col bg-canvas shadow-2xl">
            <div className="flex items-center justify-between border-b border-line bg-paper px-5 py-4 sm:px-6">
              <div>
                <p className="eyebrow">{draft.id ? "Edit campaign" : "New campaign"}</p>
                <h2 className="display text-2xl text-ink">
                  {draft.id ? draft.name || draft.code : "Create promotion"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Close editor"
                className="rounded-lg p-2 text-muted hover:bg-accent-soft hover:text-ink"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-5 py-6 sm:px-6">
              {formError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs leading-relaxed text-red-800"
                >
                  {formError}
                </div>
              ) : null}

              {/* 1. Promotion Type */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  1 · Promotion type
                </h3>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {(
                    [
                      ["percentage", "Percentage", "e.g. SAVE15 (15% off)", Percent],
                      ["fixed", "Fixed amount", "e.g. OSSZ5000 off", Wallet],
                      ["first_order", "First-order", "New customers only", UserCheck],
                      ["free_delivery", "Free shipping", "Waive delivery fee", Truck],
                      ["automatic", "Automatic cart", "No code required", Sparkles],
                    ] as const
                  ).map(([value, title, sub, Icon]) => {
                    const active = draft.type === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => selectType(value)}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                          active
                            ? "border-ink bg-ink text-white"
                            : "border-line bg-paper text-ink hover:border-ink/40"
                        }`}
                      >
                        <Icon
                          className={`mt-0.5 h-4 w-4 shrink-0 ${
                            active ? "text-white" : "text-accent"
                          }`}
                        />
                        <span className="min-w-0">
                          <span className="block text-xs font-medium">{title}</span>
                          <span
                            className={`block text-[0.68rem] ${
                              active ? "text-white/75" : "text-muted"
                            }`}
                          >
                            {sub}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Identity */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  2 · Campaign details
                </h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="c-name">
                      Coupon / campaign name
                    </label>
                    <input
                      id="c-name"
                      value={draft.name}
                      onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                      placeholder={
                        draft.type === "automatic"
                          ? "Buy 3, Save 10%"
                          : draft.type === "first_order"
                            ? "Welcome First Order"
                            : "Seasonal Private Sale"
                      }
                      className="field"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="label" htmlFor="c-code">
                        {draft.type === "automatic"
                          ? "Internal key (optional)"
                          : "Unique coupon code"}
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            code: generateRandomCode(d.type === "automatic" ? "AUTO-" : "OSSZ"),
                          }))
                        }
                        className="mb-1 text-[0.68rem] font-medium text-accent hover:underline"
                      >
                        Generate
                      </button>
                    </div>
                    <input
                      id="c-code"
                      value={draft.code}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          code: e.target.value.toUpperCase().replace(/\s+/g, "-"),
                        }))
                      }
                      placeholder={draft.type === "automatic" ? "Auto-generated if blank" : "SAVE15"}
                      className="field font-mono uppercase tracking-wider"
                    />
                  </div>
                </div>
                <div>
                  <label className="label" htmlFor="c-campaign">
                    Campaign group name (optional — for analytics &amp; reports)
                  </label>
                  <input
                    id="c-campaign"
                    value={draft.campaignName}
                    onChange={(e) => setDraft((d) => ({ ...d, campaignName: e.target.value }))}
                    placeholder="e.g. Season 04 Launch, Festive VIP, Welcome Series"
                    className="field"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="c-desc">
                    Internal description / customer-facing note
                  </label>
                  <textarea
                    id="c-desc"
                    rows={2}
                    value={draft.description}
                    onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                    placeholder="Campaign notes, partner source, or usage terms…"
                    className="field"
                  />
                </div>
                {draft.type !== "automatic" && draft.customerEligibility !== "specific" ? (
                  <label className="flex items-center gap-2 text-xs text-ink-soft">
                    <input
                      type="checkbox"
                      checked={draft.isPublic}
                      onChange={(e) => setDraft((d) => ({ ...d, isPublic: e.target.checked }))}
                    />
                    <span>
                      List publicly on <span className="font-mono">/offers-rewards</span> (uncheck
                      for private/unlisted codes)
                    </span>
                  </label>
                ) : null}
              </div>

              {/* 3. Discount Value / Tiers / Delivery Methods */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  3 · Discount value &amp; rules
                </h3>

                {draft.type === "first_order" ? (
                  <div>
                    <span className="label">Welcome discount style</span>
                    <div className="mt-1 flex gap-2">
                      {(["percentage", "fixed"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              discountMode: m,
                              discountValue: m === "fixed" ? "5000" : "10",
                            }))
                          }
                          className={`chip cursor-pointer ${
                            draft.discountMode === m ? "!border-ink !bg-ink !text-white" : ""
                          }`}
                        >
                          {m === "percentage" ? "Percentage (%)" : "Fixed amount (XAF)"}
                        </button>
                      ))}
                    </div>
                    <p className="mt-2 rounded-lg border border-accent/20 bg-[#fbf7f3] px-3 py-2 text-[0.72rem] text-ink-soft">
                      Automatically verifies returning buyers across registered account ID, email
                      address, and normalized phone number — including secondary accounts. Limited
                      to <strong>1 qualifying order</strong> per customer.
                    </p>
                  </div>
                ) : null}

                {draft.type === "automatic" ? (
                  <div>
                    <span className="label">Automatic reward type</span>
                    <div className="mt-1 flex flex-wrap gap-2">
                      {(
                        [
                          ["percentage", "Percentage off"],
                          ["fixed", "Fixed amount (XAF)"],
                          ["tiered", "Buy more, save more (tiers)"],
                        ] as const
                      ).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              discountMode: m,
                              tiers:
                                m === "tiered" && d.tiers.length === 0
                                  ? [
                                      { minQty: 2, minSubtotal: 0, mode: "percentage", value: 5 },
                                      { minQty: 3, minSubtotal: 0, mode: "percentage", value: 10 },
                                    ]
                                  : d.tiers,
                            }))
                          }
                          className={`chip cursor-pointer ${
                            draft.discountMode === m ? "!border-ink !bg-ink !text-white" : ""
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {draft.type === "free_delivery" ? (
                  <div className="space-y-3">
                    <span className="label">Eligible delivery methods</span>
                    <p className="text-xs text-muted">
                      Leave all unchecked to waive delivery fees across every delivery method.
                    </p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {DELIVERY_METHOD_OPTIONS.map((opt) => {
                        const checked = draft.eligibleDeliveryMethods.includes(opt.value);
                        return (
                          <label
                            key={opt.value}
                            className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-xs ${
                              checked
                                ? "border-ink bg-[#fbf7f3] text-ink"
                                : "border-line bg-paper text-ink-soft"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const on = e.target.checked;
                                setDraft((d) => ({
                                  ...d,
                                  eligibleDeliveryMethods: on
                                    ? [...d.eligibleDeliveryMethods, opt.value]
                                    : d.eligibleDeliveryMethods.filter((v) => v !== opt.value),
                                }));
                              }}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : draft.discountMode === "tiered" ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="label mb-0">Tiered brackets (Buy more, save more)</span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            tiers: [
                              ...d.tiers,
                              {
                                minQty: (d.tiers[d.tiers.length - 1]?.minQty ?? 1) + 1,
                                minSubtotal: 0,
                                mode: "percentage",
                                value: (d.tiers[d.tiers.length - 1]?.value ?? 5) + 5,
                              },
                            ],
                          }))
                        }
                        className="text-xs font-medium text-accent hover:underline"
                      >
                        + Add tier
                      </button>
                    </div>
                    <div className="space-y-2">
                      {draft.tiers.map((tier, idx) => (
                        <div
                          key={idx}
                          className="grid items-end gap-2 rounded-xl border border-line bg-[#fafafa] p-3 sm:grid-cols-[1fr_1.2fr_1fr_1fr_auto]"
                        >
                          <div>
                            <label className="block text-[0.64rem] uppercase tracking-wider text-muted">
                              Min qty
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={tier.minQty}
                              onChange={(e) => {
                                const val = Math.max(0, Math.trunc(Number(e.target.value) || 0));
                                setDraft((d) => ({
                                  ...d,
                                  tiers: d.tiers.map((t, i) =>
                                    i === idx ? { ...t, minQty: val } : t,
                                  ),
                                }));
                              }}
                              className="field mt-1 !py-1.5 !text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[0.64rem] uppercase tracking-wider text-muted">
                              Min subtotal (XAF)
                            </label>
                            <input
                              type="number"
                              min={0}
                              step={500}
                              value={tier.minSubtotal}
                              onChange={(e) => {
                                const val = Math.max(0, Math.trunc(Number(e.target.value) || 0));
                                setDraft((d) => ({
                                  ...d,
                                  tiers: d.tiers.map((t, i) =>
                                    i === idx ? { ...t, minSubtotal: val } : t,
                                  ),
                                }));
                              }}
                              className="field mt-1 !py-1.5 !text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[0.64rem] uppercase tracking-wider text-muted">
                              Mode
                            </label>
                            <select
                              value={tier.mode}
                              onChange={(e) => {
                                const mode = e.target.value === "fixed" ? "fixed" : "percentage";
                                setDraft((d) => ({
                                  ...d,
                                  tiers: d.tiers.map((t, i) => (i === idx ? { ...t, mode } : t)),
                                }));
                              }}
                              className="field mt-1 !py-1.5 !text-xs"
                            >
                              <option value="percentage">% off</option>
                              <option value="fixed">XAF off</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[0.64rem] uppercase tracking-wider text-muted">
                              Value
                            </label>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              max={tier.mode === "percentage" ? 100 : undefined}
                              value={tier.value}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                setDraft((d) => ({
                                  ...d,
                                  tiers: d.tiers.map((t, i) =>
                                    i === idx ? { ...t, value: val } : t,
                                  ),
                                }));
                              }}
                              className="field mt-1 !py-1.5 !text-xs"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                tiers: d.tiers.filter((_, i) => i !== idx),
                              }))
                            }
                            aria-label="Remove tier"
                            className="rounded-lg p-2 text-muted hover:bg-red-50 hover:text-red-700"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="max-w-xs">
                      <label className="label" htmlFor="c-max-tiered">
                        Max discount cap (XAF, optional)
                      </label>
                      <input
                        id="c-max-tiered"
                        type="number"
                        min={0}
                        value={draft.maxDiscount}
                        onChange={(e) => setDraft((d) => ({ ...d, maxDiscount: e.target.value }))}
                        placeholder="No cap"
                        className="field"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <label className="label" htmlFor="c-value">
                        {draft.discountMode === "percentage"
                          ? "Discount percentage (%)"
                          : "Discount amount (XAF)"}
                      </label>
                      <input
                        id="c-value"
                        type="number"
                        min={0}
                        max={draft.discountMode === "percentage" ? 100 : undefined}
                        step={draft.discountMode === "percentage" ? "0.01" : "1"}
                        value={draft.discountValue}
                        onChange={(e) => setDraft((d) => ({ ...d, discountValue: e.target.value }))}
                        className="field"
                      />
                      <p className="mt-1 text-[0.66rem] text-muted">
                        {draft.discountMode === "percentage"
                          ? "Supports decimals (e.g. 12.5). Exact round-half-up."
                          : "Never exceeds eligible subtotal."}
                      </p>
                    </div>
                    <div>
                      <label className="label" htmlFor="c-currency">
                        Currency
                      </label>
                      <select
                        id="c-currency"
                        value={draft.currency}
                        onChange={(e) => setDraft((d) => ({ ...d, currency: e.target.value }))}
                        className="field"
                      >
                        <option value="XAF">XAF (FCFA)</option>
                      </select>
                    </div>
                    {draft.discountMode === "percentage" ? (
                      <div>
                        <label className="label" htmlFor="c-max">
                          Max discount (XAF, optional)
                        </label>
                        <input
                          id="c-max"
                          type="number"
                          min={0}
                          value={draft.maxDiscount}
                          onChange={(e) => setDraft((d) => ({ ...d, maxDiscount: e.target.value }))}
                          placeholder="No cap"
                          className="field"
                        />
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {/* 4. Product & Category Eligibility + Exclusions */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  4 · Product &amp; category eligibility
                </h3>
                <div>
                  <span className="label">Applies to</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {(
                      [
                        ["all", "All products"],
                        ["products", "Selected products"],
                        ["categories", "Selected categories"],
                        ["collections", "Selected collections"],
                        ["variants", "Selected variants"],
                      ] as const
                    ).map(([scope, label]) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, appliesTo: scope }))}
                        className={`chip cursor-pointer ${
                          draft.appliesTo === scope ? "!border-ink !bg-ink !text-white" : ""
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {draft.appliesTo === "products" ? (
                  <SearchableMultiSelect
                    id="ms-products"
                    label="Eligible products"
                    placeholder="Search and pick products…"
                    options={catalog.products}
                    selectedIds={draft.eligibleProductIds}
                    onChange={(ids) => setDraft((d) => ({ ...d, eligibleProductIds: ids }))}
                  />
                ) : null}

                {draft.appliesTo === "categories" ? (
                  <SearchableMultiSelect
                    id="ms-categories"
                    label="Eligible categories"
                    placeholder="Search and pick categories…"
                    options={catalog.categories}
                    selectedIds={draft.eligibleCategoryIds}
                    onChange={(ids) => setDraft((d) => ({ ...d, eligibleCategoryIds: ids }))}
                  />
                ) : null}

                {draft.appliesTo === "collections" ? (
                  <SearchableMultiSelect
                    id="ms-collections"
                    label="Eligible collections"
                    placeholder="Search and pick collections…"
                    options={catalog.collections}
                    selectedIds={draft.eligibleCollectionIds}
                    onChange={(ids) => setDraft((d) => ({ ...d, eligibleCollectionIds: ids }))}
                  />
                ) : null}

                {draft.appliesTo === "variants" ? (
                  <SearchableMultiSelect
                    id="ms-variants"
                    label="Eligible product variants"
                    placeholder="Search by product, size, colour, or SKU…"
                    options={catalog.variants}
                    selectedIds={draft.eligibleVariantIds}
                    onChange={(ids) => setDraft((d) => ({ ...d, eligibleVariantIds: ids }))}
                  />
                ) : null}

                <div className="border-t border-line/70 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowExclusions((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between text-xs font-medium text-ink-soft hover:text-ink"
                  >
                    <span>
                      Exclusion rules (e.g. exclude premium collections)
                      {draft.excludedProductIds.length +
                        draft.excludedCategoryIds.length +
                        draft.excludedCollectionIds.length >
                      0
                        ? ` · ${
                            draft.excludedProductIds.length +
                            draft.excludedCategoryIds.length +
                            draft.excludedCollectionIds.length
                          } active`
                        : ""}
                    </span>
                    <span className="text-accent">{showExclusions ? "Hide" : "Configure"}</span>
                  </button>

                  {showExclusions ? (
                    <div className="mt-4 space-y-4">
                      <SearchableMultiSelect
                        id="ms-exc-products"
                        label="Excluded products"
                        placeholder="Exclude specific products…"
                        options={catalog.products}
                        selectedIds={draft.excludedProductIds}
                        onChange={(ids) => setDraft((d) => ({ ...d, excludedProductIds: ids }))}
                        tone="exclusion"
                      />
                      <SearchableMultiSelect
                        id="ms-exc-categories"
                        label="Excluded categories"
                        placeholder="Exclude specific categories…"
                        options={catalog.categories}
                        selectedIds={draft.excludedCategoryIds}
                        onChange={(ids) => setDraft((d) => ({ ...d, excludedCategoryIds: ids }))}
                        tone="exclusion"
                      />
                      <SearchableMultiSelect
                        id="ms-exc-collections"
                        label="Excluded collections"
                        placeholder="Exclude specific collections…"
                        options={catalog.collections}
                        selectedIds={draft.excludedCollectionIds}
                        onChange={(ids) => setDraft((d) => ({ ...d, excludedCollectionIds: ids }))}
                        tone="exclusion"
                      />
                    </div>
                  ) : null}
                </div>
              </div>

              {/* 5. Minimum Requirements & Limits */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  5 · Minimum requirements &amp; limits
                </h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="c-min-sub">
                      Minimum subtotal (XAF)
                    </label>
                    <input
                      id="c-min-sub"
                      type="number"
                      min={0}
                      step={500}
                      value={draft.minSubtotal}
                      onChange={(e) => setDraft((d) => ({ ...d, minSubtotal: e.target.value }))}
                      className="field"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">0 = no minimum spend</p>
                  </div>
                  <div>
                    <label className="label" htmlFor="c-min-qty">
                      Minimum item quantity
                    </label>
                    <input
                      id="c-min-qty"
                      type="number"
                      min={0}
                      value={draft.minQuantity}
                      onChange={(e) => setDraft((d) => ({ ...d, minQuantity: e.target.value }))}
                      className="field"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">0 = any quantity</p>
                  </div>
                  <div>
                    <label className="label" htmlFor="c-usage">
                      Total redemption limit
                    </label>
                    <input
                      id="c-usage"
                      type="number"
                      min={0}
                      value={draft.usageLimit}
                      onChange={(e) => setDraft((d) => ({ ...d, usageLimit: e.target.value }))}
                      className="field"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">0 = unlimited total uses</p>
                  </div>
                  <div>
                    <label className="label" htmlFor="c-per-cust">
                      Per-customer limit
                    </label>
                    <input
                      id="c-per-cust"
                      type="number"
                      min={draft.type === "first_order" ? 1 : 0}
                      max={draft.type === "first_order" ? 1 : undefined}
                      disabled={draft.type === "first_order"}
                      value={draft.type === "first_order" ? "1" : draft.perCustomerLimit}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, perCustomerLimit: e.target.value }))
                      }
                      className="field disabled:bg-accent-soft disabled:text-muted"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">
                      {draft.type === "first_order"
                        ? "Locked to 1 order per customer (ID + email + phone)"
                        : "0 = unlimited per customer"}
                    </p>
                  </div>
                </div>
              </div>

              {/* 6. Customer Eligibility */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  6 · Customer eligibility
                </h3>
                <select
                  aria-label="Customer eligibility"
                  disabled={draft.type === "first_order"}
                  value={draft.type === "first_order" ? "first_order" : draft.customerEligibility}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      customerEligibility: e.target.value as CustomerEligibility,
                    }))
                  }
                  className="field disabled:bg-accent-soft"
                >
                  <option value="all">All customers (guests &amp; registered)</option>
                  <option value="first_order">First-time customers only (no prior orders)</option>
                  <option value="registered">Registered accounts only</option>
                  <option value="returning">Returning customers only (1+ prior orders)</option>
                  <option value="specific">Specific customer accounts (private reward)</option>
                </select>
                {draft.type !== "first_order" && draft.customerEligibility === "specific" ? (
                  <div className="space-y-3">
                    <SearchableMultiSelect
                      id="ms-customers"
                      label="Eligible customer accounts"
                      placeholder="Search customer name, email, or phone…"
                      options={catalog.customers}
                      selectedIds={draft.eligibleCustomerIds}
                      onChange={(ids) => setDraft((d) => ({ ...d, eligibleCustomerIds: ids }))}
                    />
                    <div>
                      <label className="label" htmlFor="c-cust-email">
                        Or restrict by specific email (optional)
                      </label>
                      <input
                        id="c-cust-email"
                        type="email"
                        value={draft.customerEmail}
                        onChange={(e) => setDraft((d) => ({ ...d, customerEmail: e.target.value }))}
                        placeholder="vip@example.com"
                        className="field"
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* 7. Schedule & Combination Rules */}
              <div className="card space-y-4 p-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                  7 · Schedule &amp; combination rules
                </h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="c-start">
                      Start date &amp; time (optional)
                    </label>
                    <input
                      id="c-start"
                      type="datetime-local"
                      value={draft.startsAt}
                      onChange={(e) => setDraft((d) => ({ ...d, startsAt: e.target.value }))}
                      className="field"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">
                      Future dates automatically show as Scheduled.
                    </p>
                  </div>
                  <div>
                    <label className="label" htmlFor="c-end">
                      Expiry date &amp; time (optional)
                    </label>
                    <input
                      id="c-end"
                      type="datetime-local"
                      value={draft.expiresAt}
                      onChange={(e) => setDraft((d) => ({ ...d, expiresAt: e.target.value }))}
                      className="field"
                    />
                    <p className="mt-1 text-[0.66rem] text-muted">
                      Past dates automatically lock as Expired.
                    </p>
                  </div>
                </div>

                <div>
                  <span className="label">Combination / stacking rule</span>
                  <div className="mt-1 grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, isStackable: false }))}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left text-xs ${
                        !draft.isStackable
                          ? "border-ink bg-[#fbf7f3] text-ink"
                          : "border-line bg-paper text-ink-soft"
                      }`}
                    >
                      <Layers className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                      <span>
                        <strong className="block">Non-stackable (Default)</strong>
                        <span className="text-[0.68rem] text-muted">
                          Cannot combine with other promotions. Best single discount wins.
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, isStackable: true }))}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left text-xs ${
                        draft.isStackable
                          ? "border-ink bg-[#fbf7f3] text-ink"
                          : "border-line bg-paper text-ink-soft"
                      }`}
                    >
                      <Layers className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                      <span>
                        <strong className="block">Stackable</strong>
                        <span className="text-[0.68rem] text-muted">
                          Can combine with other stackable coupons or automatic promos.
                        </span>
                      </span>
                    </button>
                  </div>
                </div>

                <div className="max-w-[200px]">
                  <label className="label" htmlFor="c-priority">
                    Priority tie-breaker
                  </label>
                  <input
                    id="c-priority"
                    type="number"
                    min={0}
                    value={draft.priority}
                    onChange={(e) => setDraft((d) => ({ ...d, priority: e.target.value }))}
                    className="field"
                  />
                  <p className="mt-1 text-[0.66rem] text-muted">Higher breaks equal-savings ties.</p>
                </div>
              </div>

              {/* 8. Dedicated Promotional Media & Infographics Section (Prompt 2) */}
              <div className="card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-ink">
                      <ImageIcon className="h-3.5 w-3.5 text-accent" />
                      8 · Promotional media &amp; infographics (optional)
                    </h3>
                    <p className="mt-1 text-[0.7rem] text-muted">
                      Upload banners, infographics (JPG, PNG, WebP, GIF via ImageKit) or videos
                      (MP4, WebM), preview before saving, and pick exact display locations.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        promotionalMedia: [
                          ...d.promotionalMedia,
                          createEmptyPromoMediaDraft(d.campaignName, d.id ?? undefined),
                        ],
                      }))
                    }
                    className="btn btn-secondary btn-sm shrink-0 !text-[0.65rem]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add media
                  </button>
                </div>

                {draft.promotionalMedia.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line bg-[#fafafa] px-4 py-6 text-center text-xs text-muted">
                    No promotional media attached to this coupon yet. Click{" "}
                    <strong className="text-ink">Add media</strong> to upload an infographic,
                    banner, or promotional video.
                  </p>
                ) : (
                  <div className="space-y-4">
                    {draft.promotionalMedia.map((mediaDraft, idx) => (
                      <PromoMediaFormCard
                        key={mediaDraft.clientKey}
                        value={mediaDraft}
                        indexLabel={`Media #${idx + 1}`}
                        isCouponAutomatic={draft.type === "automatic"}
                        onChange={(updated) =>
                          setDraft((d) => ({
                            ...d,
                            promotionalMedia: d.promotionalMedia.map((item) =>
                              item.clientKey === updated.clientKey ? updated : item,
                            ),
                          }))
                        }
                        onRemove={() =>
                          setDraft((d) => ({
                            ...d,
                            promotionalMedia: d.promotionalMedia.filter(
                              (item) => item.clientKey !== mediaDraft.clientKey,
                            ),
                          }))
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-paper px-5 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleSave("draft")}
                  className="btn btn-secondary btn-sm"
                >
                  Save as draft
                </button>
                {draft.id && draft.status === "disabled" ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => handleSave("disabled")}
                    className="btn btn-secondary btn-sm"
                  >
                    Save disabled
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleSave("active")}
                  className="btn btn-primary btn-sm"
                >
                  {pending ? "Saving…" : draft.id ? "Save & activate" : "Create & activate"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Performance Slide-Over Drawer */}
      {activePerfCoupon && activePerfStats ? (
        <div
          className="fixed inset-0 z-[90] flex justify-end bg-ink/45 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={`Performance for ${activePerfCoupon.code}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPerfCouponId(null);
          }}
        >
          <div className="flex h-full w-full max-w-xl flex-col bg-canvas shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-line bg-paper px-6 py-5">
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded border border-line bg-[#fafafa] px-2 py-0.5 font-mono text-xs font-medium">
                    {activePerfCoupon.code}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[0.65rem] font-medium ${statusBadgeTone(
                      activePerfCoupon.effectiveStatus,
                    )}`}
                  >
                    {COUPON_STATUS_LABELS[activePerfCoupon.effectiveStatus]}
                  </span>
                </div>
                <h2 className="display mt-2 text-2xl text-ink">{activePerfCoupon.name}</h2>
                <p className="mt-0.5 text-xs text-muted">
                  {COUPON_TYPE_LABELS[activePerfCoupon.type]} ·{" "}
                  {formatCouponValueSummary(activePerfCoupon).primary} ·{" "}
                  {activePerfCoupon.isStackable ? "Stackable" : "Non-stackable"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPerfCouponId(null)}
                aria-label="Close performance drawer"
                className="rounded-lg p-2 text-muted hover:bg-accent-soft hover:text-ink"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-6">
              <div className="grid grid-cols-2 gap-3">
                <div className="card p-4">
                  <p className="eyebrow">Successful redemptions</p>
                  <p className="display mt-1 text-2xl text-ink">
                    {activePerfStats.redemptionsCount}
                    {activePerfCoupon.usageLimit > 0 ? (
                      <span className="text-base text-muted"> / {activePerfCoupon.usageLimit}</span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    {activePerfStats.reservedCount} reserved · {activePerfStats.releasedCount}{" "}
                    released
                  </p>
                </div>

                <div className="card p-4">
                  <p className="eyebrow">Remaining allowance</p>
                  <p className="display mt-1 text-2xl text-ink">
                    {activePerfStats.remainingAllowance === null
                      ? "∞"
                      : activePerfStats.remainingAllowance}
                  </p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    {activePerfStats.uniqueCustomers} unique customer
                    {activePerfStats.uniqueCustomers === 1 ? "" : "s"}
                  </p>
                </div>

                <div className="card p-4">
                  <p className="eyebrow">Total attempts</p>
                  <p className="display mt-1 text-2xl text-ink">{activePerfStats.totalAttempts}</p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    {activePerfStats.appliedAttempts} applied · {activePerfStats.failedAttempts}{" "}
                    failed
                    {activePerfStats.conflictAttempts > 0
                      ? ` (${activePerfStats.conflictAttempts} conflict)`
                      : ""}
                  </p>
                </div>

                <div className="card p-4">
                  <p className="eyebrow">Conversion rate</p>
                  <p className="display mt-1 text-2xl text-ink">
                    {activePerfStats.conversionRatePct === null
                      ? "—"
                      : `${activePerfStats.conversionRatePct}%`}
                  </p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    Redeemed / applied cart sessions
                  </p>
                </div>

                <div className="card p-4">
                  <p className="eyebrow">Discount granted</p>
                  <p className="display mt-1 text-2xl text-ink">
                    {formatXAF(activePerfStats.totalSavings)}
                  </p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    Prod: {formatXAF(activePerfStats.totalProductDiscount)} · Ship:{" "}
                    {formatXAF(activePerfStats.totalShippingDiscount)}
                  </p>
                </div>

                <div className="card p-4">
                  <p className="eyebrow">Associated revenue</p>
                  <p className="display mt-1 text-2xl text-ink">
                    {formatXAF(activePerfStats.attributedRevenue)}
                  </p>
                  <p className="mt-1 text-[0.7rem] text-muted">
                    AOV: {formatXAF(activePerfStats.averageOrderValue)}
                  </p>
                </div>
              </div>

              <div className="card p-5 text-xs text-ink-soft">
                <p className="eyebrow mb-2">Configuration snapshot</p>
                <dl className="space-y-1.5">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Scope</dt>
                    <dd className="text-right font-medium text-ink">
                      {formatScopeSummary(activePerfCoupon).join(" · ")}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Visibility</dt>
                    <dd>
                      {activePerfCoupon.isAutomatic
                        ? "Automatic at cart/checkout"
                        : activePerfCoupon.isPublic
                          ? "Public on /offers-rewards"
                          : "Private / restricted"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Starts</dt>
                    <dd>
                      {activePerfCoupon.startsAt
                        ? formatDateTime(activePerfCoupon.startsAt)
                        : "Immediately"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Expires</dt>
                    <dd>
                      {activePerfCoupon.expiresAt
                        ? formatDateTime(activePerfCoupon.expiresAt)
                        : "No expiry"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Per-customer limit</dt>
                    <dd>
                      {activePerfCoupon.perCustomerLimit > 0
                        ? activePerfCoupon.perCustomerLimit
                        : "Unlimited"}
                    </dd>
                  </div>
                  {activePerfCoupon.description ? (
                    <div className="border-t border-line/60 pt-2">
                      <dt className="text-muted">Internal notes</dt>
                      <dd className="mt-0.5 text-ink">{activePerfCoupon.description}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>

              <div>
                <h3 className="eyebrow mb-3">Recent redemptions</h3>
                {activePerfStats.recentRedemptions.length === 0 ? (
                  <div className="card p-6 text-center text-xs text-muted">
                    No qualifying orders have redeemed this promotion yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activePerfStats.recentRedemptions.map((r) => (
                      <Link
                        key={r.id}
                        href={`/admin/orders/${r.orderId}`}
                        className="card flex items-center justify-between gap-3 p-3.5 text-xs transition-colors hover:border-accent"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-mono font-semibold text-ink">{r.orderNumber}</p>
                            <span
                              className={`rounded-full border px-1.5 py-0.2 text-[0.58rem] font-medium uppercase ${
                                r.status === "redeemed"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                  : r.status === "released"
                                    ? "border-red-200 bg-red-50 text-red-700"
                                    : "border-amber-200 bg-amber-50 text-amber-800"
                              }`}
                            >
                              {r.status}
                            </span>
                            {r.identityConflict ? (
                              <span className="rounded-full border border-red-200 bg-red-50 px-1.5 py-0.2 text-[0.58rem] text-red-700">
                                ID flag
                              </span>
                            ) : null}
                          </div>
                          <p className="truncate text-[0.68rem] text-muted">
                            {r.customerEmail || r.customerPhone || "Guest customer"} ·{" "}
                            {formatDateTime(r.createdAt)}
                          </p>
                          {r.releaseReason ? (
                            <p className="truncate text-[0.64rem] text-red-700">
                              Released: {r.releaseReason}
                            </p>
                          ) : null}
                        </div>
                        <div className="shrink-0 text-right">
                          <p
                            className={`font-medium ${
                              r.status === "released"
                                ? "text-muted line-through"
                                : "text-emerald-800"
                            }`}
                          >
                            − {formatXAF(r.discountAmount + r.shippingDiscount)}
                          </p>
                          <p className="text-[0.68rem] text-muted">
                            Order {formatXAF(r.orderTotal)}
                          </p>
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-paper px-6 py-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPerfCouponId(null)}
                  className="btn btn-ghost btn-sm"
                >
                  Close
                </button>
                <a
                  href={`/api/admin/export?type=coupon_redemptions&couponId=${activePerfCoupon.id}&format=csv`}
                  className="btn btn-secondary btn-sm"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </a>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = activePerfCoupon;
                  setPerfCouponId(null);
                  openEdit(target);
                }}
                className="btn btn-primary btn-sm"
              >
                Edit promotion
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
