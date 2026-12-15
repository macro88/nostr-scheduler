import { useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "@macro88/ui";
import { classifyMediaUrl, type MediaRef } from "./media";
import { readMediaUpload, readUploadConfig, uploadFailedSentence, uploadNotConfigured } from "./media-upload";
import "./theme/attach.css";

const nativePopover = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

type MediaAttachProps = {
  media: readonly MediaRef[];
  onAttach: (item: MediaRef) => void;
  onRemove: (url: string) => void;
};

export function MediaAttach({ media, onAttach, onRemove }: MediaAttachProps) {
  const reactId = useId().replace(/:/g, "");
  const panelId = `attach-panel-${reactId}`;
  const titleId = `attach-title-${reactId}`;
  const errorId = `attach-error-${reactId}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/media/config")
      .then((response) => response.json())
      .then((body: unknown) => {
        if (cancel) return;
        const next = readUploadConfig(body);
        setConfigured(next);
        if (next === false) setNotice(uploadNotConfigured);
      })
      .catch(() => {
        if (!cancel) setConfigured(null);
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (nativePopover || !attachOpen) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    focusUrl();
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setAttachOpen(false);
      trigger?.focus();
    }
    function onPointer(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panel?.contains(target) || trigger?.contains(target)) return;
      setAttachOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [attachOpen]);

  function focusUrl() {
    const field = panelRef.current?.querySelector("[data-testid=media-url]");
    if (field instanceof HTMLInputElement) field.focus();
  }

  function showPanel() {
    if (!nativePopover) {
      setAttachOpen(true);
      return;
    }
    const panel = panelRef.current;
    if (!panel || panel.matches(":popover-open")) return;
    panel.showPopover();
  }

  function addUrl() {
    const next = url.trim();
    if (!next) return;
    if (!/^https:\/\//i.test(next)) {
      setNotice("Media must be an https URL.");
      showPanel();
      return;
    }
    const kind = classifyMediaUrl(next);
    if (kind === "link") {
      setNotice("That URL does not look like an image or video.");
      showPanel();
      return;
    }
    onAttach({ url: next, kind });
    setUrl("");
    setNotice(null);
  }

  function onUploadClick() {
    if (configured === false) {
      setNotice(uploadNotConfigured);
      showPanel();
      return;
    }
    fileInput.current?.click();
  }

  async function onPickFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setNotice(null);
    showPanel();
    try {
      const tokenResponse = await fetch("/api/session");
      const session = (await tokenResponse.json()) as { token?: string };
      if (!tokenResponse.ok || !session.token) {
        setNotice(uploadFailedSentence);
        showPanel();
        return;
      }
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/media", {
        method: "POST",
        headers: { "x-csrf-token": session.token },
        body,
      });
      let payload: unknown = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      const result = readMediaUpload(response.status, payload);
      if (!result.ok) {
        setNotice(result.sentence);
        showPanel();
        return;
      }
      onAttach({ url: result.url, kind: result.kind });
      setUrl("");
      setNotice(null);
    } catch {
      setNotice(uploadFailedSentence);
      showPanel();
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  return (
    <div className="attach">
      <button
        ref={triggerRef}
        type="button"
        className="attach-trigger"
        data-testid="media-attach"
        data-tour="compose-media"
        popoverTarget={nativePopover ? panelId : undefined}
        aria-expanded={nativePopover ? undefined : attachOpen}
        onClick={nativePopover ? undefined : () => setAttachOpen((open) => !open)}
      >
        Add image or video
      </button>
      <dialog
        ref={panelRef}
        id={panelId}
        className="attach-panel"
        data-testid="media-attach-panel"
        data-fallback={nativePopover ? undefined : "true"}
        popover={nativePopover ? "auto" : undefined}
        open={nativePopover ? undefined : attachOpen}
        aria-labelledby={titleId}
        aria-describedby={notice ? errorId : undefined}
        aria-busy={busy || undefined}
        onToggle={(event) => {
          if (event.newState === "open") focusUrl();
        }}
      >
        <div className="attach-head">
          <h2 id={titleId} className="attach-title">
            Add image or video
          </h2>
          <button
            type="button"
            className="attach-close"
            popoverTarget={nativePopover ? panelId : undefined}
            popoverTargetAction={nativePopover ? "hide" : undefined}
            onClick={() => {
              if (!nativePopover) setAttachOpen(false);
              triggerRef.current?.focus();
            }}
          >
            Close
          </button>
        </div>
        {notice ? (
          <p id={errorId} className="error attach-error" role="alert" data-testid="media-upload-error">
            {notice}
          </p>
        ) : null}
        <div className="attach-row">
          <div className="attach-url">
            <Input
              className="mono"
              label="Image or video URL"
              data-testid="media-url"
              placeholder="https://"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>
          <Button type="button" variant="outline" size="sm" data-testid="media-add-url" onClick={addUrl} disabled={!url.trim()}>
            Add
          </Button>
          <Button type="button" variant="outline" size="sm" data-testid="media-pick" onClick={onUploadClick} disabled={busy}>
            {busy ? "Uploading…" : "Upload"}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*,video/*"
            hidden
            data-testid="media-file"
            onChange={(event) => void onPickFile(event.target.files?.[0])}
          />
        </div>
      </dialog>
      {media.length > 0 ? (
        <ul className="media-chip-list">
          {media.map((item) => (
            <li key={item.url}>
              <button type="button" className="media-chip" data-testid="media-chip" onClick={() => onRemove(item.url)}>
                Remove {item.kind}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
