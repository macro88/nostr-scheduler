export type UploadedMedia = {
  url: string;
  contentType: string;
  bytes: number;
};

function extensionFor(type: string): string {
  if (type.includes("png")) return "png";
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  if (type.includes("mp4")) return "mp4";
  if (type.includes("webm")) return "webm";
  return "bin";
}

export function mediaUploadUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.NOSTR_SCHEDULER_MEDIA_UPLOAD ?? "").trim();
}

export function mediaUploadConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(mediaUploadUrl(env));
}

export async function uploadMediaFile(args: {
  bytes: Uint8Array;
  contentType: string;
  filename: string;
  uploadUrl?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<UploadedMedia> {
  const uploadUrl = (args.uploadUrl ?? mediaUploadUrl(args.env)).trim();
  if (!uploadUrl) {
    throw new Error("Set NOSTR_SCHEDULER_MEDIA_UPLOAD to a public media host, or paste an https image or video URL.");
  }
  const form = new FormData();
  form.append(
    "file[]",
    new Blob([Buffer.from(args.bytes)], { type: args.contentType }),
    args.filename || `upload.${extensionFor(args.contentType)}`,
  );
  const response = await fetch(uploadUrl, { method: "POST", body: form });
  if (!response.ok) throw new Error(`media upload failed (${response.status})`);
  const body = (await response.json()) as {
    data?: { url?: string } | Array<{ url?: string }>;
    url?: string;
    nip94?: Array<{ tags?: string[][] }>;
  };
  const fromList = Array.isArray(body.data) ? body.data[0]?.url : body.data?.url;
  const fromNip = body.nip94?.[0]?.tags?.find((tag) => tag[0] === "url")?.[1];
  const url = body.url ?? fromList ?? fromNip;
  if (!url || !/^https:\/\//i.test(url)) throw new Error("media host did not return a public https URL");
  return { url, contentType: args.contentType, bytes: args.bytes.byteLength };
}
