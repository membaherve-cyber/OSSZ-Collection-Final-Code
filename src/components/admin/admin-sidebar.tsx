"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  Bell,
  BookOpen,
  Boxes,
  Calendar,
  ExternalLink,
  HardDrive,
  FolderOpen,
  Images,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Mail,
  Menu,
  Settings,
  ShieldCheck,
  Shirt,
  ShoppingBag,
  Sparkles,
  Tag,
  Users,
  X,
} from "lucide-react";
import { SignOutButton } from "@/components/auth-forms";

export interface AdminNavGroup {
  title: string;
  links: Array<[string, string]>;
}

interface AdminSidebarProps {
  groups: AdminNavGroup[];
  userName: string;
  userEmail: string;
  userRole: string;
}

function NavIcon({ href, active }: { href: string; active: boolean }) {
  const cls = `h-4 w-4 shrink-0 transition-colors ${
    active ? "text-white" : "text-muted group-hover:text-accent"
  }`;
  const sw = 1.65;

  switch (href) {
    case "/admin":
      return <LayoutDashboard className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/orders":
      return <ShoppingBag className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/inventory":
      return <Boxes className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/appointments":
      return <Calendar className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/notifications":
      return <Bell className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/contact":
      return <Mail className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/ai-gaps":
      return <Sparkles className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/products":
      return <Shirt className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/collections":
      return <Layers className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/homepage":
      return <LayoutTemplate className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/lookbook":
      return <Images className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/journal":
      return <BookOpen className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/media":
      return <FolderOpen className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/customers":
      return <Users className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/coupons":
      return <Tag className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/settings":
      return <Settings className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/staff":
      return <ShieldCheck className={cls} strokeWidth={sw} aria-hidden />;
    case "/admin/hosting-health":
      return <HardDrive className={cls} strokeWidth={sw} aria-hidden />;
    default:
      return <LayoutDashboard className={cls} strokeWidth={sw} aria-hidden />;
  }
}

function getInitials(name: string, email: string): string {
  const src = (name || email || "O").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return src.slice(0, 2).toUpperCase();
}

export function AdminSidebar({ groups, userName, userEmail, userRole }: AdminSidebarProps) {
  const pathname = usePathname() ?? "";
  const [mobileOpen, setMobileOpen] = useState(false);

  const initials = getInitials(userName, userEmail);

  const navContent = (
    <div className="flex h-full flex-col">
      {/* Brand + Account Header */}
      <div className="border-b border-line px-5 pb-5 pt-5">
        <div className="flex items-center justify-between gap-2">
          <Link href="/admin" className="flex items-center gap-2.5" onClick={() => setMobileOpen(false)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-ossz.png" alt="OSSZ Collections" className="h-6 w-auto" />
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6rem] font-medium uppercase tracking-[0.16em] text-accent">
              Back office
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-accent-soft hover:text-ink lg:hidden"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-3 rounded-xl border border-line/80 bg-canvas/70 px-3 py-2.5">
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-xs font-medium tracking-wider text-white"
          >
            {initials}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-ink">{userName || userEmail}</p>
            <p className="mt-0.5 text-[0.65rem] font-medium uppercase tracking-[0.16em] text-accent">
              {userRole}
            </p>
          </div>
        </div>
      </div>

      {/* Preserved Navigation Groups & Links */}
      <nav aria-label="Back office navigation" className="flex-1 space-y-6 overflow-y-auto px-3.5 py-5">
        {groups.map((group) => (
          <div key={group.title}>
            <p className="px-3 text-[0.64rem] font-medium uppercase tracking-[0.2em] text-muted">
              {group.title}
            </p>
            <div className="mt-2 space-y-0.5">
              {group.links.map(([href, label]) => {
                const isActive =
                  href === "/admin"
                    ? pathname === "/admin"
                    : pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.84rem] transition-all ${
                      isActive
                        ? "bg-ink font-medium text-white shadow-xs"
                        : "text-ink-soft hover:bg-accent-soft/80 hover:text-ink"
                    }`}
                  >
                    <NavIcon href={href} active={isActive} />
                    <span className="truncate">{label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer Actions */}
      <div className="border-t border-line px-4 py-4">
        <div className="flex flex-col gap-2 text-xs">
          <Link
            href="/"
            className="flex items-center justify-between rounded-xl px-3 py-2 text-ink-soft transition-colors hover:bg-accent-soft hover:text-ink"
          >
            <span>View the live site →</span>
            <ExternalLink className="h-3.5 w-3.5 text-muted" strokeWidth={1.65} aria-hidden />
          </Link>
          <div className="px-3 py-1">
            <SignOutButton className="text-xs text-muted transition-colors hover:text-accent link-underline" />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Mobile / Tablet Compact Top Bar */}
      <div className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-paper/95 px-4 py-3 backdrop-blur print:hidden lg:hidden">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open back office menu"
            aria-expanded={mobileOpen}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-paper text-ink hover:border-ink"
          >
            <Menu className="h-4 w-4" strokeWidth={1.75} />
          </button>
          <div>
            <p className="text-[0.62rem] font-medium uppercase tracking-[0.18em] text-accent">
              Back office
            </p>
            <p className="text-sm font-medium leading-tight text-ink">{userName || userEmail}</p>
          </div>
        </div>
        <span className="rounded-full border border-line bg-canvas px-2.5 py-1 text-[0.65rem] font-medium uppercase tracking-[0.14em] text-ink-soft">
          {userRole}
        </span>
      </div>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden print:hidden" role="dialog" aria-modal="true" aria-label="Back office navigation">
          <div
            className="fixed inset-0 bg-ink/40 backdrop-blur-[2px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 z-10 w-[280px] max-w-[85vw] bg-paper shadow-2xl">
            {navContent}
          </aside>
        </div>
      ) : null}

      {/* Desktop Clean White Fixed/Sticky Vertical Sidebar */}
      <aside className="hidden print:hidden lg:sticky lg:top-24 lg:block lg:h-[calc(100vh-7rem)] lg:w-[264px] lg:shrink-0 lg:overflow-hidden lg:rounded-2xl lg:border lg:border-line lg:bg-paper lg:shadow-[0_1px_2px_rgba(27,25,23,0.03),0_12px_30px_-24px_rgba(27,25,23,0.18)]">
        {navContent}
      </aside>
    </>
  );
}
