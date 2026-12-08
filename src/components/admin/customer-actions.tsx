"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

export function CustomerActions({
  userId,
  isActive,
  role,
}: {
  userId: number;
  isActive: boolean;
  role: string;
}) {
  const [pending, setPending] = useState(false);
  const router = useRouter();

  async function toggle() {
    if (role === "admin") return; // never deactivate admins from the list
    if (!confirm(isActive ? "Deactivate this account? They will no longer be able to sign in." : "Reactivate this account?")) return;
    setPending(true);
    try {
      const res = await fetch("/api/admin/customers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, action: isActive ? "deactivate" : "activate" }),
      });
      if (res.ok) router.refresh();
    } finally {
      setPending(false);
    }
  }

  if (role === "admin") return <span className="text-xs text-muted">protected</span>;

  return (
    <button
      type="button"
      className={`text-xs link-underline ${isActive ? "text-red-700" : "text-emerald-700"}`}
      onClick={() => void toggle()}
      disabled={pending}
    >
      {pending ? "…" : isActive ? "Deactivate" : "Activate"}
    </button>
  );
}

export function AddCustomerForm() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    setError("");

    const form = new FormData(event.currentTarget);
    const payload = {
      action: "create",
      fullName: String(form.get("fullName") ?? "").trim(),
      email: String(form.get("email") ?? "").trim().toLowerCase(),
      phone: String(form.get("phone") ?? "").trim(),
      password: String(form.get("password") ?? ""),
    };

    try {
      const res = await fetch("/api/admin/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        setError(data.message || "Could not create the customer.");
        return;
      }
      setMessage("Customer created. Share the temporary password with them securely.");
      (event.target as HTMLFormElement).reset();
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="card mt-6 grid gap-3 p-5 sm:grid-cols-2">
      <p className="col-span-full eyebrow">Manually add a customer</p>
      <input name="fullName" className="field" placeholder="Full name" required />
      <input name="email" className="field" type="email" placeholder="Email address" required />
      <input name="phone" className="field" placeholder="+237 6.. .. .. .." />
      <input name="password" className="field" type="password" placeholder="Temporary password (min. 6)" minLength={6} required />
      <div className="col-span-full flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary btn-sm" disabled={pending}>
          {pending ? "Creating…" : "Create customer"}
        </button>
        {message ? <span className="text-xs text-emerald-700">{message}</span> : null}
        {error ? <span className="text-xs text-red-600">{error}</span> : null}
      </div>
      <p className="col-span-full text-[11px] text-muted">Created accounts are marked “Staff” as their registration method. They can sign in immediately.</p>
    </form>
  );
}
