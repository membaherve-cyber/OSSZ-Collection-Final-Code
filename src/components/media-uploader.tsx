"use client";

import { useEffect, useRef, useState } from "react";

type Item = { url: string; fileId?: string; error?: string };

const ACCEPT_BY_KIND: Record<"image" | "video", string> = {
  image: "image/jpeg,image/png,image/webp,image/gif,image/avif",
  video: "video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v,.mkv,.avi",
};

const COPY = {
  image: {
    label: "Upload image",
    button: "Choose image",
    busy: "Uploading…",
    ready: "Image uploaded",
    empty: "No image selected",
  },
  video: {
    label: "Upload video",
    button: "Choose video",
    busy: "Uploading…",
    ready: "Video uploaded",
    empty: "No video selected",
  },
} as const;

/**
 * Single-file uploader bound to a hidden form input.
 *
 * Picking a file uploads it straight to ImageKit (never to the server's disk).
 * On success the returned delivery URL lands in the hidden input so the existing
 * save actions persist it untouched. The previously saved/selected URL is kept
 * visible for confirmation or replacement. No manual URL pasting is required.
 */
export function MediaUploader({
  name,
  folder,
  kind,
  defaultUrl = "",
}: {
  name: string;
  folder: string;
  kind: "image" | "video";
  defaultUrl?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [url, setUrl] = useState<string>(defaultUrl);
  const [error, setError] = useState<string>("");
  const [confirmed, setConfirmed] = useState<string>("");
  const [objectUrl, setObjectUrl] = useState<string>("");

  useEffect(() => () => { if (objectUrl) URL.revokeObjectURL(objectUrl); }, [objectUrl]);

  function resetObjectUrl() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    setObjectUrl("");
  }

  function clearAll() {
    resetObjectUrl();
    setUrl("");
    setConfirmed("");
    setError("");
    setProgress(0);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function pick(files: FileList | null) {
    const file = files?.[0];
    if (!file || busy) return;

    const isVideo = kind === "video";
    const maxMb = isVideo ? 120 : 15;
    if (file.size > maxMb * 1024 * 1024) {
      setError(`File is too large (max ${maxMb} MB)`);
      return;
    }

    setBusy(true);
    setError("");
    setProgress(0);
    setConfirmed("");
    clearArrayBufferUrlExtras();

    const previewUrl = URL.createObjectURL(file);
    setObjectUrl(previewUrl);

    try {
      const res = await uploadFile(file, { folder, kind, onProgress: setProgress });
      setUrl(res.url);
      setConfirmed(res.url);
    } catch (err) {
      if (inputRef.current) inputRef.current.value = "";
      setError(err instanceof Error ? err.message : "Upload failed");
      setUrl("");
      setConfirmed("");
      resetObjectUrl();
    } finally {
      setBusy(false);
      setProgress(0);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function clearArrayBufferUrlExtras() {
    // Object URLs for the file already chosen; revoke on next pick or on clear.
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  // hidden input value source of truth (controlled)
  const hiddenValue = url;

  return (
    <div className="grid gap-3">
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <input type="hidden" name={name} value={hiddenValue} />

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? COPY[kind].busy : url ? (kind === "video" ? "Replace video" : "Replace image") : COPY[kind].button}
        </button>
        {url && !busy ? (
          <button type="button" className="text-xs text-muted underline" onClick={clearAll}>
            Remove
          </button>
        ) : null}
        <span className="text-xs text-muted">
          {kind === "video" ? "MP4, WebM, MOV" : "JPEG, PNG, WebP"}
        </span>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_BY_KIND[kind]}
        className="hidden"
        onChange={(e) => {
          void pick(e.target.files);
          e.target.value = "";
        }}
      />

      {busy ? (
        <div className="grid gap-2">
          <div className="h-2 w-full overflow-hidden rounded-full bg-line">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="text-xs text-muted">Uploading… {progress}%</p>
        </div>
      ) : null}

      {!busy && error ? <p className="text-xs text-red-600">{error}</p> : null}

      {!busy && confirmed ? (
        <div className="flex items-center justify-between gap-3 text-xs">
          <span className="text-green-700">✓ {COPY[kind].ready}</span>
          <button type="button" className="link-underline text-accent" onClick={() => navigator.clipboard.writeText(confirmed)}>
            Copy URL
          </button>
        </div>
      ) : null}

      {!busy && url ? (
        <div className="mt-1 overflow-hidden rounded border border-line">
          {kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={objectUrl || url} alt="Selected" className="max-h-56 w-full object-cover" />
          ) : (
            <video src={objectUrl || url} controls muted playsInline className="max-h-56 w-full bg-black" />
          )}
        </div>
      ) : null}
    </div>
  );
}

type UploadCallback = (progress: number) => void;

function uploadFile(
  file: File,
  opts: { folder: string; kind: "image" | "video"; onProgress: (p: number) => void },
): Promise<{ url: string; fileId?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/media", true);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        opts.onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data: { url?: string; fileId?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.url) {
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
    body.append("kind", opts.kind);
    body.append("folder", opts.folder);
    xhr.send(body);
  });
}
