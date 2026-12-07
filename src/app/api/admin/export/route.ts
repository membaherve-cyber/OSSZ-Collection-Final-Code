import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { coupons, orders } from "@/db/schema";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { csvCell } from "@/lib/file-validation";
import {
  getCouponAnalyticsDashboard,
  listRedemptionsForExport,
  serializeCoupon,
} from "@/lib/discounts";
import type { CouponType, RedemptionStatus } from "@/lib/discount-types";

export const dynamic = "force-dynamic";

function csv(rows: Array<Record<string, string | number>>, emptyHeaders?: string[]): string {
  const headers = rows.length > 0 ? Object.keys(rows[0]) : (emptyHeaders ?? []);
  if (headers.length === 0) return "";
  return (
    "\uFEFF" +
    [
      headers.map((h) => csvCell(h)).join(","),
      ...rows.map((row) => headers.map((h) => csvCell(row[h] ?? "")).join(",")),
    ].join("\n")
  );
}

function escapeXml(raw: unknown): string {
  const s = String(raw ?? "");
  // Also guard Excel formula injection inside SpreadsheetML string cells
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return safe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function spreadsheetXml(
  sheetName: string,
  rows: Array<Record<string, string | number>>,
  emptyHeaders?: string[],
): string {
  const headers = rows.length > 0 ? Object.keys(rows[0]) : (emptyHeaders ?? []);
  const headerXml = headers
    .map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
    .join("");
  const bodyXml = rows
    .map((row) => {
      const cells = headers
        .map((h) => {
          const val = row[h] ?? "";
          if (typeof val === "number" && Number.isFinite(val)) {
            return `<Cell><Data ss:Type="Number">${val}</Data></Cell>`;
          }
          return `<Cell><Data ss:Type="String">${escapeXml(val)}</Data></Cell>`;
        })
        .join("");
      return `<Row>${cells}</Row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="${escapeXml(sheetName.slice(0, 31))}">
  <Table>
   <Row>${headerXml}</Row>
   ${bodyXml}
  </Table>
 </Worksheet>
</Workbook>`;
}

function parseDateParam(raw: string | null, endOfDay = false): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
    : trimmed;
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? null : new Date(ts);
}

const VALID_TYPES = new Set<string>(["percentage", "fixed", "first_order", "free_delivery", "automatic"]);
const VALID_RED_STATUSES = new Set<string>(["reserved", "redeemed", "released"]);

function buildFileResponse(
  baseName: string,
  format: string,
  sheetName: string,
  rows: Array<Record<string, string | number>>,
  emptyHeaders: string[],
): Response {
  if (format === "xls" || format === "excel") {
    return new Response(spreadsheetXml(sheetName, rows, emptyHeaders), {
      headers: {
        "content-type": "application/vnd.ms-excel; charset=utf-8",
        "content-disposition": `attachment; filename="${baseName}.xls"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  return new Response(csv(rows, emptyHeaders), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${baseName}.csv"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) {
    return new Response("Not authorised", { status: 403 });
  }
  const sp = new URL(request.url).searchParams;
  const type = sp.get("type") ?? "orders";
  const format = (sp.get("format") ?? "csv").toLowerCase();

  if (type === "coupons") {
    const from = parseDateParam(sp.get("from"), false);
    const to = parseDateParam(sp.get("to"), true);
    const rawCouponId = Number(sp.get("couponId") ?? 0);
    const couponId = Number.isInteger(rawCouponId) && rawCouponId > 0 ? rawCouponId : null;
    const rawCampaign = (sp.get("campaign") ?? "").trim();
    const campaign = rawCampaign && rawCampaign !== "all" ? rawCampaign : null;
    const rawCouponType = (sp.get("couponType") ?? "all").trim();
    const couponType: CouponType | "all" = VALID_TYPES.has(rawCouponType)
      ? (rawCouponType as CouponType)
      : "all";
    const rawStatus = (sp.get("status") ?? "all").trim();
    const status: RedemptionStatus | "all" = VALID_RED_STATUSES.has(rawStatus)
      ? (rawStatus as RedemptionStatus)
      : "all";

    const now = new Date();
    const allCoupons = await db.select().from(coupons).orderBy(desc(coupons.updatedAt), desc(coupons.id));
    const dashboard = await getCouponAnalyticsDashboard(
      allCoupons,
      { from, to, couponId, campaign, couponType, status },
      now,
    );

    const filteredCoupons = allCoupons.filter((c) => {
      if (couponId && c.id !== couponId) return false;
      if (couponType !== "all" && c.type !== couponType) return false;
      if (campaign && (c.campaignName?.trim() || c.name?.trim() || c.code) !== campaign) return false;
      return true;
    });

    const rows = filteredCoupons.map((c) => {
      const s = serializeCoupon(c, now);
      const p = dashboard.performanceMap[c.id];
      return {
        coupon_id: s.id,
        code: s.code,
        name: s.name,
        campaign: s.campaignName || s.name,
        type: s.type,
        discount_mode: s.discountMode,
        value: s.discountValue,
        currency: s.currency,
        stackable: s.isStackable ? "yes" : "no",
        lifecycle_status: s.effectiveStatus,
        starts_at: s.startsAt ?? "",
        expires_at: s.expiresAt ?? "",
        usage_limit: s.usageLimit === 0 ? "unlimited" : s.usageLimit,
        remaining_allowance: p.remainingAllowance === null ? "unlimited" : p.remainingAllowance,
        total_attempts: p.totalAttempts,
        applied_attempts: p.appliedAttempts,
        failed_attempts: p.failedAttempts,
        conflict_flags: p.conflictAttempts,
        reserved_count: p.reservedCount,
        successful_redemptions: p.redemptionsCount,
        released_count: p.releasedCount,
        unique_customers: p.uniqueCustomers,
        conversion_rate_pct: p.conversionRatePct === null ? "" : p.conversionRatePct,
        product_discount_xaf: p.totalProductDiscount,
        shipping_discount_xaf: p.totalShippingDiscount,
        total_discount_granted_xaf: p.totalSavings,
        attributed_revenue_xaf: p.attributedRevenue,
        average_order_value_xaf: p.averageOrderValue,
      };
    });

    return buildFileResponse("ossz-coupon-performance", format, "Coupon Performance", rows, [
      "coupon_id",
      "code",
      "name",
      "campaign",
      "type",
      "discount_mode",
      "value",
      "currency",
      "stackable",
      "lifecycle_status",
      "starts_at",
      "expires_at",
      "usage_limit",
      "remaining_allowance",
      "total_attempts",
      "applied_attempts",
      "failed_attempts",
      "conflict_flags",
      "reserved_count",
      "successful_redemptions",
      "released_count",
      "unique_customers",
      "conversion_rate_pct",
      "product_discount_xaf",
      "shipping_discount_xaf",
      "total_discount_granted_xaf",
      "attributed_revenue_xaf",
      "average_order_value_xaf",
    ]);
  }

  if (type === "coupon_redemptions") {
    const from = parseDateParam(sp.get("from"), false);
    const to = parseDateParam(sp.get("to"), true);
    const rawCouponId = Number(sp.get("couponId") ?? 0);
    const couponId = Number.isInteger(rawCouponId) && rawCouponId > 0 ? rawCouponId : null;
    const rawCampaign = (sp.get("campaign") ?? "").trim();
    const campaign = rawCampaign && rawCampaign !== "all" ? rawCampaign : null;
    const rawCouponType = (sp.get("couponType") ?? "all").trim();
    const couponType: CouponType | "all" = VALID_TYPES.has(rawCouponType)
      ? (rawCouponType as CouponType)
      : "all";
    const rawStatus = (sp.get("status") ?? "all").trim();
    const status: RedemptionStatus | "all" = VALID_RED_STATUSES.has(rawStatus)
      ? (rawStatus as RedemptionStatus)
      : "all";

    const list = await listRedemptionsForExport({
      from,
      to,
      couponId,
      campaign,
      couponType,
      status,
    });

    const rows = list.map((r) => ({
      redemption_id: r.id,
      order_number: r.orderNumber,
      order_status: r.orderStatus,
      payment_status: r.paymentStatus,
      coupon_id: r.couponId,
      coupon_code: r.couponCode,
      coupon_name: r.couponName,
      coupon_type: r.couponType,
      campaign: r.campaignName,
      automatic: r.isAutomatic ? "yes" : "no",
      redemption_status: r.status,
      identity_conflict: r.identityConflict ? "yes" : "no",
      customer_email: r.customerEmail,
      customer_phone: r.customerPhone,
      order_subtotal_xaf: r.orderSubtotal,
      discount_amount_xaf: r.discountAmount,
      discounted_subtotal_xaf: Math.max(0, r.orderSubtotal - r.discountAmount),
      shipping_discount_xaf: r.shippingDiscount,
      order_total_xaf: r.orderTotal,
      reserved_at: r.reservedAt,
      redeemed_at: r.redeemedAt ?? "",
      released_at: r.releasedAt ?? "",
      release_reason: r.releaseReason,
    }));

    return buildFileResponse("ossz-coupon-redemptions", format, "Coupon Redemptions", rows, [
      "redemption_id",
      "order_number",
      "order_status",
      "payment_status",
      "coupon_id",
      "coupon_code",
      "coupon_name",
      "coupon_type",
      "campaign",
      "automatic",
      "redemption_status",
      "identity_conflict",
      "customer_email",
      "customer_phone",
      "order_subtotal_xaf",
      "discount_amount_xaf",
      "discounted_subtotal_xaf",
      "shipping_discount_xaf",
      "order_total_xaf",
      "reserved_at",
      "redeemed_at",
      "released_at",
      "release_reason",
    ]);
  }

  if (type === "summary") {
    const rows = await db
      .select({
        month: sql<string>`to_char(${orders.createdAt}, 'YYYY-MM')`,
        orders: sql<number>`count(*)`,
        revenue: sql<number>`sum(${orders.total})`,
        delivery: sql<number>`sum(${orders.deliveryFee})`,
        discounts: sql<number>`sum(${orders.discount})`,
        shippingDiscounts: sql<number>`sum(${orders.shippingDiscount})`,
      })
      .from(orders)
      .groupBy(sql`to_char(${orders.createdAt}, 'YYYY-MM')`)
      .orderBy(sql`to_char(${orders.createdAt}, 'YYYY-MM') desc`);
    return buildFileResponse(
      "ossz-sales-summary",
      format,
      "Sales Summary",
      rows.map((r) => ({
        month: r.month,
        orders: Number(r.orders),
        revenue_xaf: Number(r.revenue),
        delivery_xaf: Number(r.delivery),
        discounts_xaf: Number(r.discounts),
        shipping_discounts_xaf: Number(r.shippingDiscounts ?? 0),
      })),
      ["month", "orders", "revenue_xaf", "delivery_xaf", "discounts_xaf", "shipping_discounts_xaf"],
    );
  }

  const rows = await db.select().from(orders).orderBy(desc(orders.createdAt));
  return buildFileResponse(
    "ossz-orders",
    format,
    "Orders",
    rows.map((o) => ({
      order_number: o.orderNumber,
      date: new Date(o.createdAt).toISOString(),
      customer: o.customerName,
      email: o.guestEmail,
      phone: o.guestPhone,
      status: o.status,
      payment_method: o.paymentMethod,
      payment_status: o.paymentStatus,
      delivery_method: o.deliveryMethod,
      delivery_zone: o.deliveryZone,
      coupon_id: o.couponId ?? "",
      coupon_code: o.couponCode,
      coupon_type: o.couponType,
      redemption_status: o.redemptionStatus,
      subtotal_xaf: o.subtotal,
      discount_xaf: o.discount,
      discounted_subtotal_xaf:
        o.discountedSubtotal > 0 || o.subtotal === 0
          ? o.discountedSubtotal
          : Math.max(0, o.subtotal - o.discount),
      shipping_discount_xaf: o.shippingDiscount,
      delivery_xaf: o.deliveryFee,
      total_xaf: o.total,
    })),
    [
      "order_number",
      "date",
      "customer",
      "email",
      "phone",
      "status",
      "payment_method",
      "payment_status",
      "delivery_method",
      "delivery_zone",
      "coupon_id",
      "coupon_code",
      "coupon_type",
      "redemption_status",
      "subtotal_xaf",
      "discount_xaf",
      "discounted_subtotal_xaf",
      "shipping_discount_xaf",
      "delivery_xaf",
      "total_xaf",
    ],
  );
}
