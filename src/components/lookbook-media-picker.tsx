"use client";

import { useEffect, useRef, useState } from "react";
import { detectSocialVideo } from "@/lib/social-video";

/**
 * Lookbook media picker — three ways to add a media item:
 *   1. Upload a photo from the computer (JPEG, PNG, WebP, GIF, AVIF)
 *   2. Upload a video file from the computer (MP4, WebM, MOV, M4V)
 *   3. Paste a YouTube / Facebook / Instagram / TikTok link
 *
 * All three persist through the same form fields (imageUrl + mediaType), so
 * existing save logic and rendering are unchanged. Validation is synchronous
 * (no external fetches, no timeouts to manage) and the save is never blocked
 * by any optional check.
 */
export function LookbookMediaPicker({
  name = "imageUrl",
  mediaTypeName = "mediaType",
  initialUrl = "",
  initialType = "image",
}: {
  name?: string;
  mediaTypeName?: string;
  initialUrl?: string;
  initialType?: "image" | "video";
}) {
  const [url, setUrl] = useState(initialUrl);
  const [mediaType, setMediaType] = useState<"image" | "video">(initialType);
  const [objectUrl, setObjectUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");

  const active = url ? { url, kind: mediaType } : null;

  function applyResult(nextUrl: string, kind: "image" | "video") {
    setUrl(nextUrl);
    setMediaType(kind);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    setObjectUrl("");
    setError("");
  }

  function clearAll() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    setUrl("");
    setMediaType("image");
    setObjectUrl("");
    setError("");
  }

  function revoke() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    setObjectUrl("");
  }

  async function pick(kind: "image" | "video", file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    setProgress(0);
    const preview = URL.createObjectURL(file);
    setObjectUrl(preview);
    try {
      const result = await uploadToKit(file, "/ossz/lookbook/", kind, setProgress);
      if (!result.url) throw new Error("Upload failed");
      applyResult(result.url, kind);
      setProgress(0);
    } catch (e) {
      if (preview) URL.revokeObjectURL(preview);
      setObjectUrl("");
      setError(e instanceof Error ? e.message : "Upload failed");
      setBusy(false);
      setProgress(0);
    } finally {
      setBusy(false);
      setProgress(0);
    }
  }

  // Clean up object URLs on unmount
  useEffect(() => () => { if (objectUrl) URL.revokeObjectURL(objectUrl); }, [objectUrl]);

  return (
    <div className="card mt-6 p-6">
      <h2 className="text-sm font-semibold uppercase tracking-widest text-muted">Add media</h2>
      <p className="mt-1 text-xs text-ink-soft">
        Photos upload straight to ImageKit. Video files upload to ImageKit too.
        Social links from YouTube, Facebook, Instagram and TikTok can be pasted directly — no URL copying.
      </p>

      <input type="hidden" name={name} value={url} />
      <input type="hidden" name={mediaTypeName} value={mediaType} />

      <div className="mt-4 grid gap-3">
        {/* ── 1 · photo ── */}
        <PhotoUploaderTab
          busy={busy}
          progress={progress}
          onPick={(f) => pick("image", f)}
        />

        {/* ── 2 · video file ── */}
        <VideoUploaderTab
          busy={busy}
          progress={progress}
          onPick={(f) => pick("video", f)}
        />

        {/* ── 3 · social link ── */}
        <SocialLinkField
          onPick={(u, k) => applyResult(u, k)}
          onClear={clearAll}
        />
      </div>

      {/* ── status + preview ── */}
      {busy ? (
        <div className="mt-3 grid gap-2">
          <div className="h-2 w-full overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-muted">Uploading… {progress}%</p>
        </div>
      ) : null}
      {error && !busy ? <p className="mt-3 text-xs text-red-600">{error}</p> : null}

      {!busy && active ? (
        <div className="mt-4 grid gap-2">
          <p className="text-xs font-medium text-green-700">✓ Ready to save</p>
          {active.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={objectUrl || active.url} alt="Selected photo" className="max-h-48 w-full rounded object-cover border border-line" />
          ) : (
            <video src={objectUrl || active.url} muted playsInline controls className="max-h-48 w-full rounded bg-black border border-line" />
          )}
          <button type="button" className="link-underline text-accent text-xs" onClick={() => navigator.clipboard.writeText(active.url)}>
            Copy URL
          </button>
          <button type="button" className="text-muted text-xs underline self-start" onClick={clearAll}>
            Remove this media
          </button>
        </div>
      ) : !busy && initialUrl ? (
        <p className="mt-3 text-xs text-muted">Saved URL — replace it with an upload or a link above.</p>
      ) : null}

      <p className="mt-3 text-xs text-muted">
        An empty result is fine — the look will keep its previously saved media.
      </p>
    </div>
  );
}

function PhotoUploaderTab({ busy, progress, onPick }: { busy: boolean; progress: number; onPick: (file?: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded border border-line p-3">
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
      <div className="flex-1 text-sm">
        <p className="font-medium">Upload a photo</p>
        <p className="text-xs text-muted">JPEG, PNG, WebP, GIF, AVIF — max 15 MB</p>
      </div>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? `Uploading… ${progress}%` : "Upload image"}
      </button>
    </div>
  );
}

function VideoUploaderTab({ busy, progress, onPick }: { busy: boolean; progress: number; onPick: (file?: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded border border-line p-3">
      <input ref={ref} type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
      <div className="flex-1 text-sm">
        <p className="font-medium">Upload a video</p>
        <p className="text-xs text-muted">MP4, WebM, MOV — max 120 MB</p>
      </div>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? `Uploading… ${progress}%` : "Upload video"}
      </button>
    </div>
  );
}

function SocialLinkField({ onPick, onClear }: { onPick: (url: string, kind: "image" | "video") => void; onClear: () => void }) {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<{ platform: string; valid: boolean; kind: string }>({ platform: "", valid: false, kind: "" });

  useEffect(() => {
    if (!url.trim()) {
      setState({ platform: "", valid: false, kind: "" });
      onClear();
      return;
    }
    const detection = detectSocialVideo(url);
    setState({ platform: detection.platform, valid: detection.valid, kind: detection.kind });
    if (detection.valid) {
      onPick(detection.normalizedUrl, "video");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return (
    <div className="grid gap-3 rounded border border-line p-3">
      <p className="text-sm font-medium">Or paste a social video link</p>
      <input
        type="url"
        placeholder="YouTube, Facebook, Instagram or TikTok URL"
        className="field"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        aria-label="Social video link"
      />
      {state.platform ? (
        <span className={`inline-flex w-fit items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium ${state.valid ? "border-green-200 bg-green-50 text-green-800" : "border-red-200 bg-red-50 text-red-700"}`}>
          <span>{state.platform}</span>
          <span>{state.kind === "short" ? "· short" : "· video"}</span>
          <span>{state.valid ? "✓ recognised" : "✗ not recognised"}</span>
        </span>
      ) : null}
      <p className="text-xs text-muted">
        {state.platform
          ? state.valid
            ? "Recognised and ready — saved with this look."
            : "This is not a supported video link."
          : "Standard videos and Shorts — YouTube, Facebook, Instagram and TikTok."}
      </p>
    </div>
  );
}

async function uploadToKit(file: File, folder: string, kind: "image" | "video", onProgress: (p: number) => void) {
  return new Promise<{ url?: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/media", true);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data: { url?: string; error?: string } = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { data = {}; }
      if (xhr.status >= 200 && xhr.status < 300 && data?.url) resolve({ url: data.url });
      else reject(new Error(data.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.ontimeout = () => reject(new Error("Upload timed out"));
    xhr.timeout = 180_000;

    const body = new FormData();
    body.append("file", file);
    body.append("kind", kind);
    body.append("folder", folder);
    xhr.send(body);
  });
}
