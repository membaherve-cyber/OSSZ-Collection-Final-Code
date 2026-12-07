"use client";

import {
  SESSION_HEADER_NAME,
  appendSessionParam,
  getFallbackSession,
} from "@/lib/session-bridge";

export type UploadFolder =
  | "products"
  | "lookbook"
  | "collections"
  | "journal"
  | "homepage-blocks"
  | "promotions";

export type UploadedMediaPayload = {
  ok: true;
  url: string;
  fileId: string;
  name: string;
  folder: string;
  mediaType: "image" | "video";
  posterUrl: string | null;
  size: number;
  storage: "imagekit";
};

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
export const VIDEO_ACCEPT = "video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Uploads an image or short video file directly to ImageKit through the
 * authenticated `/api/admin/upload-media` endpoint with live upload progress,
 * strict timeout protection, and cookie-blocked iframe session support.
 */
export function uploadMediaToImageKit(params: {
  file: File;
  folder: UploadFolder;
  kind: "image" | "video";
  onProgress?: (percent: number) => void;
}): Promise<UploadedMediaPayload> {
  const { file, folder, kind, onProgress } = params;

  const maxBytes = kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (file.size === 0) {
    return Promise.reject(new Error("The selected file is empty."));
  }
  if (file.size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return Promise.reject(
      new Error(
        `${kind === "video" ? "Video" : "Image"} is too large (${formatBytes(file.size)}). Maximum allowed is ${maxMb} MB.`,
      ),
    );
  }

  return new Promise<UploadedMediaPayload>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const fallbackTok = getFallbackSession();
    const endpoint = fallbackTok
      ? appendSessionParam("/api/admin/upload-media", fallbackTok)
      : "/api/admin/upload-media";

    xhr.open("POST", endpoint, true);
    xhr.withCredentials = true;
    xhr.timeout = kind === "video" ? 120_000 : 60_000;

    if (fallbackTok) {
      xhr.setRequestHeader(SESSION_HEADER_NAME, fallbackTok);
    }

    xhr.upload.onprogress = (ev) => {
      if (!onProgress) return;
      if (ev.lengthComputable && ev.total > 0) {
        // Cap at 95% while server finishes ImageKit transfer so users see finalization
        const pct = Math.min(95, Math.max(5, Math.round((ev.loaded / ev.total) * 95)));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      let data: Record<string, unknown> | null = null;
      try {
        data = JSON.parse(xhr.responseText) as Record<string, unknown>;
      } catch {
        data = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && data?.ok === true && typeof data.url === "string") {
        onProgress?.(100);
        resolve(data as unknown as UploadedMediaPayload);
        return;
      }

      const serverMsg =
        (typeof data?.error === "string" && data.error) ||
        (xhr.status === 413
          ? `File exceeds the server upload limit (max ${kind === "video" ? "50 MB" : "15 MB"}).`
          : xhr.status === 401 || xhr.status === 403
            ? "Your session expired. Please sign in again."
            : `Upload failed (HTTP ${xhr.status}). Please try again.`);
      reject(new Error(serverMsg));
    };

    xhr.onerror = () => {
      reject(new Error("Network error while uploading. Please check your connection and try again."));
    };

    xhr.ontimeout = () => {
      reject(new Error("Upload timed out. Please try a smaller file or check your connection."));
    };

    xhr.onabort = () => {
      reject(new Error("Upload was cancelled."));
    };

    const formData = new FormData();
    formData.append("file", file);
    formData.append("folder", folder);
    formData.append("kind", kind);

    onProgress?.(5);
    xhr.send(formData);
  });
}

/**
 * Discards a newly uploaded unsaved draft asset on ImageKit (server enforces
 * that referenced DB assets are never deleted).
 */
export function discardDraftImageKitUrl(url: string | null | undefined) {
  if (!url || !url.startsWith("https://ik.imagekit.io/")) return;
  void fetch("/api/admin/delete-media", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  }).catch(() => {});
}
