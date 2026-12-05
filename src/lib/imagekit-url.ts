/**
 * Pure client/server helpers for ImageKit delivery URLs.
 * Keeps existing local `/catalogue/...` and external URLs completely untouched.
 */

export function isImageKitUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === "ik.imagekit.io";
  } catch {
    return false;
  }
}

/**
 * Applies gentle ImageKit auto-format & auto-quality delivery parameters
 * without altering or distorting original aspect ratios.
 */
export function optimizeImageKitImageUrl(
  url: string,
  options?: { width?: number },
): string {
  if (!isImageKitUrl(url)) return url;
  try {
    const parsed = new URL(url);
    if (/\.(mp4|webm|mov|m4v)$/i.test(parsed.pathname)) return url;
    if (parsed.searchParams.has("tr")) return url;
    const parts = ["f-auto", "q-auto"];
    if (options?.width && options.width > 0) {
      parts.push(`w-${Math.round(options.width)}`, "c-at_max");
    }
    parsed.searchParams.set("tr", parts.join(","));
    return parsed.href;
  } catch {
    return url;
  }
}
