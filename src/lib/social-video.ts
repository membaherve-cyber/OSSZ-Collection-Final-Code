/**
 * Social video link validation and platform detection — pure, synchronous, no
 * external network calls. Saving never depends on any external check.
 */

export type SocialPlatform = "YouTube" | "Facebook" | "Instagram" | "TikTok" | "other";

const PATTERNS: Array<{ platform: SocialPlatform; kind: "video" | "short"; regex: RegExp }> = [
  { platform: "YouTube", kind: "video", regex: /^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?[^#]*(?:v=)?([A-Za-z0-9_-]{11})/ },
  { platform: "YouTube", kind: "short", regex: /^https?:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/([A-Za-z0-9_-]{11})/ },
  { platform: "YouTube", kind: "video", regex: /^https?:\/\/(?:www\.|m\.)?youtu\.be\/([A-Za-z0-9_-]{11})/ },
  { platform: "YouTube", kind: "video", regex: /^https?:\/\/music\.youtube\.com\/watch\?[^#]*(?:v=)?([A-Za-z0-9_-]{11})/ },
  { platform: "Facebook", kind: "video", regex: /^https?:\/\/(?:www\.|m\.)?facebook\.com\/(?:watch\/|videos\/|video\/|story\.php\/|share\/)/ },
  { platform: "Facebook", kind: "short", regex: /^https?:\/\/(?:www\.|m\.)?facebook\.com\/(?:reels?|reel|reels\/)(?:\d+|videos\/)/i },
  { platform: "Instagram", kind: "video", regex: /^https?:\/\/(?:www\.)?instagram\.com\/(?:p|tv|reels?)\/([A-Za-z0-9_-]{4,})/i },
  { platform: "Instagram", kind: "short", regex: /^https?:\/\/(?:www\.)?instagram\.com\/reels?\/([A-Za-z0-9_-]{4,})/i },
  { platform: "TikTok", kind: "video", regex: /^https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.-]+\/(?:video|photo|p)\/[0-9]+/i },
  { platform: "TikTok", kind: "short", regex: /^https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.-]+\/(?:video|photo|p)\/[0-9]+/i },
  { platform: "TikTok", kind: "short", regex: /^https?:\/\/(?:www\.)?tiktok\.com\/t\/([A-Za-z0-9_-]+)/i },
];

export type SocialVideoMatch = {
  platform: SocialPlatform;
  kind: "video" | "short";
  valid: boolean;
  normalizedUrl: string;
};

/**
 * Validates a pasted URL. Returns platform + kind, or `valid: false`.
 * Never fetches anything.
 */
export function detectSocialVideo(url: string): SocialVideoMatch {
  const trimmed = url.trim();
  if (!trimmed) {
    return { platform: "other", kind: "video", valid: false, normalizedUrl: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { platform: "other", kind: "video", valid: false, normalizedUrl: trimmed };
    }
  } catch {
    return { platform: "other", kind: "video", valid: false, normalizedUrl: trimmed };
  }
  for (const p of PATTERNS) {
    const m = trimmed.match(p.regex);
    if (m) {
      return { platform: p.platform, kind: p.kind, valid: true, normalizedUrl: trimmed };
    }
  }
  // Other platforms (e.g. direct video URLs shared from cloud storage) still pass
  // through so existing social or generic links never break.
  const urlLower = trimmed.toLowerCase();
  if (/\.(mp4|mov|webm|m4v|avi|mkv)(\?|$|#)/.test(urlLower)) {
    return { platform: "other", kind: "video", valid: true, normalizedUrl: trimmed };
  }
  return { platform: "other", kind: "video", valid: false, normalizedUrl: trimmed };
}
