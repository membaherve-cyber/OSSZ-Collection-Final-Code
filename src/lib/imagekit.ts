/**
 * Server-side ImageKit helper.
 *
 * The private API key lives only in `.env` and is used exclusively here — never
 * in browser code, API responses, or logs. Uploads go to a per-section folder
 * with a unique filename so existing media is never overwritten. The file is
 * uploaded directly from the server before anything is persisted to the
 * database; no copy of the file is kept on the host.
 */
import { randomBytes } from "node:crypto";

export const IMAGEKIT_FOLDERS = [
  "/ossz/products/",
  "/ossz/lookbook/",
  "/ossz/collections/",
  "/ossz/journal/",
  "/ossz/homepage-blocks/",
] as const;

export type ImageKitFolder = (typeof IMAGEKIT_FOLDERS)[number];

export function isImageKitFolder(raw: string): raw is ImageKitFolder {
  return (IMAGEKIT_FOLDERS as readonly string[]).includes(raw);
}

export type ImageKitUploadResult = {
  url: string;
  thumbnailUrl: string;
  fileId: string;
  name: string;
};

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`IMAGEKIT environment is not configured (${name} missing).`);
  }
  return v;
}

export function isImageKitConfigured(): boolean {
  return Boolean(process.env.IMAGEKIT_PUBLIC_KEY && process.env.IMAGEKIT_PRIVATE_KEY && process.env.IMAGEKIT_URL_ENDPOINT);
}

/** Unique filename derived from the real (validated) file name. */
export function uniqueMediaFileName(originalName: string, fallbackExt: string): string {
  const base = originalName
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "media";
  return `${base}-${randomBytes(8).toString("hex")}${fallbackExt}`;
}

/**
 * Upload a single file to ImageKit and return its delivery URL + file ID.
 * Throws on any failure — the caller decides how to surface it.
 */
export async function uploadToImageKit(input: {
  buffer: Buffer;
  fileName: string;
  folder: ImageKitFolder;
  mimeType: string;
}): Promise<ImageKitUploadResult> {
  const endpoint = requiredEnv("IMAGEKIT_URL_ENDPOINT").replace(/\/+$/, "");
  const privateKey = requiredEnv("IMAGEKIT_PRIVATE_KEY");
  const publicKey = requiredEnv("IMAGEKIT_PUBLIC_KEY");

  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(input.buffer)], { type: input.mimeType }),
    input.fileName,
  );
  form.append("fileName", input.fileName);
  form.append("folder", input.folder);
  form.append("useUniqueFileName", "false");

  const auth = Buffer.from(`${privateKey}:`).toString("base64");
  const url = `${endpoint}/api/v1/files/upload`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      // Public key is in the form — not used here; kept in env for the client-side URL builder.
    },
    body: form,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `ImageKit upload failed (${res.status}): ${detail.slice(0, 300) || res.statusText}`,
    );
  }

  const data = (await res.json()) as {
    url?: string;
    thumbnailUrl?: string;
    fileId?: string;
    fileName?: string;
  };
  if (!data?.url) {
    throw new Error("ImageKit upload returned no URL");
  }
  return {
    url: data.url,
    thumbnailUrl: data.thumbnailUrl ?? data.url,
    fileId: data.fileId ?? "",
    name: data.fileName ?? input.fileName,
  };
}

/** Convenience: public key used by the client to build display URLs. */
export function getImageKitPublicKey(): string {
  return requiredEnv("IMAGEKIT_PUBLIC_KEY");
}
