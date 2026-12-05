"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveLookAction } from "@/lib/admin-actions";
import type { ActionState } from "@/lib/actions";
import { parseVideoLink } from "@/lib/social-video";
import { SocialVideoEmbed } from "@/components/social-video-embed";
import {
  IMAGE_ACCEPT,
  VIDEO_ACCEPT,
  discardDraftImageKitUrl,
  uploadMediaToImageKit,
} from "@/lib/upload-client";

type LookMode = "image" | "video-upload" | "social-link";

export interface LookbookFormInitial {
  id?: number;
  title?: string;
  caption?: string;
  productSlug?: string;
  sortOrder?: number;
  mediaType?: string;
  imageUrl?: string;
  videoUrl?: string | null;
  posterUrl?: string | null;
}

const initialActionState: ActionState = { ok: false, message: "" };

function detectInitialMode(init?: LookbookFormInitial): LookMode {
  if (!init || init.mediaType !== "video") return "image";
  const vid = init.videoUrl || init.imageUrl || "";
  const parsed = parseVideoLink(vid);
  return parsed && !parsed.isDirectVideo ? "social-link" : "video-upload";
}

/**
 * Integrated Lookbook creator & editor:
 * - Tab 1: Upload Image directly to ImageKit (/ossz/lookbook/)
 * - Tab 2: Upload Video (MP4, WebM, MOV) directly to ImageKit (/ossz/lookbook/) + optional poster image
 * - Tab 3: Paste Social Video Link (YouTube/Shorts, Facebook/Reels, Instagram Posts/Reels, TikTok, Vimeo)
 * - Zero manual ImageKit URL copying, zero external blocking fetches on save,
 *   guaranteed spinner reset, and duplicate submission protection.
 */
export function LookbookForm({
  initial,
  defaultSortOrder = 0,
  submitLabel,
}: {
  initial?: LookbookFormInitial;
  defaultSortOrder?: number;
  submitLabel?: string;
}) {
  const router = useRouter();
  const isEditing = Boolean(initial?.id);
  const [mode, setMode] = useState<LookMode>(() => detectInitialMode(initial));
  const [state, formAction, pending] = useActionState(saveLookAction, initialActionState);

  const [imageUrl, setImageUrl] = useState(
    initial?.mediaType !== "video" ? (initial?.imageUrl ?? "") : "",
  );
  const [videoUrl, setVideoUrl] = useState(
    initial?.mediaType === "video" ? (initial?.videoUrl || initial?.imageUrl || "") : "",
  );
  const [posterUrl, setPosterUrl] = useState(initial?.posterUrl ?? "");
  const [socialInput, setSocialInput] = useState(
    detectInitialMode(initial) === "social-link"
      ? (initial?.videoUrl || initial?.imageUrl || "")
      : "",
  );

  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [uploadingKind, setUploadingKind] = useState<"image" | "video" | "poster" | null>(null);
  const [progress, setProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const imageFileRef = useRef<HTMLInputElement>(null);
  const videoFileRef = useRef<HTMLInputElement>(null);
  const posterFileRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const uploadingRef = useRef(false);
  const draftUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    };
  }, [localPreview]);

  // Reset form cleanly after creating a new lookbook entry
  useEffect(() => {
    if (!state.ok) return;
    draftUrlsRef.current.clear();
    router.refresh();
    if (!isEditing) {
      formRef.current?.reset();
      queueMicrotask(() => {
        setImageUrl("");
        setVideoUrl("");
        setPosterUrl("");
        setSocialInput("");
        setUploadMsg(null);
      });
    }
  }, [state, isEditing, router]);

  async function handleUpload(file: File, kind: "image" | "video" | "poster") {
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setUploadingKind(kind);
    setProgress(5);
    setUploadMsg(null);

    const preview = URL.createObjectURL(file);
    if (kind !== "poster") {
      setLocalPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return preview;
      });
    } else {
      URL.revokeObjectURL(preview);
    }

    try {
      const uploaded = await uploadMediaToImageKit({
        file,
        folder: "lookbook",
        kind: kind === "video" ? "video" : "image",
        onProgress: setProgress,
      });

      draftUrlsRef.current.add(uploaded.url);

      if (kind === "image") {
        setImageUrl(uploaded.url);
        setUploadMsg({ ok: true, text: "Image uploaded to ImageKit. Ready to save." });
      } else if (kind === "video") {
        setVideoUrl(uploaded.url);
        if (uploaded.posterUrl && !posterUrl) {
          setPosterUrl(uploaded.posterUrl);
        }
        setUploadMsg({ ok: true, text: "Video uploaded to ImageKit. Ready to save." });
      } else {
        setPosterUrl(uploaded.url);
        setUploadMsg({ ok: true, text: "Poster image uploaded to ImageKit." });
      }
    } catch (err) {
      setUploadMsg({
        ok: false,
        text: err instanceof Error ? err.message : "Upload failed. Please try again.",
      });
    } finally {
      if (kind !== "poster") {
        setLocalPreview((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
      }
      uploadingRef.current = false;
      setUploadingKind(null);
      setProgress(0);
      if (imageFileRef.current) imageFileRef.current.value = "";
      if (videoFileRef.current) videoFileRef.current.value = "";
      if (posterFileRef.current) posterFileRef.current.value = "";
    }
  }

  function handleSocialChange(nextVal: string) {
    setSocialInput(nextVal);
    setUploadMsg(null);
    const trimmed = nextVal.trim();
    if (!trimmed) {
      setVideoUrl("");
      return;
    }
    const parsed = parseVideoLink(trimmed);
    if (parsed) {
      setVideoUrl(parsed.originalUrl);
      if (parsed.thumbnailUrl && !posterUrl) {
        setPosterUrl(parsed.thumbnailUrl);
      }
    } else {
      setVideoUrl("");
    }
  }

  function clearCurrentMedia() {
    if (uploadingRef.current) return;
    if (mode === "image") {
      if (imageUrl && draftUrlsRef.current.has(imageUrl)) {
        discardDraftImageKitUrl(imageUrl);
        draftUrlsRef.current.delete(imageUrl);
      }
      setImageUrl("");
    } else {
      if (videoUrl && draftUrlsRef.current.has(videoUrl)) {
        discardDraftImageKitUrl(videoUrl);
        draftUrlsRef.current.delete(videoUrl);
      }
      setVideoUrl("");
      setSocialInput("");
    }
    setUploadMsg({ ok: true, text: "Media cleared. Upload a replacement or paste another link." });
  }

  const parsedSocial = socialInput.trim() ? parseVideoLink(socialInput) : null;
  const isVideoMode = mode === "video-upload" || mode === "social-link";
  const hasReadyMedia = isVideoMode ? Boolean(videoUrl) : Boolean(imageUrl);
  const busy = uploadingKind !== null;

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={(e) => {
        if (busy || pending || !hasReadyMedia) {
          e.preventDefault();
          if (!hasReadyMedia) {
            setUploadMsg({
              ok: false,
              text:
                mode === "image"
                  ? "Please upload a lookbook image before saving."
                  : mode === "video-upload"
                    ? "Please upload an MP4, WebM, or MOV video before saving."
                    : "Please paste a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link before saving.",
            });
          }
        }
      }}
      className="card mt-6 space-y-5 p-6"
    >
      {initial?.id ? <input type="hidden" name="id" value={initial.id} /> : null}
      <input type="hidden" name="mediaType" value={isVideoMode ? "video" : "image"} />
      <input type="hidden" name="imageUrl" value={isVideoMode ? posterUrl || videoUrl : imageUrl} />
      <input type="hidden" name="videoUrl" value={isVideoMode ? videoUrl : ""} />
      <input type="hidden" name="posterUrl" value={isVideoMode ? posterUrl : ""} />

      {/* Hidden file inputs */}
      <input
        ref={imageFileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleUpload(f, "image");
        }}
      />
      <input
        ref={videoFileRef}
        type="file"
        accept={VIDEO_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleUpload(f, "video");
        }}
      />
      <input
        ref={posterFileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleUpload(f, "poster");
        }}
      />

      {/* Media Source Tabs */}
      <div>
        <p className="label">Media source</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode("image");
              setUploadMsg(null);
            }}
            className={`chip cursor-pointer ${mode === "image" ? "chip-active" : ""}`}
          >
            Upload Image
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode("video-upload");
              setUploadMsg(null);
            }}
            className={`chip cursor-pointer ${mode === "video-upload" ? "chip-active" : ""}`}
          >
            Upload Video
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode("social-link");
              setUploadMsg(null);
            }}
            className={`chip cursor-pointer ${mode === "social-link" ? "chip-active" : ""}`}
          >
            Social Video Link
          </button>
        </div>
      </div>

      {/* Mode 1: Direct ImageKit Image Upload */}
      {mode === "image" ? (
        <div className="space-y-3 rounded-sm border border-line bg-canvas/50 p-4">
          {localPreview || imageUrl ? (
            <div className="flex max-h-64 items-center justify-center overflow-hidden rounded-sm border border-line bg-paper p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={localPreview || imageUrl}
                alt="Lookbook image preview"
                className="max-h-60 w-auto max-w-full object-contain"
              />
            </div>
          ) : (
            <p className="text-xs text-muted">
              Upload a JPEG, PNG, or WebP lookbook photograph directly to ImageKit (max 15 MB).
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => imageFileRef.current?.click()}
              className="btn btn-secondary btn-sm"
            >
              {uploadingKind === "image"
                ? "Uploading…"
                : imageUrl
                  ? "Replace Image"
                  : "Upload Image"}
            </button>
            {imageUrl ? (
              <button
                type="button"
                disabled={busy}
                onClick={clearCurrentMedia}
                className="btn btn-ghost btn-sm text-red-600"
              >
                Remove
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Mode 2: Direct ImageKit Video Upload */}
      {mode === "video-upload" ? (
        <div className="space-y-3 rounded-sm border border-line bg-canvas/50 p-4">
          {localPreview ? (
            <video src={localPreview} controls muted playsInline className="max-h-60 w-full bg-black object-contain" />
          ) : videoUrl ? (
            <SocialVideoEmbed url={videoUrl} poster={posterUrl} title="Lookbook video preview" compact />
          ) : (
            <p className="text-xs text-muted">
              Upload a short lookbook video (MP4, WebM, or MOV — max 50 MB) directly to ImageKit. Never stored permanently on Namecheap.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => videoFileRef.current?.click()}
              className="btn btn-secondary btn-sm"
            >
              {uploadingKind === "video"
                ? "Uploading Video…"
                : videoUrl
                  ? "Replace Video"
                  : "Upload Video"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => posterFileRef.current?.click()}
              className="btn btn-ghost btn-sm border border-line"
            >
              {uploadingKind === "poster"
                ? "Uploading Poster…"
                : posterUrl
                  ? "Replace Poster Image"
                  : "Upload Poster Image (Optional)"}
            </button>
            {videoUrl ? (
              <button
                type="button"
                disabled={busy}
                onClick={clearCurrentMedia}
                className="btn btn-ghost btn-sm text-red-600"
              >
                Remove
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Mode 3: Social Video Link (YouTube/Shorts, Facebook/Reels, Instagram Posts/Reels, TikTok, Vimeo) */}
      {mode === "social-link" ? (
        <div className="space-y-3 rounded-sm border border-line bg-canvas/50 p-4">
          <div>
            <label className="label" htmlFor={`social-${initial?.id ?? "new"}`}>
              Social video link (YouTube, Shorts, Facebook, Reels, Instagram, TikTok, Vimeo)
            </label>
            <input
              id={`social-${initial?.id ?? "new"}`}
              type="url"
              value={socialInput}
              onChange={(e) => handleSocialChange(e.target.value)}
              placeholder="https://www.youtube.com/shorts/… or https://www.instagram.com/reel/… or https://www.tiktok.com/@…"
              className="field"
            />
          </div>

          {socialInput.trim() && !parsedSocial ? (
            <p className="text-xs text-red-600">
              Unrecognised video URL. Supported platforms: YouTube (watch, youtu.be, Shorts), Facebook (videos, Reels, fb.watch), Instagram (Posts, Reels), TikTok (standard &amp; short links), and Vimeo.
            </p>
          ) : null}

          {parsedSocial ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="chip chip-active text-[0.65rem]">{parsedSocial.platformLabel} detected</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => posterFileRef.current?.click()}
                    className="text-accent link-underline"
                  >
                    {posterUrl ? "Replace custom poster" : "+ Upload cover poster"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={clearCurrentMedia}
                    className="text-red-600 link-underline"
                  >
                    Remove
                  </button>
                </div>
              </div>
              <SocialVideoEmbed url={parsedSocial.originalUrl} poster={posterUrl} title="Social video preview" compact />
            </div>
          ) : (
            <p className="text-xs text-muted">
              Saves instantaneously without waiting on slow third-party metadata servers.
            </p>
          )}
        </div>
      ) : null}

      {/* Upload progress bar */}
      {busy ? (
        <div className="space-y-1.5" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              Uploading to ImageKit…
            </span>
            <span className="font-mono text-[0.7rem]">{progress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
            <div className="h-full bg-accent transition-all duration-200" style={{ width: `${progress}%` }} />
          </div>
        </div>
      ) : null}

      {uploadMsg ? (
        <p role={uploadMsg.ok ? "status" : "alert"} className={`text-xs ${uploadMsg.ok ? "text-accent" : "text-red-600"}`}>
          {uploadMsg.text}
        </p>
      ) : null}

      {/* Metadata fields */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`ltitle-${initial?.id ?? "new"}`}>Title</label>
          <input
            id={`ltitle-${initial?.id ?? "new"}`}
            name="title"
            defaultValue={initial?.title ?? ""}
            className="field"
            placeholder="Look 07"
          />
        </div>
        <div>
          <label className="label" htmlFor={`lorder-${initial?.id ?? "new"}`}>Order</label>
          <input
            id={`lorder-${initial?.id ?? "new"}`}
            name="sortOrder"
            type="number"
            defaultValue={initial?.sortOrder ?? defaultSortOrder}
            className="field"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor={`lcap-${initial?.id ?? "new"}`}>Caption</label>
          <input
            id={`lcap-${initial?.id ?? "new"}`}
            name="caption"
            defaultValue={initial?.caption ?? ""}
            className="field"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor={`lslug-${initial?.id ?? "new"}`}>
            Links to product (page slug, optional)
          </label>
          <input
            id={`lslug-${initial?.id ?? "new"}`}
            name="productSlug"
            defaultValue={initial?.productSlug ?? ""}
            className="field"
            placeholder="ivoire-occasion-gown"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending || busy}
          className="btn btn-primary"
        >
          {pending
            ? "Saving…"
            : busy
              ? "Wait for upload…"
              : submitLabel || (isEditing ? "Save look changes" : "Add to lookbook")}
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
