import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@macro88/ui";
import { bunkerUriFromScan, canReadQr, payloadFromQrImage } from "./bunker-scan";

export function BunkerQrScan({
  onUri,
  onError,
  disabled,
}: {
  onUri: (uri: string) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [live, setLive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number>(0);

  function stop() {
    window.clearTimeout(timerRef.current);
    timerRef.current = 0;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const video = videoRef.current;
    if (video) video.srcObject = null;
    setLive(false);
  }

  useEffect(() => stop, []);

  function apply(raw: string) {
    try {
      onUri(bunkerUriFromScan(raw));
    } catch (error) {
      onError(error instanceof Error ? error.message : "That QR is not a bunker link.");
    }
  }

  async function readFile(file: File) {
    const bitmap = await createImageBitmap(file);
    try {
      const raw = await payloadFromQrImage(bitmap);
      if (!raw) {
        onError("No QR code in that image.");
        return;
      }
      apply(raw);
    } finally {
      bitmap.close();
    }
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      await readFile(file);
    } catch (error) {
      onError(error instanceof Error ? error.message : "No QR code in that image.");
    }
  }

  useEffect(() => {
    if (!live) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    let cancelled = false;
    const loop = async () => {
      if (cancelled || !videoRef.current) return;
      try {
        const raw = await payloadFromQrImage(video);
        if (cancelled) return;
        if (!raw) {
          timerRef.current = window.setTimeout(() => void loop(), 200);
          return;
        }
        stop();
        apply(raw);
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : "";
        if (message.includes("cannot read QR codes")) {
          stop();
          onError(message);
          return;
        }
        timerRef.current = window.setTimeout(() => void loop(), 200);
      }
    };
    void video.play().then(() => {
      if (!cancelled) void loop();
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timerRef.current);
    };
  }, [live]);

  async function startCamera() {
    if (!canReadQr()) {
      onError("This browser cannot read QR codes. Paste the bunker link instead.");
      return;
    }
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      setLive(true);
    } catch {
      fileRef.current?.click();
    }
  }

  return (
    <div className="bunker-scan">
      {live ? (
        <>
          <video ref={videoRef} className="bunker-qr-preview" autoPlay playsInline muted aria-label="Camera for Amber QR" />
          <p className="field-note">Point this camera at the QR in Amber.</p>
          <Button type="button" variant="ghost" data-testid="cancel-bunker-qr" onClick={stop}>
            Cancel
          </Button>
        </>
      ) : (
        <div className="pair-row">
          <Button type="button" variant="outline" data-testid="scan-bunker-qr" onClick={() => void startCamera()} disabled={disabled}>
            Scan Amber QR
          </Button>
          <Button type="button" variant="ghost" data-testid="bunker-qr-photo" onClick={() => fileRef.current?.click()} disabled={disabled}>
            Use a photo
          </Button>
        </div>
      )}
      <input
        ref={fileRef}
        className="sr"
        type="file"
        accept="image/*"
        data-testid="bunker-qr-file"
        aria-label="Use a photo of the Amber QR"
        onChange={(event) => void onFile(event)}
      />
    </div>
  );
}
