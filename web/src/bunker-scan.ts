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

type QrHit = { readonly rawValue: string };

type QrDetector = {
  detect(source: ImageBitmapSource): Promise<readonly QrHit[]>;
};

function qrDetector(): QrDetector | null {
  const Ctor = (globalThis as { BarcodeDetector?: new (options: { formats: string[] }) => QrDetector }).BarcodeDetector;
  if (!Ctor) return null;
  return new Ctor({ formats: ["qr_code"] });
}

export async function payloadFromQrImage(source: ImageBitmapSource): Promise<string | null> {
  const detector = qrDetector();
  if (!detector) throw new Error("This browser cannot read QR codes. Paste the bunker link instead.");
  const codes = await detector.detect(source);
  const raw = codes[0]?.rawValue.trim() ?? "";
  return raw || null;
}

export function canReadQr(): boolean {
  return qrDetector() !== null;
}
