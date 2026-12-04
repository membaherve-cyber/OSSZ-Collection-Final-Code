/**
 * Binary magic-byte inspection for uploaded media files and URL/CSV safety helpers.
 * Never trust client-supplied MIME types or filename extensions alone.
 */

export type DetectedImage = { ext: ".jpg" | ".png" | ".webp" | ".gif" | ".avif"; mime: string };
export type DetectedVideo = { ext: ".mp4" | ".mov" | ".webm" | ".avi" | ".mkv"; mime: string };

/** Detects safe raster image formats strictly from leading magic bytes (rejects SVG/HTML/JS). */
export function detectImageType(buf: Buffer): DetectedImage | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: ".png", mime: "image/png" };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: ".webp", mime: "image/webp" };
  }
  // GIF: GIF87a or GIF89a
  const gif = buf.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") {
    return { ext: ".gif", mime: "image/gif" };
  }
  // AVIF: ....ftypavif / ftypavis
  if (buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("ascii");
    if (brand === "avif" || brand === "avis") {
      return { ext: ".avif", mime: "image/avif" };
    }
  }
  return null;
}

/** Detects standard web video containers from leading magic bytes. */
export function detectVideoType(buf: Buffer): DetectedVideo | null {
  if (buf.length < 12) return null;

  // ISO BMFF (MP4 / M4V / MOV): ....ftyp<brand>
  if (buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("ascii");
    if (brand === "avif" || brand === "avis") return null;
    if (brand === "qt  ") return { ext: ".mov", mime: "video/quicktime" };
    return { ext: ".mp4", mime: "video/mp4" };
  }
  // EBML (WebM / MKV): 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const head = buf.subarray(0, Math.min(buf.length, 64)).toString("latin1").toLowerCase();
    if (head.includes("webm")) return { ext: ".webm", mime: "video/webm" };
    return { ext: ".mkv", mime: "video/x-matroska" };
  }
  // AVI: RIFF....AVI 
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "AVI "
  ) {
    return { ext: ".avi", mime: "video/x-msvideo" };
  }
  return null;
}

/** Returns true for http(s) URLs only (blocks javascript:, data:, vbscript:, file:). */
export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** Allows relative site paths (`/catalogue/...`) or safe http(s) URLs; rejects `//evil` & `javascript:`. */
export function isSafeMediaOrLinkUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return !/[\r\n\0]/.test(trimmed);
  }
  return isSafeHttpUrl(trimmed);
}

/**
 * Escapes a single CSV field and neutralizes spreadsheet formula injection
 * (cells starting with `=`, `+`, `-`, `@`, tab, or carriage return).
 */
export function csvCell(value: string | number | null | undefined): string {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/** Serializes JSON-LD safely so `</script>` cannot break out of inline script tags. */
export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
