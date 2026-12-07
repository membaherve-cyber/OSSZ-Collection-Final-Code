"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Edit3,
  Film,
  Image as ImageIcon,
  Monitor,
  Plus,
  Search,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import {
  deletePromoMediaAction,
  savePromoMediaAction,
  togglePromoMediaAction,
} from "@/lib/admin-actions";
import {
  PROMO_DISPLAY_LOCATIONS,
  PROMO_LOCATION_SHORT_MAP,
  PROMO_MEDIA_STATUS_LABELS,
  type PromoMediaEffectiveStatus,
  type SerializedPromoMedia,
} from "@/lib/promo-media-types";
import {
  PromoMediaFormCard,
  createEmptyPromoMediaDraft,
  serializedToPromoMediaDraft,
  type PromoMediaDraft,
} from "@/components/admin/promo-media-editor";
import { formatBytes } from "@/lib/upload-client";
import { formatDate } from "@/lib/utils";

function mediaStatusTone(status: PromoMediaEffectiveStatus): string {
  switch (status) {
    case "active":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "scheduled":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "expired":
      return "border-red-200 bg-red-50 text-red-700";
    case "manual_only":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "coupon_inactive":
    case "disabled":
    default:
      return "border-line bg-accent-soft text-ink-soft";
  }
}

export function PromoMediaOverview({
  mediaItems,
  couponOptions,
  onToast,
}: {
  mediaItems: SerializedPromoMedia[];
  couponOptions: Array<{ id: number; code: string; name: string; isAutomatic: boolean }>;
  onToast: (msg: { ok: boolean; text: string }) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "image" | "video">("all");
  const [locationFilter, setLocationFilter] = useState<string>("all");

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<PromoMediaDraft>(() =>
    createEmptyPromoMediaDraft("", couponOptions[0]?.id),
  );
  const [errorMsg, setErrorMsg] = useState("");
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mediaItems.filter((m) => {
      if (typeFilter !== "all" && m.mediaType !== typeFilter) return false;
      if (locationFilter !== "all" && !m.displayLocations.includes(locationFilter as never)) {
        return false;
      }
      if (q) {
        const hay = `${m.campaignName} ${m.couponCode} ${m.couponName} ${m.heading} ${m.altText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [locationFilter, mediaItems, search, typeFilter]);

  function openAdd() {
    setDraft(createEmptyPromoMediaDraft("", couponOptions[0]?.id));
    setErrorMsg("");
    setDrawerOpen(true);
  }

  function openEdit(item: SerializedPromoMedia) {
    setDraft(serializedToPromoMediaDraft(item));
    setErrorMsg("");
    setDrawerOpen(true);
  }

  function handleSave() {
    setErrorMsg("");
    if (!draft.couponId) {
      setErrorMsg("Please select an associated coupon.");
      return;
    }
    if (!draft.mediaUrl.trim()) {
      setErrorMsg("Please upload a confirmed image or video before saving.");
      return;
    }
    startTransition(async () => {
      const fd = new FormData();
      if (draft.id) fd.set("id", String(draft.id));
      fd.set("couponId", String(draft.couponId));
      fd.set("campaignName", draft.campaignName.trim());
      fd.set("mediaType", draft.mediaType);
      fd.set("mediaUrl", draft.mediaUrl.trim());
      fd.set("posterUrl", draft.posterUrl.trim());
      fd.set("imagekitFileId", draft.imagekitFileId.trim());
      fd.set("contentHash", draft.contentHash.trim());
      fd.set("mimeType", draft.mimeType.trim());
      fd.set("fileSize", String(draft.fileSize || 0));
      if (draft.width) fd.set("width", String(draft.width));
      if (draft.height) fd.set("height", String(draft.height));
      fd.set("altText", draft.altText.trim());
      fd.set("heading", draft.heading.trim());
      fd.set("description", draft.description.trim());
      fd.set("displayLocations", JSON.stringify(draft.displayLocations));
      fd.set("showDesktop", String(draft.showDesktop));
      fd.set("showMobile", String(draft.showMobile));
      fd.set("sortOrder", String(draft.sortOrder || 0));
      fd.set("priority", String(draft.priority || 0));
      fd.set("startsAt", draft.startsAt ? new Date(draft.startsAt).toISOString() : "");
      fd.set("expiresAt", draft.expiresAt ? new Date(draft.expiresAt).toISOString() : "");
      fd.set("isActive", String(draft.isActive));
      fd.set("destinationUrl", draft.destinationUrl.trim());
      fd.set("ctaLabel", draft.ctaLabel.trim());
      fd.set("ctaAction", draft.ctaAction);
      fd.set("mutedAutoplay", String(draft.mutedAutoplay));
      fd.set("showControls", String(draft.showControls));

      const res = await savePromoMediaAction({ ok: false, message: "" }, fd);
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      setDrawerOpen(false);
      onToast({ ok: true, text: res.message });
      router.refresh();
    });
  }

  function handleToggle(id: number) {
    startTransition(async () => {
      const res = await togglePromoMediaAction(id);
      onToast({ ok: res.ok, text: res.message });
      router.refresh();
    });
  }

  function handleDelete(id: number) {
    startTransition(async () => {
      const res = await deletePromoMediaAction(id);
      setDeleteId(null);
      onToast({ ok: res.ok, text: res.message });
      router.refresh();
    });
  }

  return (
    <section id="promotional-media" className="scroll-mt-24 border-t border-line pt-10 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Promotional Media &amp; Infographics</p>
          <h2 className="display mt-1 text-2xl text-ink">
            Campaign banners, infographics &amp; videos
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-soft">
            Upload, replace, schedule, and place coupon media across all 13 website locations.
            Shared ImageKit assets are preserved automatically if referenced elsewhere.
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          disabled={couponOptions.length === 0}
          className="btn btn-secondary btn-sm shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          Upload promotional media
        </button>
      </div>

      {/* Filter bar */}
      <div className="card grid gap-3 p-4 sm:grid-cols-[1.5fr_1fr_1.2fr]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search campaign, coupon code, or heading…"
            className="field !py-2 !pl-9 !text-xs"
            aria-label="Search promotional media"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as "all" | "image" | "video")}
          className="field !py-2 !text-xs"
          aria-label="Filter by media type"
        >
          <option value="all">All media types ({mediaItems.length})</option>
          <option value="image">Images &amp; infographics</option>
          <option value="video">Videos (MP4 / WebM)</option>
        </select>
        <select
          value={locationFilter}
          onChange={(e) => setLocationFilter(e.target.value)}
          className="field !py-2 !text-xs"
          aria-label="Filter by display location"
        >
          <option value="all">All display locations</option>
          {PROMO_DISPLAY_LOCATIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Table / Empty state */}
      {filtered.length === 0 ? (
        <div className="card flex flex-col items-center gap-2.5 px-6 py-12 text-center">
          <ImageIcon className="h-6 w-6 text-muted" />
          <h3 className="display text-xl text-ink">
            {mediaItems.length === 0
              ? "No promotional media uploaded yet"
              : "No promotional media matches these filters"}
          </h3>
          <p className="max-w-md text-xs text-ink-soft">
            {mediaItems.length === 0
              ? "Add a banner, infographic (JPG, PNG, WebP, GIF), or video (MP4, WebM) here or inside any coupon's Edit drawer."
              : "Clear your search or choose another display location."}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-muted">
                <th>Preview</th>
                <th>Campaign &amp; Heading</th>
                <th>Associated Coupon</th>
                <th>Type</th>
                <th>Display Location</th>
                <th>Schedule</th>
                <th>Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => (
                <tr key={item.id} className="border-b border-line/60 last:border-b-0">
                  <td className="w-28">
                    <div className="relative h-16 w-24 overflow-hidden rounded-lg border border-line bg-[#11100f]">
                      {item.mediaType === "video" ? (
                        item.posterUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={item.posterUrl}
                            alt={item.heading || item.couponCode}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center text-white/70">
                            <Film className="h-5 w-5" />
                          </div>
                        )
                      ) : (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={item.mediaUrl}
                          alt={item.altText || item.heading || item.couponCode}
                          loading="lazy"
                          className="h-full w-full object-contain"
                        />
                      )}
                    </div>
                  </td>

                  <td className="max-w-[200px]">
                    <p className="truncate font-medium text-ink">
                      {item.campaignName || item.heading || item.couponName}
                    </p>
                    {item.heading && item.campaignName ? (
                      <p className="truncate text-xs text-muted">{item.heading}</p>
                    ) : null}
                    <div className="mt-1 flex items-center gap-2 text-[0.65rem] text-muted">
                      {item.showDesktop ? (
                        <span className="inline-flex items-center gap-0.5" title="Shown on desktop">
                          <Monitor className="h-3 w-3" /> D
                        </span>
                      ) : null}
                      {item.showMobile ? (
                        <span className="inline-flex items-center gap-0.5" title="Shown on mobile">
                          <Smartphone className="h-3 w-3" /> M
                        </span>
                      ) : null}
                      {item.priority > 0 ? <span>· P{item.priority}</span> : null}
                    </div>
                  </td>

                  <td>
                    <span className="rounded border border-line bg-[#fafafa] px-1.5 py-0.5 font-mono text-xs font-medium text-ink">
                      {item.couponCode}
                    </span>
                    <p className="mt-0.5 text-[0.68rem] text-muted">{item.couponHeadline}</p>
                  </td>

                  <td className="whitespace-nowrap text-xs">
                    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-[0.68rem] font-medium">
                      {item.mediaType === "video" ? (
                        <Film className="h-3 w-3 text-accent" />
                      ) : (
                        <ImageIcon className="h-3 w-3 text-accent" />
                      )}
                      {item.mediaType === "video" ? "Video" : "Image"}
                    </span>
                    {item.fileSize > 0 ? (
                      <p className="mt-0.5 text-[0.64rem] text-muted">
                        {formatBytes(item.fileSize)}
                      </p>
                    ) : null}
                  </td>

                  <td className="max-w-[210px]">
                    <div className="flex flex-wrap gap-1">
                      {item.displayLocations.map((loc) => (
                        <span
                          key={loc}
                          className={`rounded border px-1.5 py-0.5 text-[0.62rem] ${
                            loc === "do_not_display"
                              ? "border-line bg-accent-soft text-muted"
                              : "border-accent/25 bg-[#fbf7f3] text-ink"
                          }`}
                        >
                          {PROMO_LOCATION_SHORT_MAP[loc] ?? loc}
                        </span>
                      ))}
                    </div>
                  </td>

                  <td className="whitespace-nowrap text-xs text-ink-soft">
                    <div>
                      <span className="text-muted">Start: </span>
                      {item.startsAt ? formatDate(item.startsAt) : "Immediate"}
                    </div>
                    <div className="mt-0.5">
                      <span className="text-muted">End: </span>
                      {item.expiresAt ? formatDate(item.expiresAt) : "Coupon end"}
                    </div>
                  </td>

                  <td>
                    <div className="flex flex-col items-start gap-1.5">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[0.65rem] font-medium ${mediaStatusTone(
                          item.effectiveStatus,
                        )}`}
                      >
                        {PROMO_MEDIA_STATUS_LABELS[item.effectiveStatus]}
                      </span>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => handleToggle(item.id)}
                        className="cursor-pointer text-[0.65rem] text-muted underline underline-offset-2 hover:text-ink"
                      >
                        {item.isActive ? "Hide" : "Activate"}
                      </button>
                    </div>
                  </td>

                  <td>
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        title="Edit or replace media"
                        aria-label={`Edit promotional media ${item.id}`}
                        className="rounded-lg p-2 text-ink-soft hover:bg-accent-soft hover:text-ink"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setDeleteId(item.id)}
                        title="Delete promotional media"
                        aria-label={`Delete promotional media ${item.id}`}
                        className="rounded-lg p-2 text-muted hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Standalone Edit / Add Media Slide-Over Drawer */}
      {drawerOpen ? (
        <div
          className="fixed inset-0 z-[92] flex justify-end bg-ink/45 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={draft.id ? "Edit promotional media" : "Upload promotional media"}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="flex h-full w-full max-w-2xl flex-col bg-canvas shadow-2xl">
            <div className="flex items-center justify-between border-b border-line bg-paper px-5 py-4 sm:px-6">
              <div>
                <p className="eyebrow">Promotional Media</p>
                <h3 className="display text-2xl text-ink">
                  {draft.id ? "Edit / replace media" : "Upload promotional media"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close media drawer"
                className="rounded-lg p-2 text-muted hover:bg-accent-soft hover:text-ink"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-6 sm:px-6">
              {errorMsg ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
                >
                  {errorMsg}
                </div>
              ) : null}
              <PromoMediaFormCard
                value={draft}
                onChange={setDraft}
                couponOptions={couponOptions}
              />
            </div>

            <div className="flex items-center justify-between border-t border-line bg-paper px-5 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={handleSave}
                className="btn btn-primary btn-sm"
              >
                {pending ? "Saving…" : draft.id ? "Save media changes" : "Save promotional media"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Delete confirmation */}
      {deleteId !== null ? (
        <div
          className="fixed inset-0 z-[96] flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete promotional media"
        >
          <div className="card w-full max-w-md p-6">
            <h3 className="display text-2xl">Delete promotional media?</h3>
            <p className="mt-2 text-sm text-ink-soft">
              Removes this banner or video from the associated coupon. The underlying ImageKit
              asset is deleted only if zero other campaigns or website components still use it.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteId(null)}
                className="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => handleDelete(deleteId)}
                className="btn btn-sm !bg-red-700 !text-white hover:!bg-red-800"
              >
                {pending ? "Deleting…" : "Delete media"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
