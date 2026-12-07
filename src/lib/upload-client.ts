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
  mimeType?: string;
  posterUrl: string | null;
  width?: number | null;
  height?: number | null;
  size: number;
  contentHash?: string;
  deduplicated?: boolean;
  verified?: boolean;
  tempDeleted?: boolean;
  storage: "imagekit" | "local";
};

export type UploadMediaError = Error & {
  retryId?: string;
  tempRetained?: boolean;
};

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
export const PROMO_IMAGE_ACCEPT =
  "image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif";
export const VIDEO_ACCEPT = "video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
export const PROMO_VIDEO_ACCEPT = "video/mp4,video/webm,.mp4,.webm";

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
      const err = new Error(serverMsg) as UploadMediaError;
      const meta = data as unknown as { retryId?: string; tempRetained?: boolean } | null;
      if (typeof meta?.retryId === "string" && meta.retryId) err.retryId = meta.retryId;
      if (meta?.tempRetained) err.tempRetained = true;
      reject(err);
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
 * Retries uploading a previously staged temporary promotional media file to ImageKit
 * after a transient upload/verification error (temp file was kept intact server-side).
 */
export async function retryPromoMediaUpload(retryId: string): Promise<UploadedMediaPayload> {
  const token = getFallbackSession();
  const basePath = "/api/admin/upload-media";
  const url = token ? appendSessionParam(basePath, token) : basePath;
  const headers: Record<string, string> = {};
  if (token) headers[SESSION_HEADER_NAME] = token;

  const formData = new FormData();
  formData.append("folder", "promotions");
  formData.append("retryId", retryId);

  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers,
    body: formData,
  });

  const data = (await res.json().catch(() => null)) as
    | (UploadedMediaPayload & { error?: string })
    | { ok?: false; error?: string; retryId?: string; tempRetained?: boolean }
    | null;

  if (res.ok && data?.ok && "url" in data && data.url) {
    return data as UploadedMediaPayload;
  }

  const err = new Error(
    (data && "error" in data && data.error) || `Retry failed (HTTP ${res.status}).`,
  ) as UploadMediaError;
  if (data && "retryId" in data && typeof data.retryId === "string") {
    err.retryId = data.retryId;
  }
  if (data && "tempRetained" in data && data.tempRetained) {
    err.tempRetained = true;
  }
  throw err;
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
