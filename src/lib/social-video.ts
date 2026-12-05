/**
 * Pure, synchronous, zero-hang social & direct video link parser.
 *
 * Supports:
 * - YouTube (standard watch URLs, youtu.be, Shorts, live, embed)
 * - Facebook (watch, /videos/, /reel/, fb.watch)
 * - Instagram (Posts /p/, Reels /reel/, /reels/, /tv/)
 * - TikTok (standard /@user/video/<id>, m.tiktok.com/v/<id>, vm.tiktok.com, vt.tiktok.com)
 * - Vimeo (vimeo.com/<id>)
 * - Direct video files (ImageKit & https MP4, WebM, MOV, or local /uploads/videos/*)
 *
 * Never performs external network requests, so saving or previewing a link can
 * never hang the UI or block database writes.
 */

export type VideoPlatform =
  | "direct"
  | "youtube"
  | "facebook"
  | "instagram"
  | "tiktok"
  | "vimeo";

export type ParsedVideoLink = {
  platform: VideoPlatform;
  platformLabel: string;
  originalUrl: string;
  /** Safe iframe embed URL when supported, or null when link-card fallback should be shown. */
  embedUrl: string | null;
  /** Instant deterministic thumbnail (YouTube / ImageKit) without network fetches. */
  thumbnailUrl: string | null;
  /** Portrait (9:16) vs landscape (16:9) hint so previews & storefront keep natural framing. */
  isVertical: boolean;
  /** True when the URL is a directly playable HTML5 <video> stream (MP4/WebM/MOV). */
  isDirectVideo: boolean;
};

const DIRECT_VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(www\.)?(youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com|tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com|vimeo\.com)\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function deriveImageKitVideoPoster(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "ik.imagekit.io") return null;
    if (!DIRECT_VIDEO_EXT_RE.test(parsed.pathname)) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${cleanPath}/ik-thumbnail.jpg?tr=so-1`;
  } catch {
    return null;
  }
}

export function parseVideoLink(rawUrl: string): ParsedVideoLink | null {
  const normalized = normalizeInputUrl(rawUrl);
  if (!normalized || /[\r\n\0]/.test(normalized)) return null;

  // Relative direct video path (backward compatibility for existing local videos)
  if (normalized.startsWith("/")) {
    if (!DIRECT_VIDEO_EXT_RE.test(normalized)) return null;
    return {
      platform: "direct",
      platformLabel: "Direct Video",
      originalUrl: normalized,
      embedUrl: null,
      thumbnailUrl: null,
      isVertical: true,
      isDirectVideo: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = parsed.pathname;

  // 1. Direct video file URL (ImageKit video or any https MP4/WebM/MOV)
  if (DIRECT_VIDEO_EXT_RE.test(pathname)) {
    return {
      platform: "direct",
      platformLabel: host === "ik.imagekit.io" ? "ImageKit Video" : "Direct Video",
      originalUrl: parsed.href,
      embedUrl: null,
      thumbnailUrl: deriveImageKitVideoPoster(parsed.href),
      isVertical: true,
      isDirectVideo: true,
    };
  }

  // 2. YouTube (standard watch, youtu.be, Shorts, live, embed)
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtu.be" ||
    host === "youtube-nocookie.com"
  ) {
    let videoId = "";
    let isShort = false;

    if (host === "youtu.be") {
      videoId = pathname.split("/").filter(Boolean)[0] ?? "";
    } else if (pathname.startsWith("/shorts/")) {
      videoId = pathname.split("/")[2] ?? "";
      isShort = true;
    } else if (pathname.startsWith("/embed/") || pathname.startsWith("/live/")) {
      videoId = pathname.split("/")[2] ?? "";
    } else if (pathname === "/watch") {
      videoId = parsed.searchParams.get("v") ?? "";
    }

    if (/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return {
        platform: "youtube",
        platformLabel: isShort ? "YouTube Shorts" : "YouTube",
        originalUrl: parsed.href,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        isVertical: isShort,
        isDirectVideo: false,
      };
    }
    return null;
  }

  // 3. Facebook (videos, Reels, watch, fb.watch)
  if (
    host === "facebook.com" ||
    host === "m.facebook.com" ||
    host === "web.facebook.com" ||
    host === "fb.watch"
  ) {
    const isReel = /\/reel\//i.test(pathname);
    const isVideo =
      host === "fb.watch" ||
      isReel ||
      /\/videos?\//i.test(pathname) ||
      pathname === "/watch" ||
      pathname === "/watch/" ||
      Boolean(parsed.searchParams.get("v")) ||
      /\/share\/[rv]\//i.test(pathname);

    if (isVideo) {
      const canonical = parsed.href;
      return {
        platform: "facebook",
        platformLabel: isReel ? "Facebook Reel" : "Facebook Video",
        originalUrl: canonical,
        embedUrl: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(canonical)}&show_text=false&t=0`,
        thumbnailUrl: null,
        isVertical: isReel,
        isDirectVideo: false,
      };
    }
    return null;
  }

  // 4. Instagram (Posts /p/, Reels /reel/ /reels/, IGTV /tv/)
  if (host === "instagram.com" || host === "m.instagram.com") {
    const match = pathname.match(/^\/(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,30})/i);
    if (match) {
      const kind = match[1].toLowerCase();
      const code = match[2];
      const isReel = kind === "reel" || kind === "reels";
      const embedKind = isReel ? "reel" : kind;
      return {
        platform: "instagram",
        platformLabel: isReel ? "Instagram Reel" : "Instagram Post",
        originalUrl: `https://www.instagram.com/${embedKind}/${code}/`,
        embedUrl: `https://www.instagram.com/${embedKind}/${code}/embed/captioned/`,
        thumbnailUrl: null,
        isVertical: isReel,
        isDirectVideo: false,
      };
    }
    return null;
  }

  // 5. TikTok (standard /@user/video/<id>, /v/<id>, short vm.tiktok.com / vt.tiktok.com)
  if (
    host === "tiktok.com" ||
    host === "m.tiktok.com" ||
    host === "vm.tiktok.com" ||
    host === "vt.tiktok.com"
  ) {
    const idMatch = pathname.match(/\/(?:video|v)\/(\d{6,25})/i);
    if (idMatch) {
      const videoId = idMatch[1];
      return {
        platform: "tiktok",
        platformLabel: "TikTok",
        originalUrl: parsed.href,
        embedUrl: `https://www.tiktok.com/embed/v2/${videoId}`,
        thumbnailUrl: null,
        isVertical: true,
        isDirectVideo: false,
      };
    }
    // Short links (vm.tiktok.com/..., vt.tiktok.com/..., tiktok.com/t/...)
    if (
      host === "vm.tiktok.com" ||
      host === "vt.tiktok.com" ||
      /^\/t\/[A-Za-z0-9_-]+/i.test(pathname)
    ) {
      const segments = pathname.split("/").filter(Boolean);
      if (segments.length >= 1) {
        return {
          platform: "tiktok",
          platformLabel: "TikTok (Short Link)",
          originalUrl: parsed.href,
          embedUrl: null,
          thumbnailUrl: null,
          isVertical: true,
          isDirectVideo: false,
        };
      }
    }
    return null;
  }

  // 6. Vimeo
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const vMatch = pathname.match(/\/(?:video\/)?(\d{5,15})/);
    if (vMatch) {
      return {
        platform: "vimeo",
        platformLabel: "Vimeo",
        originalUrl: parsed.href,
        embedUrl: `https://player.vimeo.com/video/${vMatch[1]}`,
        thumbnailUrl: null,
        isVertical: false,
        isDirectVideo: false,
      };
    }
    return null;
  }

  return null;
}

export function isSupportedVideoUrl(rawUrl: string): boolean {
  return parseVideoLink(rawUrl) !== null;
}
