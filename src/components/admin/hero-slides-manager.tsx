"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { saveHeroSlidesAction } from "@/lib/admin-actions";
import { DEFAULT_HERO_SLIDES } from "@/lib/hero-slides";
import {
  IMAGE_ACCEPT,
  discardDraftImageKitUrl,
  uploadMediaToImageKit,
} from "@/lib/upload-client";

interface HeroSlidesManagerProps {
  /** Stored custom slide URLs from home_blocks.slides (empty means using defaults). */
  initialCustomSlides: string[];
}

const DEFAULT_URLS = DEFAULT_HERO_SLIDES.map((s) => s.src);

/**
 * Effortless Backoffice Hero Slideshow Editor:
 * - Upload 1 or multiple pictures directly from computer -> ImageKit (/ossz/homepage-blocks/)
 * - Automatically saves to PostgreSQL right after upload so the live homepage updates instantly
 * - Replace, reorder, remove, or reset to the original 4 photos
 * - Keeps the 10-effect slow Canvas vanishing transition engine & solid #000000 wings untouched.
 */
export function HeroSlidesManager({ initialCustomSlides }: HeroSlidesManagerProps) {
  const router = useRouter();
  const [isCustom, setIsCustom] = useState(initialCustomSlides.length > 0);
  const [slides, setSlides] = useState<string[]>(
    initialCustomSlides.length > 0 ? initialCustomSlides : DEFAULT_URLS,
  );
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const addInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceIndexRef = useRef<number | null>(null);
  const busyRef = useRef(false);

  async function persistSlides(nextUrls: string[], customSuccessMsg?: string) {
    const res = await saveHeroSlidesAction(nextUrls);
    if (!res.ok) {
      throw new Error(res.message || "Could not save hero slideshow.");
    }
    const usingDefaults = res.slides.length === 0;
    setIsCustom(!usingDefaults);
    setSlides(usingDefaults ? DEFAULT_URLS : res.slides);
    setFeedback({ ok: true, text: customSuccessMsg || res.message });
    router.refresh();
  }

  async function handleAddUploads(fileList: FileList) {
    if (busyRef.current || fileList.length === 0) return;
    const files = Array.from(fileList);
    busyRef.current = true;
    setFeedback(null);

    const newlyUploaded: string[] = [];
    const errors: string[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setBusyLabel(`Uploading hero picture ${i + 1} of ${files.length} to ImageKit…`);
        setProgress(5);
        try {
          const uploaded = await uploadMediaToImageKit({
            file,
            folder: "homepage-blocks",
            kind: "image",
            onProgress: setProgress,
          });
          newlyUploaded.push(uploaded.url);
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : "upload failed"}`);
        }
      }

      if (newlyUploaded.length > 0) {
        setBusyLabel("Saving hero slideshow to live site…");
        setProgress(100);
        const nextList = [...slides, ...newlyUploaded];
        try {
          await persistSlides(
            nextList,
            errors.length > 0
              ? `Added ${newlyUploaded.length} hero photo(s), ${errors.length} failed (${errors[0]}).`
              : `Added ${newlyUploaded.length} hero photo${newlyUploaded.length === 1 ? "" : "s"} — live on the homepage with transitions active.`,
          );
          if (errors.length > 0) {
            setFeedback({
              ok: false,
              text: `Saved ${newlyUploaded.length} photo(s), but ${errors.length} failed: ${errors[0]}`,
            });
          }
        } catch (dbErr) {
          // Safe cleanup of newly uploaded files if DB persistence failed
          for (const u of newlyUploaded) discardDraftImageKitUrl(u);
          throw dbErr;
        }
      } else if (errors.length > 0) {
        setFeedback({ ok: false, text: errors[0] });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Could not update hero slideshow.",
      });
    } finally {
      busyRef.current = false;
      setBusyLabel(null);
      setProgress(0);
      if (addInputRef.current) addInputRef.current.value = "";
    }
  }

  async function handleReplaceUpload(file: File, index: number) {
    if (busyRef.current || index < 0 || index >= slides.length) return;
    busyRef.current = true;
    setBusyLabel(`Uploading replacement for Slide ${index + 1}…`);
    setProgress(5);
    setFeedback(null);

    let uploadedUrl: string | null = null;
    try {
      const uploaded = await uploadMediaToImageKit({
        file,
        folder: "homepage-blocks",
        kind: "image",
        onProgress: setProgress,
      });
      uploadedUrl = uploaded.url;

      setBusyLabel("Saving replacement to live hero…");
      setProgress(100);
      const nextList = [...slides];
      nextList[index] = uploaded.url;
      await persistSlides(
        nextList,
        `Slide ${index + 1} replaced via ImageKit — live on the homepage.`,
      );
    } catch (err) {
      if (uploadedUrl) discardDraftImageKitUrl(uploadedUrl);
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Could not replace hero photo.",
      });
    } finally {
      busyRef.current = false;
      setBusyLabel(null);
      setProgress(0);
      replaceIndexRef.current = null;
      if (replaceInputRef.current) replaceInputRef.current.value = "";
    }
  }

  async function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (busyRef.current || target < 0 || target >= slides.length) return;
    busyRef.current = true;
    setBusyLabel("Updating slide order…");
    setFeedback(null);
    try {
      const nextList = [...slides];
      const [item] = nextList.splice(index, 1);
      nextList.splice(target, 0, item);
      await persistSlides(nextList, "Hero slide order updated on the live homepage.");
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Could not reorder hero slides.",
      });
    } finally {
      busyRef.current = false;
      setBusyLabel(null);
    }
  }

  async function handleRemove(index: number) {
    if (busyRef.current || slides.length <= 1) return;
    busyRef.current = true;
    setBusyLabel("Removing slide…");
    setFeedback(null);
    try {
      const nextList = slides.filter((_, i) => i !== index);
      await persistSlides(
        nextList,
        `Slide ${index + 1} removed — ${nextList.length} photo${nextList.length === 1 ? "" : "s"} active in the hero slideshow.`,
      );
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Could not remove slide.",
      });
    } finally {
      busyRef.current = false;
      setBusyLabel(null);
    }
  }

  async function handleResetDefaults() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyLabel("Restoring original 4 hero photos…");
    setFeedback(null);
    try {
      await persistSlides([]);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Could not reset hero photos.",
      });
    } finally {
      busyRef.current = false;
      setBusyLabel(null);
    }
  }

  const busy = busyLabel !== null;

  return (
    <section className="card mt-6 p-6">
      {/* Hidden native computer file pickers */}
      <input
        ref={addInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleAddUploads(e.target.files);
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
          if (f && idx !== null) void handleReplaceUpload(f, idx);
        }}
      />

      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent" strokeWidth={1.7} aria-hidden />
            <p className="eyebrow text-accent">Hero section slideshow</p>
          </div>
          <h2 className="display mt-1 text-2xl text-ink">Hero pictures</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">
            Upload, replace, or reorder the pictures shown in the homepage hero. Pictures upload
            directly to ImageKit and save automatically — the 10 slow cinematic vanishing
            transitions and solid black side framing stay in place automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => addInputRef.current?.click()}
            className="btn btn-primary btn-sm"
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />
            {busy ? "Working…" : "Upload Hero Pictures"}
          </button>

          {isCustom ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleResetDefaults()}
              className="btn btn-secondary btn-sm"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
              Reset defaults
            </button>
          ) : null}

          <Link
            href="/"
            target="_blank"
            rel="noreferrer"
            className="btn btn-ghost btn-sm border border-line"
          >
            View live hero
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden />
          </Link>
        </div>
      </div>

      {/* Live Upload / Save Progress */}
      {busy ? (
        <div className="mt-4 space-y-1.5" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              {busyLabel}
            </span>
            {progress > 0 ? <span className="font-mono text-[0.7rem]">{progress}%</span> : null}
          </div>
          {progress > 0 ? (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
              <div
                className="h-full bg-accent transition-all duration-200"
                style={{ width: `${progress}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Success / Error Notification */}
      {feedback ? (
        <div
          role={feedback.ok ? "status" : "alert"}
          className={`mt-4 rounded-xl border px-4 py-3 text-xs ${
            feedback.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-700"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Ordered Hero Slides Preview Grid (pure #000000 backdrop matching live hero) */}
      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {slides.map((src, index) => {
          const isImageKit = src.startsWith("https://ik.imagekit.io/");
          return (
            <div
              key={`${src}-${index}`}
              className="flex flex-col overflow-hidden rounded-xl border border-line bg-paper"
            >
              <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-[#000000]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt={`Hero slide ${index + 1}`}
                  className="h-full w-full object-contain object-center"
                />
                <span className="absolute left-2.5 top-2.5 rounded-full bg-black/75 px-2.5 py-0.5 text-[0.65rem] font-medium tracking-wider text-white">
                  Slide {index + 1}
                </span>
                <span className="absolute right-2.5 top-2.5 rounded-full bg-white/90 px-2 py-0.5 text-[0.6rem] font-medium text-ink">
                  {isImageKit ? "ImageKit" : "Original"}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy || index === 0}
                    onClick={() => void handleMove(index, -1)}
                    aria-label={`Move slide ${index + 1} earlier`}
                    title="Move earlier"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-line text-ink-soft transition hover:border-ink hover:text-ink disabled:opacity-35"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
                  </button>
                  <button
                    type="button"
                    disabled={busy || index === slides.length - 1}
                    onClick={() => void handleMove(index, 1)}
                    aria-label={`Move slide ${index + 1} later`}
                    title="Move later"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-line text-ink-soft transition hover:border-ink hover:text-ink disabled:opacity-35"
                  >
                    <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.7} />
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      replaceIndexRef.current = index;
                      replaceInputRef.current?.click();
                    }}
                    className="inline-flex items-center gap-1 font-medium text-accent link-underline disabled:opacity-40"
                  >
                    <RefreshCw className="h-3 w-3" strokeWidth={1.7} aria-hidden />
                    Replace
                  </button>
                  {slides.length > 1 ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemove(index)}
                      aria-label={`Remove slide ${index + 1}`}
                      className="inline-flex items-center gap-1 text-red-600 link-underline disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.7} aria-hidden />
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-4 text-xs text-muted">
        {slides.length} active hero photo{slides.length === 1 ? "" : "s"} ·{" "}
        {slides.length >= 2
          ? "10-effect slow vanishing transitions active (8s display · 4.2s transition · no consecutive repeats)."
          : "Upload at least 2 photos to activate the automatic 10-effect vanishing slideshow."}
      </p>
    </section>
  );
}
