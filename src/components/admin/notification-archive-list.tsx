"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Clock,
  Mail,
  MessageSquare,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  deleteNotificationAction,
  toggleArchiveNotificationAction,
} from "@/lib/admin-actions";
import { StatusPill } from "@/components/ui";
import { formatDateTime, waLink } from "@/lib/utils";

export interface ArchivedNotificationItem {
  id: number;
  orderId: number | null;
  orderNumber: string | null;
  appointmentId: number | null;
  contactMessageId: number | null;
  messageType: string;
  channel: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  isArchived: boolean;
  error: string;
  createdAt: string;
}

const TYPE_LABELS: Record<string, string> = {
  order_confirmation: "Order confirmation",
  delivery_update: "Delivery update",
  appointment: "Appointment",
  contact_reply: "Contact reply",
  general: "General",
};

function inferType(item: ArchivedNotificationItem): string {
  if (item.messageType && item.messageType !== "general") return item.messageType;
  const subj = item.subject.toLowerCase();
  if (item.contactMessageId) return "contact_reply";
  if (item.appointmentId) return "appointment";
  if (item.orderId) {
    if (subj.includes("new order") || subj.includes("your ossz order") || subj.includes("confirmation")) {
      return "order_confirmation";
    }
    return "delivery_update";
  }
  return "general";
}

export function NotificationArchiveList({
  initialItems,
  canDelete,
}: {
  initialItems: ArchivedNotificationItem[];
  canDelete: boolean;
}) {
  const router = useRouter();
  const [items, setItems] = useState<ArchivedNotificationItem[]>(initialItems);
  const [archiveTab, setArchiveTab] = useState<"all" | "active" | "archived">("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [confirmItem, setConfirmItem] = useState<ArchivedNotificationItem | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [isPending, startTransition] = useTransition();

  const stats = useMemo(() => {
    let queued = 0;
    let sent = 0;
    let failed = 0;
    let archived = 0;
    for (const item of items) {
      if (item.status === "queued") queued++;
      else if (item.status === "sent") sent++;
      else if (item.status === "failed") failed++;
      if (item.isArchived) archived++;
    }
    return { total: items.length, queued, sent, failed, archived };
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (archiveTab === "active" && item.isArchived) return false;
      if (archiveTab === "archived" && !item.isArchived) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      const inferred = inferType(item);
      if (typeFilter !== "all" && inferred !== typeFilter) return false;
      if (q) {
        const hay = `${item.recipient} ${item.orderNumber ?? ""} ${item.subject} ${item.body} ${item.channel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, archiveTab, statusFilter, typeFilter, query]);

  function handleToggleArchive(item: ArchivedNotificationItem) {
    setBusyId(item.id);
    setFeedback(null);
    const nextArchived = !item.isArchived;
    startTransition(async () => {
      try {
        const res = await toggleArchiveNotificationAction(item.id, nextArchived);
        if (!res.ok) {
          setFeedback({ ok: false, text: res.message });
          return;
        }
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, isArchived: nextArchived } : row)),
        );
        setFeedback({ ok: true, text: res.message });
        router.refresh();
      } catch (err) {
        setFeedback({
          ok: false,
          text: err instanceof Error ? err.message : "Could not update archive status.",
        });
      } finally {
        setBusyId(null);
      }
    });
  }

  function handleConfirmDelete() {
    if (!confirmItem || !canDelete) return;
    const target = confirmItem;
    setBusyId(target.id);
    setFeedback(null);
    startTransition(async () => {
      try {
        const res = await deleteNotificationAction(target.id);
        if (!res.ok) {
          setFeedback({ ok: false, text: res.message });
          return;
        }
        setItems((prev) => prev.filter((row) => row.id !== target.id));
        setConfirmItem(null);
        setFeedback({ ok: true, text: res.message });
        router.refresh();
      } catch (err) {
        setFeedback({
          ok: false,
          text: err instanceof Error ? err.message : "Failed to delete message.",
        });
      } finally {
        setBusyId(null);
      }
    });
  }

  return (
    <div className="space-y-6">
      {/* Compact Archive Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="admin-kpi">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Total recorded</p>
            <Mail className="h-4 w-4 text-muted" strokeWidth={1.65} aria-hidden />
          </div>
          <p className="display mt-2 text-2xl tabular-nums text-ink">{stats.total}</p>
          <p className="mt-1 text-xs text-muted">{stats.archived} archived</p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Queued</p>
            <Clock className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden />
          </div>
          <p className="display mt-2 text-2xl tabular-nums text-ink">{stats.queued}</p>
          <p className="mt-1 text-xs text-muted">Ready for WhatsApp / email</p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Delivered</p>
            <CheckCircle2 className="h-4 w-4 text-emerald-700" strokeWidth={1.65} aria-hidden />
          </div>
          <p className="display mt-2 text-2xl tabular-nums text-ink">{stats.sent}</p>
          <p className="mt-1 text-xs text-muted">Sent successfully</p>
        </div>

        <div className="admin-kpi">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Failed</p>
            <XCircle className="h-4 w-4 text-red-600" strokeWidth={1.65} aria-hidden />
          </div>
          <p className="display mt-2 text-2xl tabular-nums text-ink">{stats.failed}</p>
          <p className="mt-1 text-xs text-muted">Needs attention</p>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback ? (
        <div
          role={feedback.ok ? "status" : "alert"}
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Filter & Search Toolbar */}
      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Archive view">
            {(
              [
                ["all", `All (${stats.total})`],
                ["active", `Active (${stats.total - stats.archived})`],
                ["archived", `Archived (${stats.archived})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={archiveTab === key}
                onClick={() => setArchiveTab(key)}
                className={`chip cursor-pointer ${archiveTab === key ? "chip-active" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              strokeWidth={1.65}
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search recipient, order, subject…"
              aria-label="Search customer messages"
              className="field pl-9"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-3">
          <select
            aria-label="Filter by message type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="field w-auto py-1.5 text-xs"
          >
            <option value="all">All message types</option>
            <option value="order_confirmation">Order confirmations</option>
            <option value="delivery_update">Delivery updates</option>
            <option value="appointment">Appointments</option>
            <option value="contact_reply">Contact replies</option>
            <option value="general">General</option>
          </select>

          <select
            aria-label="Filter by delivery status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="field w-auto py-1.5 text-xs"
          >
            <option value="all">All statuses</option>
            <option value="queued">Queued</option>
            <option value="sent">Sent</option>
            <option value="failed">Failed</option>
          </select>

          {(typeFilter !== "all" || statusFilter !== "all" || query) ? (
            <button
              type="button"
              onClick={() => {
                setTypeFilter("all");
                setStatusFilter("all");
                setQuery("");
              }}
              className="btn btn-ghost btn-sm text-xs"
            >
              Reset filters
            </button>
          ) : null}
        </div>
      </div>

      {/* Messages Archive List */}
      {filtered.length === 0 ? (
        <div className="card px-6 py-14 text-center">
          <MessageSquare className="mx-auto h-7 w-7 text-muted" strokeWidth={1.5} aria-hidden />
          <p className="mt-3 text-sm font-medium text-ink">
            {items.length === 0
              ? "No messages yet. They appear as orders are placed."
              : "No archived messages match your current filters."}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {filtered.map((item) => {
            const inferredType = inferType(item);
            const typeLabel = TYPE_LABELS[inferredType] ?? "General";
            const isBusy = busyId === item.id && isPending;

            return (
              <li
                key={item.id}
                className={`card p-5 text-sm transition-opacity ${item.isArchived ? "bg-paper/80" : ""}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip text-[0.65rem] capitalize">{item.channel}</span>
                    <span className="rounded-full bg-accent/10 px-2.5 py-0.5 text-[0.65rem] font-medium text-accent">
                      {typeLabel}
                    </span>
                    {item.isArchived ? (
                      <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[0.65rem] text-muted">
                        Archived
                      </span>
                    ) : null}
                    {item.orderNumber ? (
                      <Link
                        href={item.orderId ? `/admin/orders/${item.orderId}` : "/admin/orders"}
                        className="text-xs font-medium text-accent link-underline"
                      >
                        {item.orderNumber}
                      </Link>
                    ) : null}
                    <span className="text-xs text-ink-soft">{item.recipient}</span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <StatusPill
                      status={
                        item.status === "sent"
                          ? "delivered"
                          : item.status === "failed"
                            ? "cancelled"
                            : "placed"
                      }
                    />
                    <span className="text-[0.68rem] text-muted tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </span>
                  </div>
                </div>

                {item.subject ? <p className="mt-3 font-medium text-ink">{item.subject}</p> : null}
                <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-ink-soft">
                  {item.body}
                </p>
                {item.error ? <p className="mt-2 text-xs text-red-600">{item.error}</p> : null}

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {item.status === "queued" && item.channel !== "email" && item.recipient ? (
                      <a
                        href={waLink(item.recipient, item.body)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        Send on WhatsApp
                      </a>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleArchive(item)}
                      className="btn btn-ghost btn-sm inline-flex items-center gap-1.5 text-xs"
                    >
                      {item.isArchived ? (
                        <>
                          <ArchiveRestore className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden />
                          Restore
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden />
                          Archive
                        </>
                      )}
                    </button>

                    {canDelete ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmItem(item)}
                        className="btn btn-ghost btn-sm inline-flex items-center gap-1.5 text-xs text-red-600 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden />
                        Delete
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Confirmation Modal for Safe Administrator Deletion */}
      {confirmItem ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-notif-title"
        >
          <div className="card w-full max-w-md p-6 shadow-2xl">
            <h2 id="delete-notif-title" className="display text-xl text-ink">
              Delete archived message?
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              This permanently removes this {confirmItem.channel} message record for{" "}
              <strong className="text-ink">{confirmItem.recipient}</strong> from the archive.
              Related orders and delivery statuses will not be affected.
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={isPending}
                onClick={() => setConfirmItem(null)}
                className="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={handleConfirmDelete}
                className="btn btn-sm bg-red-600 text-white hover:bg-red-700"
              >
                {isPending ? "Deleting…" : "Confirm delete"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
