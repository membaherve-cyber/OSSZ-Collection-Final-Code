import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, users } from "@/db/schema";
import { formatDate, formatXAF } from "@/lib/utils";

import { guardPage } from "@/lib/guard";
import { AddCustomerForm, CustomerActions } from "@/components/admin/customer-actions";
import { BadgeCheck, ShieldCheck, MessageCircle, Mail, UserCog, Users } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function CustomersPage() {
  await guardPage("admin");
  const rows = await db
    .select({
      user: users,
      orderCount: sql<number>`count(${orders.id})`,
      spend: sql<number>`coalesce(sum(${orders.total}),0)`,
    })
    .from(users)
    .leftJoin(orders, eq(orders.userId, users.id))
    .where(eq(users.role, "customer"))
    .groupBy(users.id)
    .orderBy(desc(sql`coalesce(sum(${orders.total}),0)`));

  const guests = await db
    .select({
      email: orders.guestEmail,
      name: orders.customerName,
      phone: orders.guestPhone,
      n: sql<number>`count(*)`,
      spend: sql<number>`sum(${orders.total})`,
    })
    .from(orders)
    .where(sql`${orders.userId} is null`)
    .groupBy(orders.guestEmail, orders.customerName, orders.guestPhone);

  return (
    <div>
      <h1 className="display text-3xl">Customers</h1>
      <p className="mt-2 text-sm text-ink-soft">Registered accounts and guest buyers, with lifetime value.</p>

      <h2 className="display mt-8 text-2xl">Accounts</h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase text-muted">
              <th className="py-3">Name</th><th>Email</th><th>Phone</th><th>Joined via</th><th>Verified</th><th>Orders</th><th>Lifetime value</th><th>Joined</th><th>Active</th><th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const method = row.user.registrationMethod ?? "email";
              const methodBadge = {
                email: { label: "Email OTP", icon: Mail },
                whatsapp: { label: "WhatsApp OTP", icon: MessageCircle },
                google: { label: "Google", icon: Users },
                manual: { label: "Staff", icon: UserCog },
                guest_checkout: { label: "Guest checkout", icon: Users },
              }[method] ?? { label: method, icon: Users };
              const MethodIcon = methodBadge.icon;
              const emailOk = Boolean(row.user.emailVerifiedAt);
              const phoneOk = Boolean(row.user.phoneVerifiedAt);
              return (
                <tr key={row.user.id} className="border-b border-line/60">
                  <td className="py-2 font-medium">{row.user.fullName || "—"}</td>
                  <td>{row.user.email}</td>
                  <td>{row.user.phone ?? "—"}</td>
                  <td>
                    <span className="inline-flex items-center gap-1.5 rounded-sm border border-line px-2 py-0.5 text-[11px] text-ink-soft">
                      <MethodIcon size={12} strokeWidth={1.75} />
                      {methodBadge.label}
                    </span>
                  </td>
                  <td>
                    <span className="inline-flex items-center gap-1.5">
                      <span title={emailOk ? "Email verified" : "Email not verified"} className={emailOk ? "text-emerald-700" : "text-amber-700"}>
                        <BadgeCheck size={14} strokeWidth={1.75} />
                      </span>
                      <span title={phoneOk ? "Phone verified" : "Phone not verified"} className={phoneOk ? "text-emerald-700" : "text-muted"}>
                        <ShieldCheck size={14} strokeWidth={1.75} />
                      </span>
                    </span>
                  </td>
                  <td>{Number(row.orderCount)}</td>
                  <td>{formatXAF(Number(row.spend))}</td>
                  <td className="text-xs text-muted">{formatDate(row.user.createdAt)}</td>
                  <td>{row.user.isActive ? <span className="text-emerald-700 text-xs">Active</span> : <span className="text-red-700 text-xs">Deactivated</span>}</td>
                  <td>
                    <CustomerActions userId={row.user.id} isActive={row.user.isActive} role={row.user.role} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h2 className="display mt-10 text-2xl">Guest buyers</h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase text-muted">
              <th className="py-3">Name</th><th>Email</th><th>Phone</th><th>Orders</th><th>Spend</th>
            </tr>
          </thead>
          <tbody>
            {guests.map((g) => (
              <tr key={`${g.email}-${g.phone}`} className="border-b border-line/60">
                <td className="py-2">{g.name}</td><td>{g.email}</td><td>{g.phone}</td>
                <td>{Number(g.n)}</td><td>{formatXAF(Number(g.spend))}</td>
              </tr>
            ))}
            {guests.length === 0 ? <tr><td className="py-3 text-muted" colSpan={5}>No guest orders yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <AddCustomerForm />
    </div>
  );
}
