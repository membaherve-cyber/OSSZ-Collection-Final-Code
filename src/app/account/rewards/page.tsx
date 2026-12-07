import Link from "next/link";
import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth";
import { getLocale } from "@/lib/locale-server";
import { getSettings } from "@/lib/store";
import {
  getCustomerLoyaltySummary,
  listVisibleCoupons,
  parseLoyaltyConfig,
} from "@/lib/offers";
import { Stat } from "@/components/ui";
import { PromoMediaStrip } from "@/components/promo-media-strip";
import { formatDate, formatDateTime, formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rewards & loyalty" };

export default async function AccountRewardsPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [settings, locale] = await Promise.all([getSettings(), getLocale()]);
  const loyalty = parseLoyaltyConfig(settings);
  const [summary, eligibleCoupons] = await Promise.all([
    getCustomerLoyaltySummary(user, loyalty),
    listVisibleCoupons({ user, locale }),
  ]);

  const personalCoupons = eligibleCoupons.filter((c) => c.isPersonalReward);
  const generalCoupons = eligibleCoupons.filter((c) => !c.isPersonalReward);

  return (
    <div className="space-y-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <p className="eyebrow">{loyalty.programName}</p>
          <h1 className="display mt-1 text-3xl">My rewards &amp; loyalty</h1>
          <p className="mt-1.5 text-sm text-ink-soft">
            {summary.currentTier
              ? `Current status: ${summary.currentTier.name}`
              : loyalty.enabled
                ? "Active OSSZ member account"
                : "Your order history and eligible offers in one place."}
          </p>
        </div>
        <Link href="/offers-rewards" className="btn btn-secondary btn-sm">
          Explore Offers &amp; Rewards →
        </Link>
      </header>

      {/* Real ledger KPIs (zero invented points) */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Available points"
          value={summary.availablePoints.toLocaleString("en-US")}
          hint={
            summary.redeemableValueXaf !== null
              ? `Est. value ${formatXAF(summary.redeemableValueXaf)}`
              : loyalty.enabled
                ? "Live verified balance"
                : "Awaiting program activation"
          }
        />
        <Stat
          label="Lifetime earned"
          value={summary.lifetimeEarned.toLocaleString("en-US")}
          hint={
            summary.lifetimeRedeemed > 0
              ? `${summary.lifetimeRedeemed.toLocaleString("en-US")} redeemed`
              : undefined
          }
        />
        <Stat
          label="Qualifying orders"
          value={String(summary.orderCount)}
          hint={summary.lifetimeSpend > 0 ? `${formatXAF(summary.lifetimeSpend)} total` : undefined}
        />
        <Stat
          label="Eligible coupons"
          value={String(eligibleCoupons.length)}
          hint={
            personalCoupons.length > 0
              ? `${personalCoupons.length} reserved for you`
              : "Active codes"
          }
        />
      </div>

      {/* 10. Loyalty and Rewards Section promotional media */}
      <PromoMediaStrip placement="loyalty_rewards" compact />

      {/* Program Rules & Tier Status */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="display text-2xl">Program status &amp; rules</h2>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              loyalty.enabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-line bg-accent-soft text-ink-soft"
            }`}
          >
            {loyalty.enabled ? "Active" : "Not yet activated"}
          </span>
        </div>

        {loyalty.enabled ? (
          <div className="mt-4 space-y-4 text-sm text-ink-soft">
            <dl className="grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="eyebrow">Earning rule</dt>
                <dd className="mt-1 font-medium text-ink">
                  {loyalty.pointsPerUnit > 0 && loyalty.spendUnitXaf > 0
                    ? `${loyalty.pointsPerUnit} pt per ${formatXAF(loyalty.spendUnitXaf)}`
                    : "Configured by studio"}
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Point value</dt>
                <dd className="mt-1 font-medium text-ink">
                  {loyalty.pointValueXaf > 0
                    ? `1 pt = ${formatXAF(loyalty.pointValueXaf)}`
                    : "Per available offer"}
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Minimum to redeem</dt>
                <dd className="mt-1 font-medium text-ink">
                  {loyalty.minRedeemPoints > 0
                    ? `${loyalty.minRedeemPoints} points`
                    : "No minimum"}
                </dd>
              </div>
            </dl>
            {summary.nextTier ? (
              <p className="text-xs text-ink-soft">
                Earn <strong>{summary.pointsToNextTier}</strong> more points to reach{" "}
                <strong>{summary.nextTier.name}</strong>.
              </p>
            ) : null}
            {summary.canRedeemNow ? (
              <p className="rounded-sm border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
                Your balance qualifies for redemption.{" "}
                {loyalty.redemptionNote ||
                  "Contact our atelier team or OSSZ Concierge to apply your accumulated rewards."}
              </p>
            ) : null}
            {loyalty.activeBenefits.length > 0 ? (
              <div className="border-t border-line pt-4">
                <p className="eyebrow">Active member benefits</p>
                <ul className="mt-2 grid gap-2 sm:grid-cols-2 text-xs">
                  {loyalty.activeBenefits.map((b) => (
                    <li key={b.key} className="border border-line bg-canvas px-3 py-2">
                      <span className="font-medium text-ink">{b.title}</span>
                      {b.description ? (
                        <span className="mt-0.5 block text-ink-soft">{b.description}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">
            Detailed loyalty earning ratios and redemption rules have not been activated in the
            Backoffice yet. Once active, your eligible purchases will appear here automatically.
          </p>
        )}
      </section>

      {/* Personal & Eligible Coupons */}
      <section>
        <div className="flex items-center justify-between gap-2">
          <h2 className="display text-2xl">Your eligible coupons</h2>
          <Link href="/offers-rewards#coupons" className="text-xs text-accent link-underline">
            Copy codes on Offers &amp; Rewards →
          </Link>
        </div>
        {eligibleCoupons.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">No active coupon codes available right now.</p>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {[...personalCoupons, ...generalCoupons].map((c) => (
              <div
                key={c.id}
                className={`card flex flex-col justify-between gap-3 p-4 ${
                  c.isPersonalReward ? "border-accent/60" : ""
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-ink">{c.code}</span>
                    <span className="text-[#7c4920] font-medium">{c.valueHeadline}</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-soft">{c.description}</p>
                  <p className="mt-1.5 text-[0.7rem] text-muted">
                    {c.isPersonalReward ? "Exclusive to your account · " : ""}
                    {c.expiresAt ? `Expires ${formatDate(c.expiresAt)}` : "No expiry"}
                  </p>
                </div>
                <Link href={c.shopHref} className="text-xs text-accent link-underline w-fit">
                  Shop eligible pieces →
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Loyalty Points Activity Ledger */}
      <section>
        <h2 className="display text-2xl">Loyalty activity</h2>
        {summary.recentActivity.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">
            No points transactions recorded yet.{" "}
            <Link href="/shop" className="text-accent link-underline">
              Browse the shop →
            </Link>
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line border-y border-line text-sm">
            {summary.recentActivity.map((tx) => (
              <li key={tx.id} className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <p className="font-medium text-ink">{tx.description || tx.type}</p>
                  <p className="text-xs text-muted">{formatDateTime(tx.createdAt)}</p>
                </div>
                <span
                  className={`font-mono font-semibold ${
                    tx.points >= 0 ? "text-emerald-800" : "text-red-700"
                  }`}
                >
                  {tx.points >= 0 ? `+${tx.points}` : tx.points} pts
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
