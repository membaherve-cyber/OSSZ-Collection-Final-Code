"use client";

import { useEffect, useRef, useState } from "react";
import { MediaUploadField } from "@/components/admin/media-upload-field";
import {
  IMAGE_ACCEPT,
  discardDraftImageKitUrl,
  uploadMediaToImageKit,
} from "@/lib/upload-client";

export interface ProductMediaManagerProps {
  /** Existing ordered product image URLs (index 0 is the primary photo). */
  initialImages?: string[];
  /** Existing optional product video URL (ImageKit MP4/WebM/MOV or social video link). */
  initialVideoUrl?: string | null;
}

/**
 * Complete Products media uploader for /admin/products and /admin/products/[id]:
 * - Primary product image upload, live preview, replace, and remove via ImageKit (/ossz/products/)
 * - Additional gallery images (multi-select upload), reorder, make-primary, replace, and remove
 * - Optional product video upload (ImageKit) or social video link (YouTube/Facebook/Instagram/TikTok)
 * - Outputs ordered hidden inputs `photos` + `photosManaged=1` + `videoUrl` directly into parent ActionForm.
 */
export function ProductMediaManager({
  initialImages = [],
  initialVideoUrl = "",
}: ProductMediaManagerProps) {
  const initialSetRef = useRef<Set<string>>(new Set(initialImages));
  const [images, setImages] = useState<string[]>(initialImages);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [tempPreview, setTempPreview] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const primaryInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceIndexRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    return () => {
      if (tempPreview) URL.revokeObjectURL(tempPreview);
    };
  }, [tempPreview]);

  function clearTempPreview() {
    setTempPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  async function uploadSingleFile(file: File, targetIndex: number | "primary") {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyLabel(targetIndex === "primary" ? "Uploading primary image…" : "Replacing gallery image…");
    setProgress(5);
    setFeedback(null);

    const previewUrl = URL.createObjectURL(file);
    setTempPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return previewUrl;
    });

    try {
      const uploaded = await uploadMediaToImageKit({
        file,
        folder: "products",
        kind: "image",
        onProgress: setProgress,
      });

      setImages((prev) => {
        const next = [...prev];
        if (targetIndex === "primary") {
          const old = next[0];
          if (old && !initialSetRef.current.has(old)) discardDraftImageKitUrl(old);
          if (next.length === 0) next.push(uploaded.url);
          else next[0] = uploaded.url;
        } else if (targetIndex >= 0 && targetIndex < next.length) {
          const old = next[targetIndex];
          if (old && !initialSetRef.current.has(old)) discardDraftImageKitUrl(old);
          next[targetIndex] = uploaded.url;
        }
        return next;
      });

      setFeedback({
        ok: true,
        text:
          targetIndex === "primary"
            ? "Primary image uploaded to ImageKit. Press Save to update this product."
            : "Gallery image replaced via ImageKit. Press Save to keep changes.",
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Image upload failed.",
      });
    } finally {
      clearTempPreview();
      inFlightRef.current = false;
      setBusyLabel(null);
      setProgress(0);
      if (primaryInputRef.current) primaryInputRef.current.value = "";
      if (replaceInputRef.current) replaceInputRef.current.value = "";
      replaceIndexRef.current = null;
    }
  }

  async function uploadGalleryFiles(fileList: FileList) {
    if (inFlightRef.current || fileList.length === 0) return;
    const files = Array.from(fileList);
    inFlightRef.current = true;
    setFeedback(null);

    const added: string[] = [];
    const errors: string[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setBusyLabel(`Uploading gallery image ${i + 1} of ${files.length}…`);
        setProgress(5);
        const objUrl = URL.createObjectURL(file);
        setTempPreview((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return objUrl;
        });

        try {
          const uploaded = await uploadMediaToImageKit({
            file,
            folder: "products",
            kind: "image",
            onProgress: setProgress,
          });
          added.push(uploaded.url);
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : "upload failed"}`);
        }
      }

      if (added.length > 0) {
        setImages((prev) => [...prev, ...added]);
      }

      if (errors.length > 0 && added.length > 0) {
        setFeedback({
          ok: false,
          text: `Uploaded ${added.length} image(s), ${errors.length} failed: ${errors[0]}`,
        });
      } else if (errors.length > 0) {
        setFeedback({ ok: false, text: errors[0] });
      } else {
        setFeedback({
          ok: true,
          text: `${added.length} image${added.length === 1 ? "" : "s"} uploaded to ImageKit. Click Save to publish.`,
        });
      }
    } finally {
      clearTempPreview();
      inFlightRef.current = false;
      setBusyLabel(null);
      setProgress(0);
      if (galleryInputRef.current) galleryInputRef.current.value = "";
    }
  }

  function moveImage(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= images.length) return;
    setImages((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  function makePrimary(index: number) {
    if (index <= 0 || index >= images.length) return;
    setImages((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.unshift(item);
      return next;
    });
    setFeedback({ ok: true, text: "Primary image updated. Click Save to publish." });
  }

  function removeImage(index: number) {
    const removed = images[index];
    if (removed && !initialSetRef.current.has(removed)) {
      discardDraftImageKitUrl(removed);
    }
    setImages((prev) => prev.filter((_, i) => i !== index));
    setFeedback({ ok: true, text: "Image removed from draft. Click Save to apply." });
  }

  const primaryUrl = images[0] ?? "";
  const galleryUrls = images.slice(1);
  const isBusy = busyLabel !== null;

  return (
    <div className="space-y-5 sm:col-span-2">
      <input type="hidden" name="photosManaged" value="1" />
      <input type="hidden" name="photos" value={images.join("\n")} />

      {/* Hidden file inputs */}
      <input
        ref={primaryInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void uploadSingleFile(f, "primary");
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void uploadGalleryFiles(e.target.files);
          }
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          const idx = replaceIndexRef.current;
          if (f && idx !== null) void uploadSingleFile(f, idx);
        }}
      />

      {/* Primary Product Image */}
      <div className="space-y-3 rounded-sm border border-line bg-canvas/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="label mb-0">Primary product image</p>
            <p className="mt-0.5 text-xs text-muted">
              Shown first in the shop grid and product gallery. JPEG, PNG, or WebP (max 15 MB).
            </p>
          </div>
          {primaryUrl ? (
            <span className="chip text-[0.65rem]">
              {primaryUrl.startsWith("https://ik.imagekit.io/") ? "ImageKit CDN" : "Saved photo"}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-start gap-4">
          <div className="relative flex h-36 w-28 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-line bg-paper">
            {primaryUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={primaryUrl} alt="Primary product preview" className="h-full w-full object-cover object-top" />
            ) : tempPreview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={tempPreview} alt="Uploading preview" className="h-full w-full object-cover opacity-70" />
            ) : (
              <span className="px-2 text-center text-[0.68rem] text-muted">No primary photo</span>
            )}
          </div>

          <div className="flex flex-1 flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => primaryInputRef.current?.click()}
                className="btn btn-secondary btn-sm"
              >
                {primaryUrl ? "Replace Primary Image" : "Upload Image"}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => galleryInputRef.current?.click()}
                className="btn btn-ghost btn-sm border border-line"
              >
                + Upload Gallery Images
              </button>
              {primaryUrl ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => removeImage(0)}
                  className="btn btn-ghost btn-sm text-red-600 hover:text-red-700"
                >
                  Remove Primary
                </button>
              ) : null}
            </div>
            <p className="text-xs text-muted">
              Images upload directly to ImageKit (<code className="text-[0.7rem]">/ossz/products/</code>) with zero manual URL copying.
            </p>
          </div>
        </div>

        {/* Upload Progress Bar */}
        {isBusy ? (
          <div className="space-y-1.5 pt-1" role="status" aria-live="polite">
            <div className="flex items-center justify-between text-xs text-ink-soft">
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                {busyLabel}
              </span>
              <span className="font-mono text-[0.7rem]">{progress}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
              <div className="h-full bg-accent transition-all duration-200" style={{ width: `${progress}%` }} />
            </div>
          </div>
        ) : null}

        {/* Additional Gallery Images */}
        {galleryUrls.length > 0 ? (
          <div className="border-t border-line pt-4">
            <p className="label">Additional gallery images ({galleryUrls.length})</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {galleryUrls.map((imgUrl, offset) => {
                const realIdx = offset + 1;
                return (
                  <div key={`${imgUrl}-${realIdx}`} className="card overflow-hidden p-2">
                    <div className="relative aspect-[3/4] overflow-hidden bg-accent-soft">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={imgUrl} alt={`Gallery ${realIdx + 1}`} className="h-full w-full object-cover object-top" />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[0.68rem]">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => moveImage(realIdx, -1)}
                          title="Move earlier"
                          className="rounded border border-line px-1.5 py-0.5 hover:border-ink"
                        >
                          ←
                        </button>
                        {realIdx < images.length - 1 ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => moveImage(realIdx, 1)}
                            title="Move later"
                            className="rounded border border-line px-1.5 py-0.5 hover:border-ink"
                          >
                            →
                          </button>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => makePrimary(realIdx)}
                        className="text-accent link-underline"
                      >
                        Primary
                      </button>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[0.68rem]">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          replaceIndexRef.current = realIdx;
                          replaceInputRef.current?.click();
                        }}
                        className="text-ink-soft link-underline"
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => removeImage(realIdx)}
                        className="text-red-600 link-underline"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {feedback ? (
          <p
            role={feedback.ok ? "status" : "alert"}
            className={`text-xs ${feedback.ok ? "text-accent" : "text-red-600"}`}
          >
            {feedback.text}
          </p>
        ) : null}
      </div>

      {/* Optional Product Video (Direct ImageKit upload OR Social Video link) */}
      <MediaUploadField
        name="videoUrl"
        folder="products"
        mode="video"
        allowSocialVideo
        defaultValue={initialVideoUrl}
        label="Product video (optional)"
        hint="Upload a short runway/fit clip (MP4, WebM, MOV, max 50 MB) via ImageKit, or link a YouTube, Facebook, Instagram, or TikTok video."
      />
    </div>
  );
}
