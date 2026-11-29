const urlRe = /https?:\/\/[^\s<>"']+/gi;

const imageExt = /\.(avif|bmp|gif|jpe?g|png|svg|webp)(\?|#|$)/i;
const videoExt = /\.(m4v|mov|mp4|webm)(\?|#|$)/i;

export type MediaKind = "image" | "video" | "link";

export type MediaRef = {
  url: string;
  kind: MediaKind;
};

export function classifyMediaUrl(url: string): MediaKind {
  if (imageExt.test(url) || /\/image\//i.test(url)) return "image";
  if (videoExt.test(url) || /\/video\//i.test(url)) return "video";
  return "link";
}

export function mediaFromText(text: string): MediaRef[] {
  const found = text.match(urlRe) ?? [];
  const seen = new Set<string>();
  const out: MediaRef[] = [];
  for (const raw of found) {
    const url = raw.replace(/[),.;!?]+$/g, "");
    if (seen.has(url)) continue;
    seen.add(url);
    const kind = classifyMediaUrl(url);
    if (kind === "link") continue;
    out.push({ url, kind });
  }
  return out;
}

export function appendMediaUrls(content: string, urls: readonly string[]): string {
  const existing = new Set((content.match(urlRe) ?? []).map((value) => value.replace(/[),.;!?]+$/g, "")));
  const extra = urls.filter((url) => url && !existing.has(url));
  if (extra.length === 0) return content;
  const body = content.trimEnd();
  return body ? `${body}\n\n${extra.join("\n")}` : extra.join("\n");
}

export function textWithoutMediaUrls(text: string, media: readonly MediaRef[]): string {
  if (media.length === 0) return text;
  let next = text;
  for (const item of media) {
    next = next.split(item.url).join("");
  }
  return next.replace(/\n{3,}/g, "\n\n").trim();
}
