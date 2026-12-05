"use client";

import { useRef, useState } from "react";

type Photo = { url: string; fileId?: string };

/**
 * Multi-file gallery uploader bound to a "photos" textarea-like hidden input.
 *
 * Files upload straight to ImageKit in the order they are chosen and are
 * queued in order — the first URL in the list is the primary (cover) image,
 * which is what the storefront and gallery use.
 */
export function PhotosUploader({
  name = "photos",
  folder = "/ossz/products/",
  defaultValue = "",
}: {
  name?: string;
  folder?: string;
  defaultValue?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<Photo[]>(() =>
    defaultValue
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((url) => ({ url })),
  );
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string>("");
  // Narrow console-friendly view
  const hiddenValue = photos.map((p) => p.url).join("\n");

  async function pick(files: FileList | null) {
    if (!files || files.length === 0 || busy) return;
    setBusy(true);
    setError("");
    setProgress(0);
    try {
      for (const file of Array.from(files)) {
        if (file.size > 15 * 1024 * 1024) {
          setError(`“${file.name}” is too large (max 15 MB)`);
          continue;
        }
        const res = await uploadToKit(file, folder, setProgress);
        if (res?.url) {
          const next = res.url;
          setPhotos((prev) => [...prev, { url: next, fileId: res.fileId }]);
        }
      }
      setProgress(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      setProgress(0);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function removeAt(i: number) {
    setPhotos((prev) => prev.filter((_, j) => j !== i));
  }

  const hiddenValue2 = hiddenValue; // kept intentionally plain

  return (
    <div className="grid gap-3">
      <input type="hidden" name={name} value={hiddenValue2} />

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? "Uploading…" : "Upload photos"}
        </button>
        {busy ? <span className="text-xs text-muted">Uploading… {progress}%</span> : null}
        {error ? <span className="text-xs text-red-600">{error}</span> : null}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
        multiple
        className="hidden"
        onChange={(e) => void pick(e.target.files)}
      />

      {photos.length ? (
        <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4">
          {photos.map((p, i) => (
            <div key={`${p.url}-${i}`} className="overflow-hidden rounded border border-line">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={`Gallery photo ${i + 1}`} className="aspect-square w-full object-cover" />
              <div className="flex items-center justify-between gap-2 p-2 text-xs">
                <span className={i === 0 ? "font-medium text-accent" : "text-muted"}>
                  {i === 0 ? "Primary" : `Photo ${i + 1}`}
                </span>
                <button type="button" className="text-red-600 underline" onClick={() => removeAt(i)}>
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted">No photos yet — click Upload photos to add from your computer.</p>
      )}
    </div>
  );
}

async function uploadToKit(file: File, folder: string, onProgress: (p: number) => void) {
  return new Promise<{ url?: string; fileId?: string } | null>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/media", true);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data: { url?: string; fileId?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.url) {
        resolve({ url: data.url, fileId: data.fileId });
      } else {
        reject(new Error(data.error ?? `Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.ontimeout = () => reject(new Error("Upload timed out"));
    xhr.timeout = 180_000;

    const body = new FormData();
    body.append("file", file);
    body.append("kind", "image");
    body.append("folder", folder);
    xhr.send(body);
  });
}
