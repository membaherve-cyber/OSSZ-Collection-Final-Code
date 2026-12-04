"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function AdminNavLink({ href, label }: { href: string; label: string }) {
  const pathname = usePathname() ?? "";
  const isActive =
    href === "/admin"
      ? pathname === "/admin"
      : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Link
      href={href}
      aria-current={isActive ? "page" : undefined}
      className={`border-b border-line py-2 transition-colors ${
        isActive
          ? "font-medium text-accent"
          : "text-ink-soft hover:text-accent"
      }`}
    >
      {label}
    </Link>
  );
}
