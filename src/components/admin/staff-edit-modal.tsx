"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, X } from "lucide-react";
import { updateStaffAction } from "@/lib/admin-actions";
import type { ActionState } from "@/lib/actions";

export interface StaffMemberRecord {
  id: number;
  fullName: string;
  email: string;
  username: string | null;
  phone: string | null;
  role: string;
}

const initialState: ActionState = { ok: false, message: "" };

export function StaffEditModal({
  member,
  isSelf,
}: {
  member: StaffMemberRecord;
  isSelf: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(updateStaffAction, initialState);

  useEffect(() => {
    if (state.ok) {
      router.refresh();
      const timer = window.setTimeout(() => setOpen(false), 600);
      return () => window.clearTimeout(timer);
    }
  }, [state, router]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn btn-secondary btn-sm inline-flex items-center gap-1.5"
        aria-label={`Edit ${member.fullName || member.email}`}
      >
        <Pencil className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
        Edit
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`edit-staff-${member.id}`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !pending) setOpen(false);
          }}
        >
          <div className="card w-full max-w-lg p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-line pb-4">
              <div>
                <p className="eyebrow">Edit team account</p>
                <h3 id={`edit-staff-${member.id}`} className="display mt-1 text-2xl text-ink">
                  {member.fullName || member.email}
                </h3>
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={() => setOpen(false)}
                aria-label="Close modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-accent-soft hover:text-ink"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>

            <form action={formAction} className="mt-5 grid gap-4 sm:grid-cols-2">
              <input type="hidden" name="id" value={member.id} />

              <div className="sm:col-span-2">
                <label className="label" htmlFor={`edit-name-${member.id}`}>Full name</label>
                <input
                  id={`edit-name-${member.id}`}
                  name="fullName"
                  defaultValue={member.fullName}
                  className="field"
                />
              </div>

              <div>
                <label className="label" htmlFor={`edit-email-${member.id}`}>Email</label>
                <input
                  id={`edit-email-${member.id}`}
                  name="email"
                  type="email"
                  required
                  defaultValue={member.email}
                  className="field"
                />
              </div>

              <div>
                <label className="label" htmlFor={`edit-user-${member.id}`}>Username (optional)</label>
                <input
                  id={`edit-user-${member.id}`}
                  name="username"
                  defaultValue={member.username ?? ""}
                  placeholder="admin"
                  className="field"
                />
              </div>

              <div>
                <label className="label" htmlFor={`edit-phone-${member.id}`}>Phone</label>
                <input
                  id={`edit-phone-${member.id}`}
                  name="phone"
                  defaultValue={member.phone ?? ""}
                  placeholder="+237 6…"
                  className="field"
                />
              </div>

              <div>
                <label className="label" htmlFor={`edit-role-${member.id}`}>Role</label>
                <select
                  id={`edit-role-${member.id}`}
                  name="role"
                  defaultValue={member.role}
                  className="field"
                >
                  <option value="uploader" disabled={isSelf}>
                    Content uploader — catalogue &amp; content only
                  </option>
                  <option value="staff" disabled={isSelf}>
                    Staff — orders, stock, appointments
                  </option>
                  <option value="admin">Admin — everything</option>
                  <option value="customer" disabled={isSelf}>
                    Customer — no back office
                  </option>
                </select>
                {isSelf ? (
                  <p className="mt-1 text-[0.68rem] text-muted">
                    You cannot demote your own administrator role.
                  </p>
                ) : null}
              </div>

              <div className="sm:col-span-2">
                <label className="label" htmlFor={`edit-pw-${member.id}`}>
                  New password (leave blank to keep current)
                </label>
                <input
                  id={`edit-pw-${member.id}`}
                  name="password"
                  type="password"
                  minLength={6}
                  autoComplete="new-password"
                  placeholder="••••••"
                  className="field"
                />
              </div>

              {state.message ? (
                <div
                  role={state.ok ? "status" : "alert"}
                  className={`sm:col-span-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    state.ok
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : "border-red-200 bg-red-50 text-red-700"
                  }`}
                >
                  {state.message}
                </div>
              ) : null}

              <div className="sm:col-span-2 mt-2 flex justify-end gap-2.5 border-t border-line pt-4">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setOpen(false)}
                  className="btn btn-secondary btn-sm"
                >
                  Cancel
                </button>
                <button type="submit" disabled={pending} className="btn btn-primary btn-sm">
                  {pending ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
