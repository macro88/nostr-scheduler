import jsQrDecode from "jsqr";

const jsQR = jsQrDecode as unknown as (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { readonly data: string } | null;

const bunkerQr = /bunker:\/\/([0-9a-fA-F]{64})\/?\?(\S*)/i;

export function bunkerUriFromScan(raw: string): string {
  const compact = raw.trim().replace(/\s+/g, "");
  if (/nostrconnect:/i.test(compact)) {
    throw new Error("That QR is for Amber to scan. Open Amber's bunker QR instead.");
  }
  const match = bunkerQr.exec(compact);
  const pubkey = match?.[1];
  const query = match?.[2];
  if (!pubkey || !query || !/(?:^|&)relay=/.test(query)) {
    throw new Error("That QR is not a bunker link.");
  }
  return `bunker://${pubkey.toLowerCase()}?${query.replace(/[),.;]+$/, "")}`;
}

async function qrImageData(source: ImageBitmapSource): Promise<ImageData | null> {
  const owned = !(source instanceof ImageBitmap);
  const bitmap = owned ? await createImageBitmap(source) : source;
  try {
    if (!bitmap.width || !bitmap.height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("This browser cannot read QR codes. Paste the bunker link instead.");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    if (owned) bitmap.close();
  }
}

export async function payloadFromQrImage(source: ImageBitmapSource): Promise<string | null> {
  const image = await qrImageData(source);
  if (!image) return null;
  const code = jsQR(image.data, image.width, image.height);
  const raw = code?.data.trim() ?? "";
  return raw || null;
}
