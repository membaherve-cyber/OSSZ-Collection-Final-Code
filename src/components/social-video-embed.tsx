"use client";

import { parseVideoLink } from "@/lib/social-video";

/**
 * Universal video player/preview supporting:
 * - Uploaded ImageKit / direct MP4, WebM, MOV videos (native HTML5 <video>)
 * - YouTube & YouTube Shorts
 * - Facebook Videos & Reels
 * - Instagram Posts & Reels
 * - TikTok standard videos & short links (vm.tiktok.com / vt.tiktok.com)
 * - Vimeo
 *
 * Strictly client-side, zero blocking external fetches, never hangs the page.
 */
export function SocialVideoEmbed({
  url,
  poster,
  title = "Video",
  compact = false,
  className = "",
}: {
  url: string;
  poster?: string | null;
  title?: string;
  compact?: boolean;
  className?: string;
}) {
  const parsed = parseVideoLink(url);
  if (!parsed) return null;

  if (parsed.isDirectVideo) {
    return (
      <div className={`relative overflow-hidden bg-black ${className}`}>
        <video
          src={parsed.originalUrl}
          poster={poster || parsed.thumbnailUrl || undefined}
          controls
          playsInline
          preload="metadata"
          className={`w-full object-contain bg-black ${compact ? "max-h-56" : "aspect-[3/4] max-h-[70vh]"}`}
        />
      </div>
    );
  }

  if (parsed.embedUrl) {
    return (
      <div className={`overflow-hidden border border-line bg-black ${className}`}>
        <div
          className="relative w-full"
          style={{
            aspectRatio: parsed.isVertical
              ? compact
                ? "9 / 12"
                : "9 / 14"
              : "16 / 9",
          }}
        >
          <iframe
            src={parsed.embedUrl}
            title={title || parsed.platformLabel}
            className="absolute inset-0 h-full w-full border-0"
            loading="lazy"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        <div className="flex items-center justify-between gap-2 bg-paper px-3 py-2 text-[0.7rem] text-ink-soft">
          <span className="font-medium uppercase tracking-[0.12em] text-accent">
            {parsed.platformLabel}
          </span>
          <a
            href={parsed.originalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="link-underline text-ink-soft hover:text-ink"
          >
            Open video ↗
          </a>
        </div>
      </div>
    );
  }

  // Short-link fallback (e.g. vm.tiktok.com / vt.tiktok.com) — instant, zero hang
  return (
    <div
      className={`flex flex-col items-center justify-center gap-3 border border-line bg-[#141312] p-6 text-center text-white ${className}`}
      style={{ minHeight: compact ? "160px" : "280px" }}
    >
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={poster}
          alt={title}
          className="max-h-36 w-auto rounded-sm object-cover opacity-90"
        />
      ) : null}
      <span className="rounded-full border border-white/25 px-3 py-1 text-[0.65rem] uppercase tracking-[0.18em] text-white/90">
        {parsed.platformLabel}
      </span>
      <p className="max-w-xs break-all text-xs text-white/70">{parsed.originalUrl}</p>
      <a
        href={parsed.originalUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="btn btn-sm bg-white text-ink hover:bg-accent hover:text-white"
      >
        Watch on {parsed.platform === "tiktok" ? "TikTok" : parsed.platformLabel} ↗
      </a>
    </div>
  );
}
