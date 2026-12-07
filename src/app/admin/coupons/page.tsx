import Link from "next/link";
import type { Metadata } from "next";
import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  categories,
  collections,
  coupons,
  loyaltyTransactions,
  productVariants,
  products,
  users,
} from "@/db/schema";
import {
  adjustLoyaltyPointsAction,
  saveLoyaltySettingsAction,
} from "@/lib/admin-actions";
import { ActionForm } from "@/components/action-form";
import { guardPage } from "@/lib/guard";
import { getSettings } from "@/lib/store";
import { getCouponAnalyticsDashboard, serializeCoupon } from "@/lib/discounts";
import { listAllAdminPromoMedia } from "@/lib/promo-media";
import type { RedemptionStatus } from "@/lib/discount-types";
import {
  LOYALTY_BENEFIT_TEMPLATES,
  listPromotionalProducts,
  parseLoyaltyConfig,
} from "@/lib/offers";
import { CouponsManager } from "@/components/admin/coupons-manager";
import { formatDateTime, formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Discounts & coupons — Admin" };

function parseQueryDate(raw: string | undefined, endOfDay = false): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const ts = Date.parse(`${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isNaN(ts) ? null : new Date(ts);
}

export default async function CouponsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await guardPage("admin");
  const sp = await searchParams;
  const analyticsFrom = typeof sp.from === "string" ? sp.from.trim() : "";
  const analyticsTo = typeof sp.to === "string" ? sp.to.trim() : "";
  const rawRStatus = typeof sp.rStatus === "string" ? sp.rStatus.trim() : "all";
  const analyticsStatus: RedemptionStatus | "all" =
    rawRStatus === "redeemed" || rawRStatus === "reserved" || rawRStatus === "released"
      ? rawRStatus
      : "all";
  const analyticsCampaign = typeof sp.campaign === "string" ? sp.campaign.trim() : "all";

  const now = new Date();
  const [
    couponRows,
    productRows,
    categoryRows,
    collectionRows,
    variantRows,
    customerRows,
    settings,
    promoProducts,
    promoMediaItems,
    balances,
    recentLoyalty,
  ] = await Promise.all([
    db.select().from(coupons).orderBy(desc(coupons.updatedAt), desc(coupons.id)),
    db
      .select({
        id: products.id,
        name: products.name,
        slug: products.slug,
        basePrice: products.basePrice,
        categoryId: products.categoryId,
        collectionId: products.collectionId,
        isPublished: products.isPublished,
      })
      .from(products)
      .orderBy(asc(products.name)),
    db
      .select({ id: categories.id, name: categories.name, slug: categories.slug })
      .from(categories)
      .orderBy(asc(categories.sortOrder), asc(categories.name)),
    db
      .select({
        id: collections.id,
        name: collections.name,
        season: collections.season,
        slug: collections.slug,
      })
      .from(collections)
      .orderBy(asc(collections.name)),
    db
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        productName: products.name,
        size: productVariants.size,
        colour: productVariants.colour,
        sku: productVariants.sku,
        priceOverride: productVariants.priceOverride,
        basePrice: products.basePrice,
        stockQty: productVariants.stockQty,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .orderBy(asc(products.name), asc(productVariants.colour), asc(productVariants.size)),
    db
      .select({
        id: users.id,
        fullName: users.fullName,
        email: users.email,
        phone: users.phone,
      })
      .from(users)
      .where(eq(users.role, "customer"))
      .orderBy(asc(users.fullName), asc(users.email)),
    getSettings(),
    listPromotionalProducts("en", now),
    listAllAdminPromoMedia(now),
    db
      .select({
        userId: loyaltyTransactions.userId,
        balance: sql<number>`coalesce(sum(${loyaltyTransactions.points}), 0)::int`,
      })
      .from(loyaltyTransactions)
      .groupBy(loyaltyTransactions.userId),
    db
      .select({
        tx: loyaltyTransactions,
        email: users.email,
        fullName: users.fullName,
      })
      .from(loyaltyTransactions)
      .innerJoin(users, eq(loyaltyTransactions.userId, users.id))
      .orderBy(desc(loyaltyTransactions.createdAt))
      .limit(10),
  ]);

  const analytics = await getCouponAnalyticsDashboard(
    couponRows,
    {
      from: parseQueryDate(analyticsFrom, false),
      to: parseQueryDate(analyticsTo, true),
      status: analyticsStatus,
      campaign: analyticsCampaign !== "all" ? analyticsCampaign : null,
    },
    now,
  );
  const serializedCoupons = couponRows.map((row) => serializeCoupon(row, now));

  const categoryNameById = new Map(categoryRows.map((c) => [c.id, c.name]));
  const collectionNameById = new Map(collectionRows.map((c) => [c.id, c.name]));

  const catalog = {
    products: productRows.map((p) => {
      const cat = p.categoryId ? categoryNameById.get(p.categoryId) : undefined;
      const col = p.collectionId ? collectionNameById.get(p.collectionId) : undefined;
      return {
        id: p.id,
        label: p.name,
        subtitle: [cat, col, p.isPublished ? null : "Unpublished"].filter(Boolean).join(" · "),
        badge: formatXAF(p.basePrice),
        searchText: p.slug,
      };
    }),
    categories: categoryRows.map((c) => ({
      id: c.id,
      label: c.name,
      subtitle: `/${c.slug}`,
      searchText: c.slug,
    })),
    collections: collectionRows.map((c) => ({
      id: c.id,
      label: c.name,
      subtitle: c.season || `/${c.slug}`,
      searchText: c.slug,
    })),
    variants: variantRows.map((v) => ({
      id: v.id,
      label: `${v.productName} — ${v.size} · ${v.colour}`,
      subtitle: [v.sku ? `SKU: ${v.sku}` : null, `Stock: ${v.stockQty}`]
        .filter(Boolean)
        .join(" · "),
      badge: formatXAF(v.priceOverride ?? v.basePrice),
      searchText: `${v.productName} ${v.size} ${v.colour} ${v.sku}`,
    })),
    customers: customerRows.map((u) => ({
      id: u.id,
      label: u.fullName?.trim() || u.email,
      subtitle: [u.email, u.phone].filter(Boolean).join(" · "),
      searchText: `${u.fullName} ${u.email} ${u.phone ?? ""}`,
    })),
  };

  const loyalty = parseLoyaltyConfig(settings);
  const balanceByUserId = new Map(balances.map((b) => [b.userId, Number(b.balance ?? 0)]));
  const tiersText = loyalty.tiers
    .map((t) => [t.name, t.minPoints, t.note].filter((v) => v !== "").join(" | "))
    .join("\n");

  return (
    <div className="space-y-12">
      {/* Advanced Discounts & Coupons Engine & Analytics */}
      <CouponsManager
        coupons={serializedCoupons}
        promoMedia={promoMediaItems}
        analytics={analytics}
        initialAnalyticsFilters={{
          from: analyticsFrom,
          to: analyticsTo,
          status: analyticsStatus,
          campaign: analyticsCampaign || "all",
        }}
        catalog={catalog}
        serverNowMs={now.getTime()}
        activePromoProductsCount={promoProducts.length}
      />

      {/* Preserved Loyalty Program Configuration */}
      <section id="loyalty-config" className="scroll-mt-24 border-t border-line pt-10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="eyebrow">Rewards Program</p>
            <h2 className="display mt-1 text-2xl text-ink">Loyalty program &amp; benefits</h2>
            <p className="mt-1 text-sm text-ink-soft">
              Only active rules and checked benefits appear on{" "}
              <Link href="/offers-rewards#loyalty" className="text-accent link-underline">
                Offers &amp; Rewards
              </Link>{" "}
              and customer accounts.
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-medium ${
              loyalty.enabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-line bg-accent-soft text-muted"
            }`}
          >
            {loyalty.enabled ? "Program active" : "Inactive"}
          </span>
        </div>

        <details className="card mt-5 p-6">
          <summary className="cursor-pointer text-sm font-medium text-ink">
            <span>Configure earning rules, tiers &amp; member benefits</span>
            <span className="text-xs text-accent">Expand</span>
          </summary>
          <ActionForm
            action={saveLoyaltySettingsAction}
            submitLabel="Save loyalty configuration"
            className="mt-5 space-y-6"
          >
            <label className="flex items-center gap-2.5 text-sm font-medium text-ink">
              <input type="checkbox" name="loyalty_enabled" defaultChecked={loyalty.enabled} />
              Activate the OSSZ Loyalty Program
            </label>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="label" htmlFor="loyalty_program_name">Program name</label>
                <input
                  id="loyalty_program_name"
                  name="loyalty_program_name"
                  defaultValue={loyalty.programName}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_points_per_unit">
                  Points earned per spend unit
                </label>
                <input
                  id="loyalty_points_per_unit"
                  name="loyalty_points_per_unit"
                  type="number"
                  min={0}
                  defaultValue={loyalty.pointsPerUnit}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_spend_unit_xaf">Spend unit (FCFA)</label>
                <input
                  id="loyalty_spend_unit_xaf"
                  name="loyalty_spend_unit_xaf"
                  type="number"
                  min={0}
                  step={500}
                  defaultValue={loyalty.spendUnitXaf}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_point_value_xaf">
                  Value per point (FCFA)
                </label>
                <input
                  id="loyalty_point_value_xaf"
                  name="loyalty_point_value_xaf"
                  type="number"
                  min={0}
                  defaultValue={loyalty.pointValueXaf}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_min_redeem_points">
                  Minimum points to redeem
                </label>
                <input
                  id="loyalty_min_redeem_points"
                  name="loyalty_min_redeem_points"
                  type="number"
                  min={0}
                  defaultValue={loyalty.minRedeemPoints}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_award_on">
                  Award points when order is
                </label>
                <select
                  id="loyalty_award_on"
                  name="loyalty_award_on"
                  defaultValue={loyalty.awardOn}
                  className="field"
                >
                  <option value="delivered">Delivered</option>
                  <option value="paid">Marked paid</option>
                  <option value="placed">Placed</option>
                </select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="loyalty_eligibility_note">
                  Eligibility conditions (optional)
                </label>
                <textarea
                  id="loyalty_eligibility_note"
                  name="loyalty_eligibility_note"
                  rows={2}
                  defaultValue={loyalty.eligibilityNote}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="loyalty_redemption_note">
                  Redemption instructions (optional)
                </label>
                <textarea
                  id="loyalty_redemption_note"
                  name="loyalty_redemption_note"
                  rows={2}
                  defaultValue={loyalty.redemptionNote}
                  className="field"
                />
              </div>
            </div>

            <div>
              <label className="label" htmlFor="loyalty_tiers_text">
                Optional member tiers (one per line: Name | Min Points | Note)
              </label>
              <textarea
                id="loyalty_tiers_text"
                name="loyalty_tiers_text"
                rows={3}
                defaultValue={tiersText}
                className="field font-mono text-xs"
                placeholder={"Member | 0 | Welcome tier\nAtelier | 500 | Priority fitting access"}
              />
            </div>

            <div className="space-y-3 border-t border-line pt-4">
              <p className="label mb-0">
                Activated member benefits (checked benefits appear on /offers-rewards)
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {LOYALTY_BENEFIT_TEMPLATES.map((tpl) => {
                  const current = loyalty.benefits.find((b) => b.key === tpl.key);
                  return (
                    <div
                      key={tpl.key}
                      className="space-y-2 rounded-xl border border-line bg-[#fafafa] p-3.5"
                    >
                      <label className="flex items-center gap-2 text-xs font-medium text-ink">
                        <input
                          type="checkbox"
                          name={`benefit_active_${tpl.key}`}
                          defaultChecked={Boolean(current?.active)}
                        />
                        <span>{tpl.defaultTitle}</span>
                      </label>
                      <input
                        name={`benefit_title_${tpl.key}`}
                        defaultValue={current?.title || tpl.defaultTitle}
                        className="field !py-1.5 !text-xs"
                        placeholder={tpl.defaultTitle}
                      />
                      <input
                        name={`benefit_desc_${tpl.key}`}
                        defaultValue={current?.description || ""}
                        className="field !py-1.5 !text-xs"
                        placeholder={tpl.placeholder}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </ActionForm>
        </details>

        {/* Preserved Customer Points Ledger */}
        <details className="card mt-4 p-6">
          <summary className="cursor-pointer text-sm font-medium text-ink">
            <span>Customer loyalty points ledger ({recentLoyalty.length} recent)</span>
            <span className="text-xs text-accent">Expand</span>
          </summary>
          <ActionForm
            action={adjustLoyaltyPointsAction}
            submitLabel="Record points"
            compact
            className="mt-4 grid gap-4 sm:grid-cols-4"
          >
            <div>
              <label className="label" htmlFor="l-user">Customer</label>
              <select id="l-user" name="userId" className="field" required>
                <option value="">Select account…</option>
                {customerRows.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName || c.email} ({balanceByUserId.get(c.id) ?? 0} pts)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="l-type">Action</label>
              <select id="l-type" name="type" className="field">
                <option value="earn">Earn (+)</option>
                <option value="bonus">Bonus (+)</option>
                <option value="redeem">Redeem (−)</option>
                <option value="adjustment">Adjustment (+/−)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="l-points">Points</label>
              <input
                id="l-points"
                name="points"
                type="number"
                required
                className="field"
                placeholder="50"
              />
            </div>
            <div>
              <label className="label" htmlFor="l-desc">Note</label>
              <input
                id="l-desc"
                name="description"
                className="field"
                placeholder="Reason or reference"
              />
            </div>
          </ActionForm>

          {recentLoyalty.length > 0 ? (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs uppercase text-muted">
                    <th className="py-2">Date</th>
                    <th>Customer</th>
                    <th>Type</th>
                    <th>Points</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {recentLoyalty.map(({ tx, email, fullName }) => (
                    <tr key={tx.id} className="border-b border-line/60">
                      <td className="py-2 text-xs text-muted">{formatDateTime(tx.createdAt)}</td>
                      <td>{fullName || email}</td>
                      <td className="text-xs uppercase">{tx.type}</td>
                      <td
                        className={`font-mono font-medium ${
                          tx.points >= 0 ? "text-emerald-800" : "text-red-700"
                        }`}
                      >
                        {tx.points >= 0 ? `+${tx.points}` : tx.points}
                      </td>
                      <td className="text-xs text-ink-soft">{tx.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-xs text-muted">No loyalty point transactions recorded yet.</p>
          )}
        </details>
      </section>
    </div>
  );
}
