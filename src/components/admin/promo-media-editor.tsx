"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Film,
  Image as ImageIcon,
  Monitor,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  CTA_LABEL_PRESETS,
  PROMO_DISPLAY_LOCATIONS,
  PROMO_LOCATION_SHORT_MAP,
  type PromoDisplayLocation,
  type SerializedPromoMedia,
} from "@/lib/promo-media-types";
import {
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  PROMO_IMAGE_ACCEPT,
  PROMO_VIDEO_ACCEPT,
  discardDraftImageKitUrl,
  formatBytes,
  retryPromoMediaUpload,
  uploadMediaToImageKit,
  type UploadMediaError,
} from "@/lib/upload-client";

export type PromoMediaDraft = {
  clientKey: string;
  id: number | null;
  couponId?: number;
  campaignName: string;
  mediaType: "image" | "video";
  mediaUrl: string;
  posterUrl: string;
  imagekitFileId: string;
  contentHash: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  altText: string;
  heading: string;
  description: string;
  displayLocations: PromoDisplayLocation[];
  showDesktop: boolean;
  showMobile: boolean;
  sortOrder: number;
  priority: number;
  startsAt: string;
  expiresAt: string;
  isActive: boolean;
  destinationUrl: string;
  ctaLabel: string;
  ctaAction: "link" | "apply_coupon";
  mutedAutoplay: boolean;
  showControls: boolean;
};

function toLocalDT(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function createEmptyPromoMediaDraft(
  campaignName = "",
  couponId?: number,
): PromoMediaDraft {
  return {
    clientKey: `pm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    id: null,
    couponId,
    campaignName,
    mediaType: "image",
    mediaUrl: "",
    posterUrl: "",
    imagekitFileId: "",
    contentHash: "",
    mimeType: "",
    fileSize: 0,
    width: null,
    height: null,
    altText: "",
    heading: "",
    description: "",
    displayLocations: ["do_not_display"],
    showDesktop: true,
    showMobile: true,
    sortOrder: 0,
    priority: 0,
    startsAt: "",
    expiresAt: "",
    isActive: true,
    destinationUrl: "",
    ctaLabel: "Shop Now",
    ctaAction: "link",
    mutedAutoplay: false,
    showControls: true,
  };
}

export function serializedToPromoMediaDraft(m: SerializedPromoMedia): PromoMediaDraft {
  return {
    clientKey: `pm-db-${m.id}`,
    id: m.id,
    couponId: m.couponId,
    campaignName: m.campaignName || "",
    mediaType: m.mediaType,
    mediaUrl: m.mediaUrl,
    posterUrl: m.posterUrl || "",
    imagekitFileId: m.imagekitFileId || "",
    contentHash: m.contentHash || "",
    mimeType: m.mimeType || "",
    fileSize: m.fileSize || 0,
    width: m.width ?? null,
    height: m.height ?? null,
    altText: m.altText || "",
    heading: m.heading || "",
    description: m.description || "",
    displayLocations:
      m.displayLocations.length > 0 ? [...m.displayLocations] : ["do_not_display"],
    showDesktop: Boolean(m.showDesktop),
    showMobile: Boolean(m.showMobile),
    sortOrder: m.sortOrder ?? 0,
    priority: m.priority ?? 0,
    startsAt: toLocalDT(m.startsAt),
    expiresAt: toLocalDT(m.expiresAt),
    isActive: Boolean(m.isActive),
    destinationUrl: m.destinationUrl || "",
    ctaLabel: m.ctaLabel || "",
    ctaAction: m.ctaAction,
    mutedAutoplay: Boolean(m.mutedAutoplay),
    showControls: m.showControls !== false,
  };
}

/**
 * Searchable multi-select dropdown titled "PROMOTIONAL DISPLAY LOCATION"
 * containing all 13 required placement options with exclusive "Do Not Display Automatically".
 */
export function PromoLocationDropdown({
  id,
  selected,
  onChange,
}: {
  id: string;
  selected: PromoDisplayLocation[];
  onChange: (next: PromoDisplayLocation[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return PROMO_DISPLAY_LOCATIONS;
    return PROMO_DISPLAY_LOCATIONS.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.group.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q),
    );
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggleLocation(loc: PromoDisplayLocation) {
    if (loc === "do_not_display") {
      onChange(["do_not_display"]);
      return;
    }
    const withoutManual = selected.filter((x) => x !== "do_not_display");
    if (withoutManual.includes(loc)) {
      const next = withoutManual.filter((x) => x !== loc);
      onChange(next.length === 0 ? ["do_not_display"] : next);
    } else {
      onChange([...withoutManual, loc]);
    }
  }

  const isManualOnly =
    selected.length === 0 || (selected.length === 1 && selected[0] === "do_not_display");

  return (
    <div ref={rootRef} className="relative">
      <label htmlFor={id} className="label">
        PROMOTIONAL DISPLAY LOCATION
      </label>
      <button
        id={id}
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
        className="field flex min-h-[42px] w-full items-center justify-between gap-2 text-left text-xs sm:text-sm"
      >
        <span className={isManualOnly ? "text-muted" : "text-ink"}>
          {isManualOnly
            ? "Do Not Display Automatically"
            : `${selected.length} display location${selected.length === 1 ? "" : "s"} selected`}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {/* Selected chips */}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {(selected.length > 0 ? selected : (["do_not_display"] as PromoDisplayLocation[])).map(
          (loc) => (
            <span
              key={loc}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[0.68rem] ${
                loc === "do_not_display"
                  ? "border-line bg-accent-soft text-muted"
                  : "border-accent/35 bg-[#fbf7f3] text-ink"
              }`}
            >
              <span>{PROMO_LOCATION_SHORT_MAP[loc] ?? loc}</span>
              {loc !== "do_not_display" ? (
                <button
                  type="button"
                  onClick={() => toggleLocation(loc)}
                  aria-label={`Remove location ${PROMO_LOCATION_SHORT_MAP[loc] ?? loc}`}
                  className="rounded-full p-0.5 hover:bg-black/10"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </span>
          ),
        )}
      </div>

      {open ? (
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label="PROMOTIONAL DISPLAY LOCATION"
          className="absolute left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-line bg-paper shadow-[0_18px_40px_-14px_rgba(27,25,23,0.22)]"
        >
          <div className="flex items-center gap-2 border-b border-line bg-[#fafafa] px-3 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search display locations…"
              className="w-full bg-transparent text-xs text-ink outline-none placeholder:text-muted"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} className="text-muted hover:text-ink">
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <div className="max-h-64 overflow-y-auto py-1">
            {filtered.map((opt, idx) => {
              const checked = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => toggleLocation(opt.value)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                    opt.value === "do_not_display" ? "border-t border-line/70 mt-1 pt-2.5" : ""
                  } ${checked ? "bg-[#fbf7f3] text-ink" : "text-ink hover:bg-accent-soft/60"}`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        checked ? "border-ink bg-ink text-white" : "border-line bg-paper"
                      }`}
                    >
                      {checked ? <Check className="h-3 w-3" /> : null}
                    </span>
                    <span className="truncate font-medium">
                      {idx + 1}. {opt.label}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[0.6rem] text-muted">
                    {opt.group}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Complete promotional media card editor supporting ImageKit image upload
 * (JPG/JPEG/PNG/WebP/GIF with temp-staging retry on failure), video upload
 * (MP4/WebM + optional poster), preview before saving, replacement, removal,
 * all 13 display locations, device visibility, schedule, and CTA configuration.
 */
export function PromoMediaFormCard({
  value,
  onChange,
  onRemove,
  indexLabel,
  isCouponAutomatic = false,
  couponOptions,
}: {
  value: PromoMediaDraft;
  onChange: (next: PromoMediaDraft) => void;
  onRemove?: () => void;
  indexLabel?: string;
  isCouponAutomatic?: boolean;
  /** Shown when editing standalone in the Media Overview drawer to pick associated coupon. */
  couponOptions?: Array<{ id: number; code: string; name: string; isAutomatic: boolean }>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const posterInputRef = useRef<HTMLInputElement | null>(null);
  const unsavedDraftUrlRef = useRef<string | null>(null);

  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadingPoster, setUploadingPoster] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadStatus, setUploadStatus] = useState<{
    ok: boolean;
    text: string;
    retryId?: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    };
  }, [localPreview]);

  function patch(partial: Partial<PromoMediaDraft>) {
    onChange({ ...value, ...partial });
  }

  async function handleSelectFile(file: File | undefined) {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (/\.(exe|sh|bat|cmd|php|js|mjs|cjs|html|htm|svg|py|rb|pl|dll|msi)$/i.test(lower)) {
      setUploadStatus({
        ok: false,
        text: "Executable and script files are rejected for security.",
      });
      return;
    }

    const expectVideo = value.mediaType === "video";
    const maxBytes = expectVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (file.size > maxBytes) {
      setUploadStatus({
        ok: false,
        text: `File exceeds ${expectVideo ? "50 MB" : "15 MB"} limit (${formatBytes(file.size)}).`,
      });
      return;
    }

    if (localPreview) URL.revokeObjectURL(localPreview);
    const previewUrl = URL.createObjectURL(file);
    setLocalPreview(previewUrl);
    setUploading(true);
    setProgress(5);
    setUploadStatus(null);

    try {
      const payload = await uploadMediaToImageKit({
        file,
        folder: "promotions",
        kind: expectVideo ? "video" : "image",
        onProgress: (pct) => setProgress(pct),
      });

      // Discard previous unsaved draft upload (never touches already-saved DB assets)
      if (
        unsavedDraftUrlRef.current &&
        unsavedDraftUrlRef.current !== payload.url &&
        unsavedDraftUrlRef.current !== value.mediaUrl
      ) {
        discardDraftImageKitUrl(unsavedDraftUrlRef.current);
      }
      if (!payload.deduplicated && payload.storage === "imagekit") {
        unsavedDraftUrlRef.current = payload.url;
      }

      patch({
        mediaType: payload.mediaType,
        mediaUrl: payload.url,
        posterUrl: payload.posterUrl || (payload.mediaType === "video" ? value.posterUrl : ""),
        imagekitFileId: payload.fileId || "",
        contentHash: payload.contentHash || "",
        mimeType: payload.mimeType || file.type || "",
        fileSize: payload.size || file.size,
        width: payload.width ?? null,
        height: payload.height ?? null,
      });

      setUploadStatus({
        ok: true,
        text: payload.deduplicated
          ? "Reused matching verified asset (avoided duplicate upload). Click Save to persist."
          : payload.storage === "imagekit"
            ? `Uploaded to ImageKit, verified accessible, and cleared temporary file (${formatBytes(payload.size)}).`
            : `Video stored in media storage (${formatBytes(payload.size)}).`,
      });
      URL.revokeObjectURL(previewUrl);
      setLocalPreview(null);
    } catch (err) {
      const uErr = err as UploadMediaError;
      setUploadStatus({
        ok: false,
        text: uErr.message || "Upload failed. Temporary file kept — please retry.",
        retryId: uErr.retryId,
      });
    } finally {
      setUploading(false);
      setProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleRetryUpload() {
    const retryId = uploadStatus?.retryId;
    if (!retryId || uploading) return;
    setUploading(true);
    setProgress(25);
    try {
      const payload = await retryPromoMediaUpload(retryId);
      setProgress(100);
      if (payload.storage === "imagekit") {
        unsavedDraftUrlRef.current = payload.url;
      }
      patch({
        mediaType: payload.mediaType,
        mediaUrl: payload.url,
        posterUrl: payload.posterUrl || value.posterUrl,
        imagekitFileId: payload.fileId || "",
        contentHash: payload.contentHash || "",
        mimeType: payload.mimeType || "",
        fileSize: payload.size || 0,
        width: payload.width ?? null,
        height: payload.height ?? null,
      });
      setUploadStatus({
        ok: true,
        text: "Retry succeeded — uploaded to ImageKit, verified accessible, and removed local temp copy.",
      });
      if (localPreview) {
        URL.revokeObjectURL(localPreview);
        setLocalPreview(null);
      }
    } catch (err) {
      const uErr = err as UploadMediaError;
      setUploadStatus({
        ok: false,
        text: uErr.message || "Retry failed. Temporary file kept intact.",
        retryId: uErr.retryId ?? retryId,
      });
    } finally {
      setUploading(false);
      setProgress(0);
    }
  }

  async function handlePosterFile(file: File | undefined) {
    if (!file) return;
    setUploadingPoster(true);
    try {
      const payload = await uploadMediaToImageKit({
        file,
        folder: "promotions",
        kind: "image",
      });
      patch({ posterUrl: payload.url });
      setUploadStatus({ ok: true, text: "Video poster image uploaded to ImageKit." });
    } catch (err) {
      setUploadStatus({
        ok: false,
        text: err instanceof Error ? err.message : "Could not upload poster image.",
      });
    } finally {
      setUploadingPoster(false);
      if (posterInputRef.current) posterInputRef.current.value = "";
    }
  }

  function clearMediaFile() {
    if (unsavedDraftUrlRef.current && unsavedDraftUrlRef.current === value.mediaUrl) {
      discardDraftImageKitUrl(unsavedDraftUrlRef.current);
      unsavedDraftUrlRef.current = null;
    }
    if (localPreview) {
      URL.revokeObjectURL(localPreview);
      setLocalPreview(null);
    }
    setUploadStatus(null);
    patch({
      mediaUrl: "",
      posterUrl: "",
      imagekitFileId: "",
      contentHash: "",
      mimeType: "",
      fileSize: 0,
      width: null,
      height: null,
    });
  }

  const previewSrc = localPreview || value.mediaUrl;
  const selectedCouponObj = couponOptions?.find((c) => c.id === value.couponId);
  const autoCoupon = selectedCouponObj ? selectedCouponObj.isAutomatic : isCouponAutomatic;

  return (
    <div className="space-y-4 rounded-xl border border-line bg-[#fafafa] p-4">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-3">
        <div className="flex items-center gap-2">
          {value.mediaType === "video" ? (
            <Film className="h-4 w-4 text-accent" />
          ) : (
            <ImageIcon className="h-4 w-4 text-accent" />
          )}
          <span className="text-xs font-semibold uppercase tracking-[0.12em] text-ink">
            {indexLabel || "Promotional media asset"}
          </span>
          {value.imagekitFileId ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[0.6rem] font-medium text-emerald-800">
              ImageKit
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
            <span>{value.isActive ? "Active" : "Inactive"}</span>
            <button
              type="button"
              role="switch"
              aria-checked={value.isActive}
              onClick={() => patch({ isActive: !value.isActive })}
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                value.isActive ? "bg-ink" : "bg-line"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  value.isActive ? "translate-x-4.5" : "translate-x-1"
                }`}
              />
            </button>
          </label>
          {onRemove ? (
            <button
              type="button"
              onClick={() => {
                if (unsavedDraftUrlRef.current) {
                  discardDraftImageKitUrl(unsavedDraftUrlRef.current);
                  unsavedDraftUrlRef.current = null;
                }
                onRemove();
              }}
              aria-label="Remove promotional media item"
              className="rounded-lg p-1.5 text-muted hover:bg-red-50 hover:text-red-700"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Associated coupon selector (standalone overview edit mode) */}
      {couponOptions ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor={`${value.clientKey}-coupon`}>
              Associated coupon
            </label>
            <select
              id={`${value.clientKey}-coupon`}
              value={value.couponId ?? ""}
              onChange={(e) => patch({ couponId: Number(e.target.value) || undefined })}
              className="field"
              required
            >
              <option value="">Select coupon…</option>
              {couponOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${value.clientKey}-camp`}>
              Campaign name (optional)
            </label>
            <input
              id={`${value.clientKey}-camp`}
              value={value.campaignName}
              onChange={(e) => patch({ campaignName: e.target.value })}
              placeholder="e.g. Season 04 Private Sale"
              className="field"
            />
          </div>
        </div>
      ) : null}

      {/* Media type switch */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["image", "Image / Infographic (JPG, PNG, WebP, GIF)"],
            ["video", "Video (MP4, WebM)"],
          ] as const
        ).map(([mt, label]) => (
          <button
            key={mt}
            type="button"
            onClick={() => {
              if (mt !== value.mediaType) {
                patch({ mediaType: mt });
                setUploadStatus(null);
              }
            }}
            className={`chip cursor-pointer !text-[0.7rem] ${
              value.mediaType === mt ? "!border-ink !bg-ink !text-white" : ""
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Live Preview + Upload / Replace / Remove */}
      <div className="rounded-xl border border-dashed border-line bg-paper p-3.5">
        {previewSrc ? (
          <div className="space-y-3">
            <div className="relative overflow-hidden rounded-lg border border-line bg-[#11100f]">
              {value.mediaType === "video" ? (
                <video
                  src={previewSrc}
                  poster={value.posterUrl || undefined}
                  controls
                  muted
                  playsInline
                  preload="metadata"
                  className="mx-auto max-h-56 w-full object-contain"
                />
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={previewSrc}
                  alt={value.altText || "Promotional media preview"}
                  className="mx-auto max-h-56 w-full object-contain"
                />
              )}
              {localPreview && !value.mediaUrl ? (
                <span className="absolute left-2 top-2 rounded bg-amber-600 px-2 py-0.5 text-[0.62rem] font-medium text-white">
                  Pending ImageKit confirmation
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.68rem] text-muted">
              <span className="truncate">
                {[
                  value.mimeType || value.mediaType.toUpperCase(),
                  value.width && value.height ? `${value.width}×${value.height}px` : null,
                  value.fileSize > 0 ? formatBytes(value.fileSize) : null,
                  value.imagekitFileId ? `ID: ${value.imagekitFileId.slice(0, 12)}…` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || value.mediaUrl}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="btn btn-secondary btn-sm !py-1.5 !text-[0.65rem]"
                >
                  Replace {value.mediaType}
                </button>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={clearMediaFile}
                  className="btn btn-ghost btn-sm !py-1.5 !text-[0.65rem] !text-red-700"
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 py-6 text-center transition-colors hover:bg-accent-soft/40"
          >
            <Upload className="h-5 w-5 text-accent" />
            <span className="text-xs font-medium text-ink">
              Click to upload promotional {value.mediaType === "video" ? "video" : "image or infographic"}
            </span>
            <span className="text-[0.68rem] text-muted">
              {value.mediaType === "video"
                ? "MP4 or WebM · up to 50 MB · existing media storage"
                : "JPG, JPEG, PNG, WebP or GIF · up to 15 MB · uploaded directly to ImageKit (/ossz/promotions/)"}
            </span>
          </button>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept={value.mediaType === "video" ? PROMO_VIDEO_ACCEPT : PROMO_IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => void handleSelectFile(e.target.files?.[0])}
        />

        {uploading ? (
          <div className="mt-3 space-y-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-accent-soft">
              <div
                className="h-full rounded-full bg-accent transition-all duration-200"
                style={{ width: `${Math.max(10, progress)}%` }}
              />
            </div>
            <p className="text-[0.68rem] text-muted">
              Uploading &amp; verifying accessibility… {progress}%
            </p>
          </div>
        ) : null}

        {uploadStatus ? (
          <div
            role={uploadStatus.ok ? "status" : "alert"}
            className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              uploadStatus.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-red-200 bg-red-50 text-red-800"
            }`}
          >
            <span className="flex items-start gap-1.5">
              {!uploadStatus.ok ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
              <span>{uploadStatus.text}</span>
            </span>
            {!uploadStatus.ok && uploadStatus.retryId ? (
              <button
                type="button"
                disabled={uploading}
                onClick={() => void handleRetryUpload()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 text-[0.68rem] font-medium text-red-800 hover:bg-red-100"
              >
                <RefreshCw className="h-3 w-3" />
                Retry ImageKit upload
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Optional video poster upload */}
        {value.mediaType === "video" ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2.5 text-xs">
            <span className="text-muted">
              Poster thumbnail: {value.posterUrl ? "Configured" : "Optional"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={uploadingPoster}
                onClick={() => posterInputRef.current?.click()}
                className="text-xs font-medium text-accent hover:underline"
              >
                {uploadingPoster
                  ? "Uploading poster…"
                  : value.posterUrl
                    ? "Replace poster"
                    : "Upload poster image"}
              </button>
              {value.posterUrl ? (
                <button
                  type="button"
                  onClick={() => patch({ posterUrl: "" })}
                  className="text-xs text-muted hover:text-red-700"
                >
                  Clear
                </button>
              ) : null}
            </div>
            <input
              ref={posterInputRef}
              type="file"
              accept={PROMO_IMAGE_ACCEPT}
              className="hidden"
              onChange={(e) => void handlePosterFile(e.target.files?.[0])}
            />
          </div>
        ) : null}
      </div>

      {/* Alt text, heading & description */}
      <div className="grid gap-3 sm:grid-cols-2">
        {value.mediaType === "image" ? (
          <div className="sm:col-span-2">
            <label className="label" htmlFor={`${value.clientKey}-alt`}>
              Alternative text (accessibility &amp; SEO)
            </label>
            <input
              id={`${value.clientKey}-alt`}
              value={value.altText}
              onChange={(e) => patch({ altText: e.target.value })}
              placeholder="Describe the promotional graphic and key offer text…"
              className="field !text-xs"
            />
          </div>
        ) : null}
        <div>
          <label className="label" htmlFor={`${value.clientKey}-heading`}>
            Promotional heading (optional)
          </label>
          <input
            id={`${value.clientKey}-heading`}
            value={value.heading}
            onChange={(e) => patch({ heading: e.target.value })}
            placeholder="e.g. Private Season 04 Savings"
            className="field !text-xs"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${value.clientKey}-dest`}>
            Clickable destination URL (optional)
          </label>
          <input
            id={`${value.clientKey}-dest`}
            value={value.destinationUrl}
            onChange={(e) => patch({ destinationUrl: e.target.value })}
            placeholder="/shop or /collections/wouri-nights"
            className="field !text-xs"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor={`${value.clientKey}-desc`}>
            Promotional description (optional)
          </label>
          <textarea
            id={`${value.clientKey}-desc`}
            rows={2}
            value={value.description}
            onChange={(e) => patch({ description: e.target.value })}
            placeholder="Short editorial line shown alongside the banner…"
            className="field !text-xs"
          />
        </div>
      </div>

      {/* PROMOTIONAL DISPLAY LOCATION (all 13 options) */}
      <PromoLocationDropdown
        id={`${value.clientKey}-loc`}
        selected={value.displayLocations}
        onChange={(locs) => patch({ displayLocations: locs })}
      />

      {/* CTA Button & Action */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${value.clientKey}-cta`}>
            Call-to-action button text (optional)
          </label>
          <input
            id={`${value.clientKey}-cta`}
            value={value.ctaLabel}
            onChange={(e) => patch({ ctaLabel: e.target.value })}
            placeholder="Shop Now"
            className="field !text-xs"
          />
          <div className="mt-1.5 flex flex-wrap gap-1">
            {CTA_LABEL_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() =>
                  patch({
                    ctaLabel: preset,
                    ctaAction:
                      preset === "Apply Coupon" && !autoCoupon ? "apply_coupon" : value.ctaAction,
                  })
                }
                className="cursor-pointer rounded border border-line bg-paper px-1.5 py-0.5 text-[0.6rem] text-ink-soft hover:border-ink"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="label" htmlFor={`${value.clientKey}-cta-action`}>
            CTA button behavior
          </label>
          <select
            id={`${value.clientKey}-cta-action`}
            value={autoCoupon ? "link" : value.ctaAction}
            disabled={autoCoupon}
            onChange={(e) =>
              patch({
                ctaAction: e.target.value === "apply_coupon" ? "apply_coupon" : "link",
              })
            }
            className="field !text-xs disabled:bg-accent-soft"
          >
            <option value="link">Go to shopping destination URL</option>
            <option value="apply_coupon">Apply associated coupon automatically</option>
          </select>
          <p className="mt-1 text-[0.64rem] text-muted">
            {autoCoupon
              ? "Automatic coupons apply without clicking."
              : "Apply Coupon validates eligibility and adds the code to the customer's cart."}
          </p>
        </div>
      </div>

      {/* Visibility, Ordering & Video Controls */}
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-paper px-3 py-2 text-xs">
          <input
            type="checkbox"
            checked={value.showDesktop}
            onChange={(e) => patch({ showDesktop: e.target.checked })}
          />
          <Monitor className="h-3.5 w-3.5 text-muted" />
          <span>Desktop</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-paper px-3 py-2 text-xs">
          <input
            type="checkbox"
            checked={value.showMobile}
            onChange={(e) => patch({ showMobile: e.target.checked })}
          />
          <Smartphone className="h-3.5 w-3.5 text-muted" />
          <span>Mobile</span>
        </label>
        <div>
          <label className="block text-[0.62rem] uppercase tracking-wider text-muted">
            Display order
          </label>
          <input
            type="number"
            min={0}
            value={value.sortOrder}
            onChange={(e) =>
              patch({ sortOrder: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })
            }
            className="field mt-0.5 !py-1.5 !text-xs"
          />
        </div>
        <div>
          <label className="block text-[0.62rem] uppercase tracking-wider text-muted">
            Priority
          </label>
          <input
            type="number"
            min={0}
            value={value.priority}
            onChange={(e) =>
              patch({ priority: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })
            }
            className="field mt-0.5 !py-1.5 !text-xs"
          />
        </div>
      </div>

      {value.mediaType === "video" ? (
        <div className="flex flex-wrap gap-4 text-xs text-ink-soft">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.showControls}
              onChange={(e) => patch({ showControls: e.target.checked })}
            />
            <span>Show playback controls</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.mutedAutoplay}
              onChange={(e) => patch({ mutedAutoplay: e.target.checked })}
            />
            <span>Muted autoplay when visible (one video at a time)</span>
          </label>
        </div>
      ) : null}

      {/* Independent Start / Expiry Schedule */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${value.clientKey}-start`}>
            Media start date &amp; time (optional)
          </label>
          <input
            id={`${value.clientKey}-start`}
            type="datetime-local"
            value={value.startsAt}
            onChange={(e) => patch({ startsAt: e.target.value })}
            className="field !text-xs"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${value.clientKey}-end`}>
            Media expiry date &amp; time (optional)
          </label>
          <input
            id={`${value.clientKey}-end`}
            type="datetime-local"
            value={value.expiresAt}
            onChange={(e) => patch({ expiresAt: e.target.value })}
            className="field !text-xs"
          />
        </div>
      </div>
    </div>
  );
}
