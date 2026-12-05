"use client";

import type { ReactNode } from "react";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@/lib/actions";

const initial: ActionState = { ok: false, message: "" };

export function ActionForm({
  action,
  children,
  submitLabel = "Save",
  className = "",
  compact = false,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  children: ReactNode;
  submitLabel?: string;
  className?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(action, initial);

  useEffect(() => {
    if (state.ok) {
      router.refresh();
    }
  }, [state, router]);

  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (pending) e.preventDefault();
      }}
      className={className}
    >
      {children}
      <div className={`flex items-center gap-3 ${compact ? "mt-3" : "mt-6"}`}>
        <button type="submit" className={`btn btn-primary ${compact ? "btn-sm" : ""}`} disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {state.message ? (
          <span
            role={state.ok ? "status" : "alert"}
            className={`text-xs ${state.ok ? "text-accent" : "text-red-600"}`}
          >
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
