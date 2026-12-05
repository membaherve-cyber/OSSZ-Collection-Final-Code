"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { uploadMediaToImageKit, IMAGE_ACCEPT } from "@/lib/upload-client";
import { isSafeMediaOrLinkUrl } from "@/lib/file-validation";

type Photo = {
  id: number;
  url: string;
  alt: string;
  altFr: string;
  sortOrder: number;
};

/**
 * Hero photo manager — simple upload-and-save rows.
 * When a photo is uploaded:
 *   1. the file goes to ImageKit via /api/admin/media (via uploadMediaToImageKit)
 *   2. we POST the URL to /api/admin/hero-photos and the row is persisted
 * No form save step → no URL copy/paste, no page reloads.
 * Deletion removes the row via the API (the hero then falls back to the
 * hardcoded default set once the table is empty).
 */
export function HeroPhotoManager({
  initialPhotos,
  defaultPhotoHint = "4 default photos",
}: {
  initialPhotos: Photo[];
  defaultPhotoHint?: string;
}) {
  const [photos, setPhotos] = useState<Photo[]>(initialPhotos);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [draftAlt, setDraftAlt] = useState("");
  const [draftAltFr, setDraftAltFr] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  async function upload(file: File | undefined) {
    if (!file || uploading) return;
    if (file.size > 15 * 1024 * 1024) {
      setError("File is too large (max 15 MB)");
      return;
    }
    setUploading(true);
    setProgress(8);
    setError("");
    setStatus("");
    try {
      const uploaded = await uploadMediaToImageKit({
        file,
        folder: "homepage-blocks",
        kind: "image",
        onProgress: setProgress,
      });
      if (uploaded?.url && isSafeMediaOrLinkUrl(uploaded.url)) {
        const alt = draftAlt.trim() || file.name.replace(/\.[^.]+$/, "");
        const res = await fetch("/api/admin/hero-photos", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: uploaded.url, alt, altFr: draftAltFr.trim() }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "Failed to save hero photo");
        const photo = data.photo as Photo;
        setPhotos((prev) => [...prev, photo].sort((a, b) => a.sortOrder - b.sortOrder));
        setStatus("Photo added to the hero. It will appear in the slideshow on the next visit.");
        setDraftAlt("");
        setDraftAltFr("");
      } else {
        throw new Error("Upload did not return a valid URL");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      setProgress(0);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove(id: number) {
    if (!confirm("Remove this hero photo from the slideshow? This cannot be undone.")) return;
    setError("");
    setStatus("");
    try {
      const res = await fetch(`/api/admin/hero-photos?id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not remove photo");
      setPhotos((prev) => prev.filter((p) => p.id !== id));
      setStatus("Photo removed from the slideshow.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remove failed");
    }
  }

  return (
    <div className="card mt-6 p-6">
      <h2 className="text-sm font-semibold uppercase tracking-widest text-muted">Hero slideshow photos</h2>
      <p className="mt-2 text-xs text-ink-soft">
        Photos shown in the black hero slideshow at the top of the homepage. Upload directly from your computer — they
        go to ImageKit, and the delivery URL is saved automatically. Display order follows upload order.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          className="btn btn-secondary btn-sm"
        >
          {uploading ? `Uploading… ${progress}%` : "Upload hero photo"}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => void upload(e.target.files?.[0])}
        />

        <input
          type="text"
          value={draftAlt}
          onChange={(e) => setDraftAlt(e.target.value)}
          placeholder="Alt text (optional)"
          className="field max-w-[14rem]"
          aria-label="Alt text"
        />
        <input
          type="text"
          value={draftAltFr}
          onChange={(e) => setDraftAltFr(e.target.value)}
          placeholder="French alt text (optional)"
          className="field max-w-[14rem]"
          aria-label="French alt text"
        />
      </div>

      {uploading ? (
        <div className="mt-3 grid gap-1.5" role="status" aria-live="polite">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
            <div className="h-full bg-accent transition-all duration-200" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-muted">Uploading to ImageKit… {progress}%</p>
        </div>
      ) : null}

      {error ? <p className="mt-3 text-xs text-red-600">{error}</p> : null}
      {status ? <p className="mt-3 text-xs text-green-700">{status}</p> : null}

      {photos.length === 0 ? (
        <p className="mt-4 text-xs text-muted">
          No photos in the database yet — the slideshow falls back to the {defaultPhotoHint}. Upload a photo once to begin.
        </p>
      ) : (
        <ul className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((photo, index) => (
            <li key={photo.id} className="overflow-hidden rounded border border-line bg-paper">
              <div className="relative h-32">
                <Image
                  src={photo.url}
                  alt={photo.alt || `Hero photo ${index + 1}`}
                  fill
                  sizes="15vw"
                  quality={65}
                  className="object-cover"
                />
                <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white">
                  {index + 1}
                </span>
              </div>
              <div className="p-2 text-[11px]">
                <p className="truncate text-muted" title={photo.alt}>
                  {photo.alt || "Untitled"}
                </p>
                <button
                  type="button"
                  onClick={() => void remove(photo.id)}
                  className="link-underline mt-1 text-red-600"
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
