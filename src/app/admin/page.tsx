import Link from "next/link";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  Download,
  ShoppingBag,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { db } from "@/db";
import { appointments, orderItems, orders, productVariants, products, users } from "@/db/schema";
import { canFulfilOrders, getCurrentUser, isAdmin } from "@/lib/auth";
import { StatusPill } from "@/components/ui";
import { DefaultCredentialsNotice } from "@/components/default-credentials-notice";
import { SalesTrend } from "@/components/sales-trend";
import { formatDateTime, formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";

function startOf(days: number) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d;
}

export default async function AdminDashboard() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [today, week, month, queue, lowStock, upcoming, customerCount, bestSellers, recent] = await Promise.all([
    db.select({ total: sql<number>`coalesce(sum(${orders.total}),0)`, n: sql<number>`count(*)` }).from(orders).where(gte(orders.createdAt, startOf(0))),
    db.select({ total: sql<number>`coalesce(sum(${orders.total}),0)`, n: sql<number>`count(*)` }).from(orders).where(gte(orders.createdAt, startOf(7))),
    db.select({ total: sql<number>`coalesce(sum(${orders.total}),0)`, n: sql<number>`count(*)` }).from(orders).where(gte(orders.createdAt, startOf(30))),
    db.select({ n: sql<number>`count(*)` }).from(orders).where(sql`${orders.status} in ('placed','processing','ready')`),
    db.select({ variant: productVariants, product: products }).from(productVariants).innerJoin(products, eq(productVariants.productId, products.id)).where(sql`${productVariants.stockQty} <= ${productVariants.lowStockThreshold}`).limit(8),
    db.select().from(appointments).where(and(gte(appointments.slotStart, new Date()), sql`${appointments.status} <> 'cancelled'`)).orderBy(appointments.slotStart).limit(5),
    db.select({ n: sql<number>`count(*)` }).from(users).where(eq(users.role, "customer")),
    db.select({ name: orderItems.productName, qty: sql<number>`sum(${orderItems.quantity})` }).from(orderItems).groupBy(orderItems.productName).orderBy(desc(sql`sum(${orderItems.quantity})`)).limit(5),
    db.select().from(orders).orderBy(desc(orders.createdAt)).limit(6),
  ]);

  // §9.2 — 14-day revenue trend
  const trendRows = await db
    .select({
      day: sql<string>`to_char(${orders.createdAt}, 'DD Mon')`,
      key: sql<string>`to_char(${orders.createdAt}, 'YYYY-MM-DD')`,
      total: sql<number>`sum(${orders.total})`,
    })
    .from(orders)
    .where(gte(orders.createdAt, startOf(13)))
    .groupBy(sql`to_char(${orders.createdAt}, 'DD Mon')`, sql`to_char(${orders.createdAt}, 'YYYY-MM-DD')`)
    .orderBy(sql`to_char(${orders.createdAt}, 'YYYY-MM-DD')`);
  const trend = trendRows.map((r) => ({ day: r.day, total: Number(r.total) }));

  const showMoney = isAdmin(user.role);

  return (
    <div className="space-y-8">
      <DefaultCredentialsNotice />

      {/* Minimalist Page Heading */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line/80 pb-6">
        <div>
          <p className="eyebrow">Back office</p>
          <h1 className="display mt-1 text-3xl text-ink sm:text-4xl">Dashboard</h1>
          <p className="mt-1.5 text-sm text-ink-soft">
            {showMoney ? "Revenue, orders and stock at a glance." : "Today's work, at a glance."}
          </p>
        </div>
        {showMoney ? (
          <div className="flex flex-wrap gap-2">
            <a className="btn btn-secondary btn-sm" href="/api/admin/export?type=orders">
              <Download className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
              Orders CSV
            </a>
            <a className="btn btn-secondary btn-sm" href="/api/admin/export?type=summary">
              <Download className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
              Sales summary CSV
            </a>
          </div>
        ) : null}
      </header>

      {/* Modern Minimalist Summary KPI Cards (strictly existing OSSZ metrics & colors) */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {showMoney ? (
          <>
            <div className="admin-kpi admin-kpi-accent">
              <div className="flex items-center justify-between">
                <p className="text-[0.66rem] font-medium uppercase tracking-[0.2em] text-white/70">
                  Revenue today
                </p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-white">
                  <Wallet className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-white">
                {formatXAF(Number(today[0]?.total ?? 0))}
              </p>
              <p className="mt-1.5 text-xs text-white/70">{today[0]?.n ?? 0} orders</p>
            </div>

            <div className="admin-kpi admin-kpi-warm">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Last 7 days</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/10 text-accent">
                  <TrendingUp className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">
                {formatXAF(Number(week[0]?.total ?? 0))}
              </p>
              <p className="mt-1.5 text-xs text-muted">{week[0]?.n ?? 0} orders</p>
            </div>

            <div className="admin-kpi">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Last 30 days</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-ink-soft">
                  <ShoppingBag className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">
                {formatXAF(Number(month[0]?.total ?? 0))}
              </p>
              <p className="mt-1.5 text-xs text-muted">{month[0]?.n ?? 0} orders</p>
            </div>

            <div className="admin-kpi">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Customers</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-ink-soft">
                  <Users className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">
                {String(customerCount[0]?.n ?? 0)}
              </p>
              <p className="mt-1.5 text-xs text-muted">Registered accounts</p>
            </div>
          </>
        ) : (
          <>
            <div className="admin-kpi admin-kpi-accent">
              <div className="flex items-center justify-between">
                <p className="text-[0.66rem] font-medium uppercase tracking-[0.2em] text-white/70">
                  Orders to fulfil
                </p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-white">
                  <ShoppingBag className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-white">{String(queue[0]?.n ?? 0)}</p>
            </div>

            <div className="admin-kpi">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Low stock lines</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-800">
                  <AlertTriangle className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">{String(lowStock.length)}</p>
            </div>

            <div className="admin-kpi">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Upcoming appointments</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/10 text-accent">
                  <Calendar className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">{String(upcoming.length)}</p>
            </div>

            <div className="admin-kpi">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Orders this week</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-ink-soft">
                  <TrendingUp className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-3xl tabular-nums text-ink">{String(week[0]?.n ?? 0)}</p>
            </div>
          </>
        )}
      </div>

      {/* Charts & Analytics Section */}
      {showMoney ? (
        <section className="grid gap-6 lg:grid-cols-12">
          <div className="card p-6 lg:col-span-7">
            <p className="eyebrow">Revenue — last 14 days</p>
            <SalesTrend points={trend} />
          </div>

          <div className="flex flex-col gap-6 lg:col-span-5">
            <div className="card flex-1 p-6">
              <p className="eyebrow">Best sellers</p>
              <ul className="mt-5 space-y-4">
                {bestSellers.map((row) => {
                  const max = Number(bestSellers[0]?.qty ?? 1);
                  const pct = Math.round((Number(row.qty) / max) * 100);
                  return (
                    <li key={row.name}>
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="truncate font-medium text-ink">{row.name}</span>
                        <span className="shrink-0 text-xs text-muted tabular-nums">{row.qty} sold</span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-accent-soft">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                      </div>
                    </li>
                  );
                })}
                {bestSellers.length === 0 ? (
                  <li className="text-sm text-muted">No sales recorded yet.</li>
                ) : null}
              </ul>
            </div>

            <div className="card p-6">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Exports</p>
                <span className="text-xs text-muted">For your accountant</span>
              </div>
              <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">
                Download a clean CSV of orders or a monthly sales summary — enough for bookkeeping,
                without pretending to be an accounting system.
              </p>
              <div className="mt-4 flex flex-wrap gap-2.5">
                <a className="btn btn-secondary btn-sm" href="/api/admin/export?type=orders">Orders CSV</a>
                <a className="btn btn-secondary btn-sm" href="/api/admin/export?type=summary">Sales summary CSV</a>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Recent Orders, Low Stock & Upcoming Appointments Panels */}
      <section className="grid gap-6 lg:grid-cols-12">
        <div className="card p-6 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <h2 className="display text-2xl text-ink">Recent orders</h2>
            {canFulfilOrders(user.role) ? (
              <Link href="/admin/orders" className="inline-flex items-center gap-1 text-xs font-medium text-accent link-underline">
                Open the queue
                <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
              </Link>
            ) : null}
          </div>
          <ul className="mt-5 divide-y divide-line">
            {recent.map((order) => (
              <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 text-sm">
                <div className="min-w-0">
                  <Link href={`/admin/orders/${order.id}`} className="font-medium text-ink link-underline">
                    {order.orderNumber}
                  </Link>
                  <p className="text-xs text-muted">{order.customerName}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-medium tabular-nums text-ink">{formatXAF(order.total)}</span>
                  <StatusPill status={order.status} />
                </div>
              </li>
            ))}
            {recent.length === 0 ? (
              <li className="py-6 text-center text-sm text-muted">No orders yet.</li>
            ) : null}
          </ul>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <div className="card p-6">
            <div className="flex items-center justify-between">
              <h2 className="display text-2xl text-ink">Low stock</h2>
              <Link href="/admin/inventory" className="text-xs text-accent link-underline">
                Stock counts
              </Link>
            </div>
            <ul className="mt-4 divide-y divide-line">
              {lowStock.map((row) => (
                <li key={row.variant.id} className="flex items-center justify-between gap-2 py-3 text-sm">
                  <span className="truncate">
                    <span className="font-medium text-ink">{row.product.name}</span>
                    <span className="block text-xs text-muted">
                      {row.variant.size} / {row.variant.colour}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                      row.variant.stockQty === 0
                        ? "bg-red-50 text-red-700"
                        : "bg-amber-50 text-amber-800"
                    }`}
                  >
                    {row.variant.stockQty} left
                  </span>
                </li>
              ))}
              {lowStock.length === 0 ? (
                <li className="py-4 text-sm text-muted">Everything is well stocked.</li>
              ) : null}
            </ul>
          </div>

          <div className="card p-6">
            <div className="flex items-center justify-between">
              <h2 className="display text-2xl text-ink">Next appointments</h2>
              <Link href="/admin/appointments" className="text-xs text-accent link-underline">
                Calendar
              </Link>
            </div>
            <ul className="mt-4 space-y-2.5 text-sm">
              {upcoming.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas/50 px-3.5 py-3"
                >
                  <span className="min-w-0 truncate">
                    <span className="font-medium text-ink">{a.guestName}</span>
                    <span className="block text-xs text-muted">{a.service}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-soft tabular-nums">
                    {formatDateTime(a.slotStart)}
                  </span>
                </li>
              ))}
              {upcoming.length === 0 ? (
                <li className="py-2 text-sm text-muted">No appointments booked.</li>
              ) : null}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
