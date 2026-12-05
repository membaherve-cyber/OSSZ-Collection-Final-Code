"use client";

import { useEffect, useRef, useState } from "react";
import { parseVideoLink } from "@/lib/social-video";
import { SocialVideoEmbed } from "@/components/social-video-embed";
import {
  IMAGE_ACCEPT,
  VIDEO_ACCEPT,
  discardDraftImageKitUrl,
  uploadMediaToImageKit,
  type UploadFolder,
} from "@/lib/upload-client";

export interface MediaUploadFieldProps {
  /** Form field name submitted in FormData (e.g. "coverImage", "imageUrl", "videoUrl"). */
  name: string;
  /** Target ImageKit folder: /ossz/{folder}/ */
  folder: UploadFolder;
  /** "image" for JPEG/PNG/WebP uploads; "video" for MP4/WebM/MOV (+ optional social links). */
  mode?: "image" | "video";
  /** Currently saved DB URL (local or ImageKit or social link). */
  defaultValue?: string | null;
  /** Optional display label. */
  label: string;
  /** Optional helper text shown below controls. */
  hint?: string;
  /** When mode="video", enables pasting YouTube/Facebook/Instagram/TikTok links too. */
  allowSocialVideo?: boolean;
  /** Optional callback notified whenever the confirmed URL changes. */
  onChangeUrl?: (url: string, meta?: { posterUrl?: string | null }) => void;
}

/**
 * Reusable ImageKit direct upload control matching the OSSZ backoffice design.
 * - Never requires manually pasting ImageKit URLs.
 * - Shows live local preview while uploading, progress bar (0–100%), success/error
 *   messages, and safe Replace / Remove controls.
 * - Previous saved ImageKit assets are NEVER deleted until the user clicks Save
 *   and the server confirms database persistence.
 */
export function MediaUploadField({
  name,
  folder,
  mode = "image",
  defaultValue = "",
  label,
  hint,
  allowSocialVideo = false,
  onChangeUrl,
}: MediaUploadFieldProps) {
  const initialUrl = (defaultValue ?? "").trim();
  const [url, setUrl] = useState(initialUrl);
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [socialOpen, setSocialOpen] = useState(
    mode === "video" && allowSocialVideo && Boolean(initialUrl) && !parseVideoLink(initialUrl)?.isDirectVideo,
  );
  const [socialDraft, setSocialDraft] = useState(
    mode === "video" && allowSocialVideo && initialUrl && !parseVideoLink(initialUrl)?.isDirectVideo
      ? initialUrl
      : "",
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadingRef = useRef(false);
  // Tracks ImageKit URLs uploaded during this editing session that are NOT yet saved to DB
  const unsavedDraftUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    };
  }, [localPreview]);

  async function handleFileSelected(file: File) {
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    setProgress(5);
    setStatusMsg(null);

    const previewObjUrl = URL.createObjectURL(file);
    setLocalPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return previewObjUrl;
    });

    try {
      const uploaded = await uploadMediaToImageKit({
        file,
        folder,
        kind: mode,
        onProgress: setProgress,
      });

      // If user previously uploaded an unsaved draft in this same form session, discard it cleanly
      if (unsavedDraftUrlRef.current && unsavedDraftUrlRef.current !== initialUrl) {
        discardDraftImageKitUrl(unsavedDraftUrlRef.current);
      }
      unsavedDraftUrlRef.current = uploaded.url;

      setUrl(uploaded.url);
      setSocialDraft("");
      setSocialOpen(false);
      onChangeUrl?.(uploaded.url, { posterUrl: uploaded.posterUrl });
      setStatusMsg({
        ok: true,
        text:
          mode === "video"
            ? "Video uploaded to ImageKit. Click Save to publish changes."
            : "Image uploaded to ImageKit. Click Save to publish changes.",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed. Please try again.";
      setStatusMsg({ ok: false, text: message });
      setLocalPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    } finally {
      uploadingRef.current = false;
      setUploading(false);
      setProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function handleApplySocialLink() {
    const trimmed = socialDraft.trim();
    if (!trimmed) {
      setStatusMsg({ ok: false, text: "Paste a YouTube, Facebook, Instagram, TikTok, or Vimeo link first." });
      return;
    }
    const parsed = parseVideoLink(trimmed);
    if (!parsed) {
      setStatusMsg({
        ok: false,
        text: "Link not recognised. Supported: YouTube (incl. Shorts), Facebook (incl. Reels), Instagram (Posts/Reels), TikTok, Vimeo.",
      });
      return;
    }

    if (unsavedDraftUrlRef.current && unsavedDraftUrlRef.current !== initialUrl) {
      discardDraftImageKitUrl(unsavedDraftUrlRef.current);
      unsavedDraftUrlRef.current = null;
    }

    setLocalPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setUrl(parsed.originalUrl);
    onChangeUrl?.(parsed.originalUrl, { posterUrl: parsed.thumbnailUrl });
    setStatusMsg({
      ok: true,
      text: `${parsed.platformLabel} link attached. Click Save to persist.`,
    });
  }

  function handleRemove() {
    if (uploadingRef.current) return;
    if (unsavedDraftUrlRef.current && unsavedDraftUrlRef.current !== initialUrl) {
      discardDraftImageKitUrl(unsavedDraftUrlRef.current);
      unsavedDraftUrlRef.current = null;
    }
    setLocalPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setUrl("");
    setSocialDraft("");
    onChangeUrl?.("", { posterUrl: null });
    setStatusMsg({
      ok: true,
      text: `${mode === "video" ? "Video" : "Image"} removed from draft. Click Save to confirm.`,
    });
  }

  const previewSrc = localPreview || url;
  const parsedVideo = mode === "video" && url ? parseVideoLink(url) : null;
  const isImageKit = url.startsWith("https://ik.imagekit.io/");

  return (
    <div className="space-y-3 rounded-sm border border-line bg-canvas/50 p-4">
      <input type="hidden" name={name} value={url} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="label mb-0">{label}</p>
          {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
        </div>
        {url ? (
          <span className="chip text-[0.65rem]">
            {isImageKit
              ? "ImageKit CDN"
              : parsedVideo && !parsedVideo.isDirectVideo
                ? parsedVideo.platformLabel
                : "Saved media"}
          </span>
        ) : null}
      </div>

      {/* Live Preview */}
      {previewSrc ? (
        <div className="overflow-hidden rounded-sm border border-line bg-paper">
          {mode === "image" ? (
            <div className="relative flex max-h-60 items-center justify-center bg-accent-soft/40 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewSrc}
                alt={label}
                className="max-h-56 w-auto max-w-full object-contain"
              />
            </div>
          ) : localPreview ? (
            <video
              src={localPreview}
              controls
              playsInline
              muted
              className="max-h-56 w-full bg-black object-contain"
            />
          ) : (
            <SocialVideoEmbed url={url} title={label} compact />
          )}
        </div>
      ) : (
        <p className="text-xs text-muted">
          {mode === "video"
            ? "No video selected. Upload an MP4, WebM, or MOV video directly to ImageKit, or link a social video."
            : "No image selected. Upload a JPEG, PNG, or WebP file directly from your computer."}
        </p>
      )}

      {/* Upload Progress Bar */}
      {uploading ? (
        <div className="space-y-1.5" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              Uploading to ImageKit…
            </span>
            <span className="font-mono text-[0.7rem]">{progress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
            <div
              className="h-full bg-accent transition-all duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      ) : null}

      {/* Visible Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={mode === "video" ? VIDEO_ACCEPT : IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFileSelected(file);
          }}
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="btn btn-secondary btn-sm"
        >
          {uploading
            ? "Uploading…"
            : url
              ? mode === "video"
                ? "Replace Video"
                : "Replace Image"
              : mode === "video"
                ? "Upload Video"
                : "Upload Image"}
        </button>

        {mode === "video" && allowSocialVideo ? (
          <button
            type="button"
            disabled={uploading}
            onClick={() => setSocialOpen((v) => !v)}
            className="btn btn-ghost btn-sm border border-line"
          >
            {socialOpen ? "Hide Social Link" : "Paste Social Video Link"}
          </button>
        ) : null}

        {url ? (
          <button
            type="button"
            disabled={uploading}
            onClick={handleRemove}
            className="btn btn-ghost btn-sm text-red-600 hover:text-red-700"
          >
            Remove
          </button>
        ) : null}
      </div>

      {/* Optional Social Video Link Input (YouTube, Shorts, Facebook, Reels, Instagram, TikTok) */}
      {mode === "video" && allowSocialVideo && socialOpen ? (
        <div className="space-y-2 rounded-sm border border-line bg-paper p-3">
          <p className="text-xs text-ink-soft">
            Paste a link from <strong>YouTube</strong> (incl. Shorts), <strong>Facebook</strong> (Videos/Reels),{" "}
            <strong>Instagram</strong> (Posts/Reels), or <strong>TikTok</strong>:
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="url"
              value={socialDraft}
              onChange={(e) => setSocialDraft(e.target.value)}
              placeholder="https://www.youtube.com/shorts/… or https://www.instagram.com/reel/…"
              className="field flex-1 min-w-[220px] py-2 text-xs"
            />
            <button
              type="button"
              onClick={handleApplySocialLink}
              className="btn btn-primary btn-sm"
            >
              Preview &amp; Attach Link
            </button>
          </div>
        </div>
      ) : null}

      {/* Clear Success / Error Notification */}
      {statusMsg ? (
        <p
          role={statusMsg.ok ? "status" : "alert"}
          className={`text-xs ${statusMsg.ok ? "text-accent" : "text-red-600"}`}
        >
          {statusMsg.text}
        </p>
      ) : null}
    </div>
  );
}
