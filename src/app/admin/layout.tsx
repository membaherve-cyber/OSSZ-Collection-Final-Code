import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import {
  canEnterBackOffice,
  canFulfilOrders,
  canManageCatalogue,
  getCurrentUser,
  getLoginRedirectUrl,
  isAdmin,
} from "@/lib/auth";
import { AdminBack } from "@/components/admin-back";
import { AdminSidebar, type AdminNavGroup } from "@/components/admin/admin-sidebar";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect(await getLoginRedirectUrl("/admin"));
  if (!canEnterBackOffice(user.role)) redirect("/account");

  const groups: AdminNavGroup[] = [];

  if (canFulfilOrders(user.role)) {
    groups.push({
      title: "Operations",
      links: [
        ["/admin", "Dashboard"],
        ["/admin/orders", "Orders queue"],
        ["/admin/inventory", "Stock counts"],
        ["/admin/appointments", "Appointments"],
        ["/admin/notifications", "Customer messages"],
        ["/admin/contact", "Contact inbox"],
        ["/admin/ai-gaps", "AI gaps"],
      ],
    });
  }
  if (canManageCatalogue(user.role)) {
    groups.push({
      title: "Content",
      links: [
        ...(canFulfilOrders(user.role) ? [] : ([["/admin", "Dashboard"]] as Array<[string, string]>)),
        ["/admin/products", "Products"],
        ["/admin/collections", "Collections"],
        ["/admin/homepage", "Homepage blocks"],
        ["/admin/lookbook", "Lookbook"],
        ["/admin/journal", "Journal"],
        ["/admin/media", "Media library"],
      ],
    });
  }
  if (isAdmin(user.role)) {
    groups.push({
      title: "Business",
      links: [
        ["/admin/customers", "Customers"],
        ["/admin/coupons", "Discounts"],
        ["/admin/settings", "Settings & concierge"],
        ["/admin/staff", "Staff & roles"],
        ["/admin/hosting-health", "Hosting health"],
      ],
    });
  }

  return (
    <div className="admin-shell min-h-screen bg-canvas">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col lg:flex-row lg:items-start lg:gap-8 lg:px-8 lg:py-8">
        <AdminSidebar
          groups={groups}
          userName={user.fullName || user.email}
          userEmail={user.email}
          userRole={user.role}
        />
        <section className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-0 lg:py-1">
          <div className="mx-auto max-w-[1140px]">
            <AdminBack />
            {children}
          </div>
        </section>
      </div>
    </div>
  );
}
