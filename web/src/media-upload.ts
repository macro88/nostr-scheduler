import { classifyMediaUrl } from "./media";

export const uploadNotConfigured = "Upload is not configured. Paste an https image or video URL.";
export const uploadFailedSentence = "The upload did not go through. Paste an https URL.";

const chooseFileSentence = "Choose an image or a video.";
const tooLargeSentence = "That file is larger than 40 MB.";
const hostSentence = "The media host did not return a public link. Paste an https URL.";

export type MediaUploadRead =
  | { ok: true; url: string; kind: "image" | "video" }
  | { ok: false; sentence: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function readUploadConfig(body: unknown): boolean | null {
  if (!body || typeof body !== "object" || !("uploadConfigured" in body)) return null;
  const value = (body as { uploadConfigured: unknown }).uploadConfigured;
  return typeof value === "boolean" ? value : null;
}

function mediaKind(contentType: string, url: string): "image" | "video" {
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("image/")) return "image";
  return classifyMediaUrl(url) === "video" ? "video" : "image";
}

function failureSentence(error: string): string {
  const lower = error.toLowerCase();
  if (lower.includes("nostr_scheduler_media_upload") || lower.includes("not configured") || lower.includes("public media host")) {
    return uploadNotConfigured;
  }
  if (lower.includes("only image or video") || lower.includes("file is required")) return chooseFileSentence;
  if (lower.includes("40mb") || /\b40\s*mb\b/.test(lower)) return tooLargeSentence;
  if (lower.includes("public https") || lower.includes("did not return")) return hostSentence;
  return uploadFailedSentence;
}

export function readMediaUpload(status: number, body: unknown): MediaUploadRead {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const url = text(record.url);
  const contentType = text(record.contentType);
  if (status >= 200 && status < 300 && url) {
    if (!/^https:\/\//i.test(url)) return { ok: false, sentence: hostSentence };
    return { ok: true, url, kind: mediaKind(contentType, url) };
  }
  return { ok: false, sentence: failureSentence(text(record.error)) };
}
