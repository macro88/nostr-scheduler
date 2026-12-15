import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Input } from "@macro88/ui";
import { api, signWithBrowser, type Item, type Nip46Info, type Profile } from "../api";
import { draftsOf, type DraftRow } from "../drafts";
import { appendMediaUrls, classifyMediaUrl, type MediaRef } from "../media";
import { NotePreview } from "../NotePreview";
import { formatQueueWhen, formatWhen, localZoneLabel } from "../format";
import { containsPrivateKey, pasteWarning } from "../../../src/domain/private-key.js";
import { humanError } from "../humanError";
import { shortNpub } from "../npub";
import { InlineError } from "../states";
import { notifyError, notifySuccess } from "../toasts";
import { flyScheduleChip } from "../theme/motion";
import { useHourHint } from "../hour-hint";
import { WhenField } from "../WhenField";

type Kind = "note" | "thread" | "reply";

type Segment = { id: string; text: string; finisher: boolean };

function newSegment(text = "", finisher = false): Segment {
  const id = globalThis.crypto?.randomUUID?.() ?? `part-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  return { id, text, finisher };
}

function onePart(): Segment[] {
  return [newSegment()];
}

const unknownCopy = "This schedule is not confirmed yet. Check the queue, then try again if the note is not there.";
const pendingCopy = "Signing…";

class ScheduleUnknown extends Error {
  constructor() {
    super("unconfirmed");
    this.name = "ScheduleUnknown";
  }
}

class ScheduleBusy extends Error {
  constructor() {
    super("busy");
    this.name = "ScheduleBusy";
  }
}

type Snapshot =
  | { type: "note"; content: string; proposedFireAt: number }
  | { type: "thread"; segments: { content: string; proposedFireAt: number }[] }
  | { type: "reply"; content: string; proposedFireAt: number; target: { eventId: string; rootId: string; pubkey: string; relayHint?: string }; parent?: { at: number; content: string } };

type ScheduleAttempt = {
  profileId: string;
  intentId: string;
  draftId: string | null;
  draft: Snapshot;
  revision: number;
};

type ReplyCarry = {
  target: { eventId: string; rootId: string; pubkey: string; relayHint?: string };
  parent?: { at: number; content: string };
};

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  if (left.type === "note" && right.type === "note") return left.content === right.content && left.proposedFireAt === right.proposedFireAt;
  if (left.type === "thread" && right.type === "thread") {
    return left.segments.length === right.segments.length && left.segments.every((segment, index) => segment.content === right.segments[index]?.content && segment.proposedFireAt === right.segments[index]?.proposedFireAt);
  }
  if (left.type === "reply" && right.type === "reply") {
    const sameParent = (left.parent === undefined && right.parent === undefined) || (left.parent !== undefined && right.parent !== undefined && left.parent.at === right.parent.at && left.parent.content === right.parent.content);
    return left.content === right.content && left.proposedFireAt === right.proposedFireAt && left.target.eventId === right.target.eventId && left.target.rootId === right.target.rootId && left.target.pubkey === right.target.pubkey && (left.target.relayHint ?? "") === (right.target.relayHint ?? "") && sameParent;
  }
  return false;
}

type StoredMatch = "scheduled" | "absent" | "unread" | "open" | "held";

function lostResponse(error: unknown): boolean {
  if (error instanceof ScheduleUnknown) return true;
  if (error instanceof TypeError || error instanceof SyntaxError) return true;
  if (!(error instanceof Error)) return false;
  return /failed to fetch|network|aborted|abort/i.test(error.message);
}

function intentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `sug_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function sameIntent(item: Item, attempt: ScheduleAttempt): boolean {
  if (item.id !== attempt.intentId || item.profileId !== attempt.profileId || !item.draft) return false;
  const draft = item.draft;
  if (draft.type === "note" && typeof draft.content === "string" && typeof draft.proposedFireAt === "number") {
    return sameSnapshot({ type: "note", content: draft.content, proposedFireAt: draft.proposedFireAt }, attempt.draft);
  }
  if (draft.type === "thread" && draft.segments) {
    return sameSnapshot({ type: "thread", segments: draft.segments }, attempt.draft);
  }
  if (draft.type === "reply" && typeof draft.content === "string" && typeof draft.proposedFireAt === "number" && draft.target) {
    return sameSnapshot({ type: "reply", content: draft.content, proposedFireAt: draft.proposedFireAt, target: draft.target, ...(draft.parent ? { parent: draft.parent } : {}) }, attempt.draft);
  }
  return false;
}

const scheduledStatus = new Set(["approved", "signed", "queued", "sent"]);

async function readIntent(attempt: ScheduleAttempt): Promise<StoredMatch> {
  try {
    const items = await api<Item[]>(`/api/items?profileId=${attempt.profileId}`);
    const item = items.find((entry) => entry.id === attempt.intentId);
    if (!item) return "absent";
    if (!sameIntent(item, attempt)) return "held";
    if (scheduledStatus.has(item.status)) return "scheduled";
    if (item.status === "draft") return "open";
    return "held";
  } catch {
    return "unread";
  }
}

function idAlreadyUsed(error: unknown): boolean {
  return error instanceof Error && /already used/i.test(error.message);
}

const repairCopy = "This note has not been signed. Repair this profile’s local setup to continue. Your text and chosen time stay here.";
const keepCopy = "Unsaved text is lost on reload. Save it to keep it in Queue.";
const signUrge = "Approved locally. Sign it to put it on the queue — unsigned notes cannot send.";

export function Composer({
  profile,
  onRepair,
  onViewQueue,
  headingId,
  active = true,
  tourStep,
}: {
  profile: Profile;
  onRepair?: () => void;
  onViewQueue?: () => void;
  headingId?: string;
  active?: boolean;
  tourStep?: string;
}) {
  const queryClient = useQueryClient();
  const editor = useRef<HTMLTextAreaElement>(null);
  const partRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const focusIndex = useRef<number | null>(null);
  const [kind, setKind] = useState<Kind>("note");
  useEffect(() => {
    if (tourStep === "image") setKind("note");
  }, [tourStep]);
  const [when, setWhen] = useState(() => Math.floor(Date.now() / 1000) + 60 * 60);
  const [note, setNote] = useState("");
  const [parts, setParts] = useState<Segment[]>(onePart);
  const [activePart, setActivePart] = useState(0);
  const [ref, setRef] = useState("");
  const [context, setContext] = useState("");
  const [reply, setReply] = useState("");
  const [formError, setFormError] = useState<unknown>(null);
  const [unconfirmed, setUnconfirmed] = useState<ScheduleAttempt | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [replyCarry, setReplyCarry] = useState<ReplyCarry | null>(null);
  const [media, setMedia] = useState<MediaRef[]>([]);
  const [mediaUrl, setMediaUrl] = useState("");
  const [mediaBusy, setMediaBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const scheduling = useRef(false);
  const draftsMarked = useRef(false);
  const revision = useRef(0);
  const noteNow = useRef(note);
  const whenNow = useRef(when);
  noteNow.current = note;
  whenNow.current = when;
  useEffect(() => {
    revision.current += 1;
    setDraftId(null);
    setReplyCarry(null);
  }, [profile.id]);
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 801px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 801px)");
    const onChange = () => setWide(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const queue = useQuery({
    queryKey: ["items", profile.id],
    queryFn: () => api<Item[]>(`/api/items?profileId=${profile.id}`),
  });
  const hint = useHourHint(profile.id, active);
  if (queue.isSuccess && !draftsMarked.current) {
    draftsMarked.current = true;
    performance.mark("drafts-data-ready");
  }
  useLayoutEffect(() => {
    if (!queue.isSuccess || performance.getEntriesByName("drafts-data-ready").length === 0) return;
    if (performance.getEntriesByName("drafts-list-paint").length > 0) return;
    performance.mark("drafts-painted");
    performance.measure("drafts-list-paint", "drafts-data-ready", "drafts-painted");
  }, [queue.isSuccess, queue.data]);
  const stored = (queue.data ?? []).filter((item) => ["draft", "suggestion", "approved", "signed", "queued", "sent", "failed", "missed"].includes(item.status));
  const drafts = draftsOf(stored, profile.id);
  const nip46 = useQuery({
    queryKey: ["nip46", profile.id],
    queryFn: () => api<Nip46Info>(`/api/nip46?profileId=${profile.id}`),
    enabled: profile.signer.kind === "nip46",
  });
  useLayoutEffect(() => {
    const node = editor.current;
    if (!node) return;
    node.style.height = "";
  }, [note, reply, parts, kind]);
  useLayoutEffect(() => {
    if (kind !== "thread" || tourStep === "thread" || tourStep === "image") return;
    const index = focusIndex.current;
    if (index == null) return;
    const node = partRefs.current[index];
    if (!node) return;
    focusIndex.current = null;
    node.focus();
    setActivePart(index);
    node.scrollIntoView({ block: "nearest" });
  }, [parts, kind, tourStep]);
  // Keep the 720×320 note and the Write a note heading while a tip is up, even if Thread is selected.
  const tipHoldsNote = tourStep === "thread" || tourStep === "image";
  const title = tipHoldsNote ? "Write a note" : kind === "thread" ? "Write a thread" : kind === "reply" ? "Write a reply" : "Write a note";
  const threadText = parts[Math.min(activePart, Math.max(parts.length - 1, 0))]?.text ?? "";
  const text = kind === "note" ? note : kind === "reply" ? reply : threadText;
  const texts = kind === "note" ? [note] : kind === "reply" ? [reply] : parts.map((part) => part.text);
  const mediaUrls = media.map((item) => item.url);
  const blocked = texts.some((value) => containsPrivateKey(value)) || mediaUrls.some((url) => containsPrivateKey(url));

  function withMedia(content: string): string {
    return appendMediaUrls(content, mediaUrls);
  }

  function currentDraft(): Snapshot {
    const fireAt = when;
    if (!Number.isFinite(fireAt) || fireAt <= Math.floor(Date.now() / 1000)) throw new Error("created_at in the past");
    if (fireAt > Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60) throw new Error("further ahead than the sign-ahead horizon");
    if (texts.some((value) => containsPrivateKey(value))) throw new Error(pasteWarning);
    if (kind === "note") return { type: "note", content: withMedia(note), proposedFireAt: fireAt };
    if (kind === "thread") {
      return {
        type: "thread",
        segments: parts.map((part, index) => ({
          content: index === 0 ? withMedia(part.text) : part.text,
          proposedFireAt: fireAt + index,
        })),
      };
    }
    const parsed = JSON.parse(contextTarget(context, ref)) as { eventId: string; rootId: string; pubkey: string; relayHint?: string };
    const carried = replyCarry && replyCarry.target.eventId === parsed.eventId ? replyCarry : null;
    return { type: "reply", content: withMedia(reply), proposedFireAt: fireAt, target: carried ? carried.target : parsed, ...(carried?.parent ? { parent: carried.parent } : {}) };
  }

  async function finishSigning(itemId: string): Promise<"signed" | "needs-sign"> {
    if (profile.signer.kind === "nip46") {
      if (!nip46.data?.paired) return "needs-sign";
      await api<{ count: number }>("/api/sign/nip46", { method: "POST", body: JSON.stringify({ profileId: profile.id }) });
      return "signed";
    }
    const host = window as Window & { nostr?: { signEvent?: (event: unknown) => Promise<unknown> } };
    if (host.nostr?.signEvent) {
      await signWithBrowser(profile.id, undefined, [itemId], profile.pubkey);
      return "signed";
    }
    return "needs-sign";
  }

  function showFormError(error: unknown): void {
    setFormError(error);
    if (humanError(error).field === "content") window.setTimeout(() => editor.current?.focus(), 0);
  }

  function clearFieldError(field: "content" | "when"): void {
    setFormError((current: unknown) => (current && humanError(current).field === field ? null : current));
  }

  const save = useMutation({
    mutationFn: async () => {
      if (scheduling.current) throw new ScheduleBusy();
      scheduling.current = true;
      let attempt: ScheduleAttempt | null = null;
      try {
        if (profile.criteriaState === "invalid") throw new Error(repairCopy);
        const draft = currentDraft();
        const reusable = unconfirmed && unconfirmed.profileId === profile.id && sameSnapshot(unconfirmed.draft, draft) ? unconfirmed : null;
        attempt = {
          profileId: profile.id,
          intentId: reusable?.intentId ?? draftId ?? intentId(),
          draftId: reusable?.draftId ?? draftId,
          draft,
          revision: revision.current,
        };
        let itemId = attempt.intentId;
        if (reusable) {
          const found = await readIntent(attempt);
          if (found === "scheduled") {
            const signed = (await finishSigning(attempt.intentId)) === "signed";
            return { id: attempt.intentId, attempt, signed };
          }
          if (found === "unread" || found === "held") {
            setUnconfirmed(attempt);
            throw new ScheduleUnknown();
          }
        }
        if (attempt.draftId) {
          await api(`/api/drafts`, { method: "POST", body: JSON.stringify({ profileId: profile.id, id: attempt.draftId, draft }) });
          const approved = await api<{ id: string }>(`/api/items/${attempt.draftId}/approve`, { method: "POST", body: "{}" });
          itemId = approved.id;
        } else {
          const created = await api<{ id: string }>("/api/compose", {
            method: "POST",
            body: JSON.stringify({ profileId: profile.id, id: attempt.intentId, draft }),
          });
          itemId = created.id || attempt.intentId;
          attempt = { ...attempt, intentId: itemId };
        }
        const signed = (await finishSigning(itemId)) === "signed";
        return { id: itemId, attempt, signed };
      } catch (error) {
        if (error instanceof ScheduleUnknown || error instanceof ScheduleBusy || !attempt) throw error;
        const found = await readIntent(attempt);
        if (found === "scheduled") {
          const signed = (await finishSigning(attempt.intentId)) === "signed";
          return { id: attempt.intentId, attempt, signed };
        }
        if (found === "held" || idAlreadyUsed(error) || lostResponse(error) || found === "unread" || found === "open") {
          setUnconfirmed(attempt);
          throw new ScheduleUnknown();
        }
        throw error;
      } finally {
        scheduling.current = false;
      }
    },
    onSuccess: (result) => {
      const attempt = result.attempt;
      setUnconfirmed((current) => (current && current.intentId === attempt.intentId ? null : current));
      let live: Snapshot | null = null;
      try {
        live = currentDraft();
      } catch {
        live = null;
      }
      const same = attempt.revision === revision.current && attempt.profileId === profile.id && live !== null && sameSnapshot(attempt.draft, live);
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      if (!same) return;
      const button = document.querySelector<HTMLElement>("[data-testid='save-draft']");
      if (button) flyScheduleChip(button, formatWhen(whenNow.current));
      setFormError(null);
      setDraftId(null);
      setReplyCarry(null);
      setMedia([]);
      setMediaUrl("");
      setNote("");
      setParts(onePart());
      setActivePart(0);
      setReply("");
      setContext("");
      setRef("");
      if (result.signed) {
        notifySuccess(`Scheduled locally for ${formatWhen(whenNow.current)}, ${localZoneLabel(whenNow.current)}.`);
      } else {
        notifySuccess(`Scheduled locally for ${formatWhen(whenNow.current)}, ${localZoneLabel(whenNow.current)}. ${signUrge}`);
      }
      window.setTimeout(() => editor.current?.focus(), 0);
    },
    onError: (error) => {
      if (error instanceof ScheduleBusy) return;
      if (error instanceof ScheduleUnknown) {
        setFormError(null);
        return;
      }
      setUnconfirmed(null);
      showFormError(error);
    },
  });
  const keep = useMutation({
    mutationFn: async () => {
      const draft = currentDraft();
      return api<{ id: string }>("/api/drafts", {
        method: "POST",
        body: JSON.stringify({ profileId: profile.id, draft, ...(draftId ? { id: draftId } : {}) }),
      });
    },
    onSuccess: (saved) => {
      setDraftId(saved.id);
      notifySuccess("Saved.");
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      editor.current?.focus();
    },
    onError: (error) => showFormError(error),
  });

  function blankEditor() {
    revision.current += 1;
    setDraftId(null);
    setReplyCarry(null);
    setKind("note");
    setNote("");
    setParts(onePart());
    setActivePart(0);
    setReply("");
    setRef("");
    setContext("");
    setMedia([]);
    setMediaUrl("");
    setFormError(null);
    setWhen(Math.floor(Date.now() / 1000) + 60 * 60);
    window.setTimeout(() => editor.current?.focus(), 0);
  }

  function addMediaUrl(raw: string) {
    const url = raw.trim();
    if (!url) return;
    if (!/^https:\/\//i.test(url)) {
      notifyError("Media must be an https URL.");
      return;
    }
    const kind = classifyMediaUrl(url);
    if (kind === "link") {
      notifyError("That URL does not look like an image or video.");
      return;
    }
    setMedia((current) => (current.some((item) => item.url === url) ? current : [...current, { url, kind }]));
    setMediaUrl("");
    revision.current += 1;
  }

  async function onPickFile(file: File | undefined) {
    if (!file) return;
    setMediaBusy(true);
    setFormError(null);
    try {
      const tokenResponse = await fetch("/api/session");
      const session = (await tokenResponse.json()) as { token: string };
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/media", {
        method: "POST",
        headers: { "x-csrf-token": session.token },
        body,
      });
      const payload = (await response.json()) as { url?: string; error?: string };
      if (!response.ok || !payload.url) throw new Error(payload.error ?? "media upload failed");
      addMediaUrl(payload.url);
    } catch (error) {
      showFormError(error);
    } finally {
      setMediaBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  function loadDraft(row: DraftRow) {
    const draft = row.draft;
    revision.current += 1;
    setUnconfirmed(null);
    setFormError(null);
    setDraftId(row.id);
    setReplyCarry(null);
    setRef("");
    setContext("");
    if (draft.type === "thread" && draft.segments && draft.segments.length > 0) {
      setKind("thread");
      setParts(draft.segments.map((segment) => newSegment(segment.content ?? "")));
      setActivePart(0);
      focusIndex.current = 0;
      const first = draft.segments[0]?.proposedFireAt;
      if (typeof first === "number") setWhen(first);
      setNote("");
      setReply("");
    } else if (draft.type === "reply") {
      setKind("reply");
      setReply(draft.content ?? "");
      if (typeof draft.proposedFireAt === "number") setWhen(draft.proposedFireAt);
      setNote("");
      setParts(onePart());
      setActivePart(0);
      if (draft.target) {
        setRef(draft.target.eventId);
        setContext(`${draft.target.eventId}\nby ${draft.target.pubkey}`);
        setReplyCarry({ target: draft.target, ...(draft.parent ? { parent: draft.parent } : {}) });
      }
    } else {
      setKind("note");
      setNote(draft.content ?? "");
      if (typeof draft.proposedFireAt === "number") setWhen(draft.proposedFireAt);
      setParts(onePart());
      setActivePart(0);
      setReply("");
    }
    window.setTimeout(() => editor.current?.focus(), 0);
  }

  function addPartBelow() {
    revision.current += 1;
    const index = Math.min(activePart, parts.length - 1);
    const at = parts[index]?.finisher ? index : index + 1;
    focusIndex.current = at;
    const next = [...parts];
    next.splice(at, 0, newSegment());
    setParts(next);
  }

  function addFinisher() {
    const existing = parts.findIndex((part) => part.finisher);
    if (existing !== -1) {
      partRefs.current[existing]?.focus();
      setActivePart(existing);
      return;
    }
    revision.current += 1;
    focusIndex.current = parts.length;
    setParts([...parts, newSegment("", true)]);
  }

  function removePart(index: number) {
    if (parts.length < 2) return;
    revision.current += 1;
    const next = parts.filter((_, itemIndex) => itemIndex !== index);
    focusIndex.current = Math.min(index, next.length - 1);
    setParts(next);
  }

  function shownDraft(): Snapshot | null {
    try {
      return currentDraft();
    } catch {
      return null;
    }
  }

  const liveDraft = shownDraft();
  const shownError = formError ? humanError(formError) : null;
  const contentInvalid = shownError?.field === "content";
  const contentDescribedBy = blocked ? "private-key-alert" : contentInvalid ? "compose-form-error" : undefined;
  const outcomeShowing = save.isPending || Boolean(formError) || Boolean(unconfirmed && liveDraft && unconfirmed.profileId === profile.id && sameSnapshot(unconfirmed.draft, liveDraft));
  const previewSource =
    kind === "note" ? ({ kind: "note", note: withMedia(note) } as const) : kind === "thread" ? ({ kind: "thread", parts: parts.map((part, index) => (index === 0 ? withMedia(part.text) : part.text)) } as const) : ({ kind: "reply", reply: withMedia(reply) } as const);

  return (
    <div className="split compose-live">
      <aside className="compose-drafts" aria-label="Drafts">
        <section className="drafts-pane" aria-labelledby="drafts-heading" data-testid="drafts-desk">
          <div className="pane-head">
            <h2 id="drafts-heading">Drafts</h2>
            <button type="button" className="text-link" data-testid="new-draft" onClick={blankEditor}>
              New draft
            </button>
          </div>
          {drafts.length === 0 && queue.isSuccess ? <p data-testid="drafts-empty">No saved drafts.</p> : null}
          {drafts.length > 0 ? (
            <ul className="draft-list">
              {drafts.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className="draft-row"
                    data-testid="draft-row"
                    data-draft-id={row.id}
                    aria-current={draftId === row.id ? "true" : undefined}
                    onClick={() => loadDraft(row)}
                  >
                    <span className="q-preview note-md">{row.preview || "Empty draft"}</span>
                    <time dateTime={new Date(row.fireAt * 1000).toISOString()}>
                      <span className="when-unit">{formatQueueWhen(row.fireAt)}</span>
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <div className="compose-drafts-foot">
          <button type="button" className="text-link" data-testid="view-queue" onClick={() => onViewQueue?.()}>
            View queue
          </button>
        </div>
      </aside>
      <section className="write-pane">
        <h1 id={headingId ?? "compose-heading"} tabIndex={-1}>
          {title}
        </h1>
        <div className="tabs" role="group" aria-label="Post kind" data-kind={kind}>
          {(["note", "thread", "reply"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="tab"
              aria-pressed={kind === value}
              data-testid={`kind-${value}`}
              data-tour={value === "thread" ? "compose-thread" : undefined}
              onClick={() => {
                setKind(value);
                if (value === "thread" && kind !== "thread" && tourStep !== "thread" && tourStep !== "image") focusIndex.current = 0;
              }}
            >
              {value[0]?.toUpperCase()}
              {value.slice(1)}
            </button>
          ))}
        </div>
        <div className="compose-stage">
          {!tipHoldsNote ? (
            <div className="note-author" data-testid="note-author">
              <span className="note-author-mark" data-letter={(profile.label.trim()[0] ?? "?").toUpperCase()} aria-hidden="true" />
              <span className="note-author-name">{profile.label}</span>
              <span className="note-author-id">{shortNpub(profile.pubkey)}</span>
              <span className="meta-pair note-count" data-quiet={text.length < 240 ? "true" : undefined}>
                <span className="meta-name">Count</span>
                <span className="char-count" aria-live={text.length > 280 ? "polite" : "off"} aria-label={`${text.length} of 280 characters`}>
                  {text.length} / 280
                </span>
              </span>
            </div>
          ) : null}
          <div className="compose-pair">
            <div className="compose-fields">
              {tipHoldsNote || kind === "note" ? (
                <textarea
                  id="compose-note"
                  ref={editor}
                  className="editor note-lg literata-reading"
                  data-testid="note-text"
                  data-tour="compose-note"
                  aria-labelledby={headingId ?? "compose-heading"}
                  aria-invalid={blocked || contentInvalid || undefined}
                  aria-describedby={contentDescribedBy}
                  placeholder="Write a note"
                  value={note}
                  onChange={(event) => {
                    revision.current += 1;
                    const value = event.target.value;
                    setNote(value);
                    if (value.trim()) clearFieldError("content");
                  }}
                  onKeyDown={(event) => {
                    if (blocked) return;
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && profile.criteriaState !== "invalid") save.mutate();
                  }}
                  />
              ) : null}
              {!tipHoldsNote && kind === "thread" ? (
                <div className="thread-editor" data-testid="thread-editor" data-count={parts.length}>
                  <ol className="thread-segments">
                    {parts.map((part, index) => (
                      <li key={part.id} className="thread-segment" data-finisher={part.finisher ? "true" : undefined}>
                        <div className="thread-mark">
                          <span className="thread-num" data-testid="thread-number" aria-hidden="true">
                            {index + 1}/{parts.length}
                          </span>
                          <span className="thread-count" data-testid="thread-count" data-quiet={part.text.length < 240 ? "true" : undefined} aria-hidden="true">
                            {part.text.length}
                          </span>
                          {part.finisher ? <span className="thread-role" aria-hidden="true">Finisher</span> : null}
                        </div>
                        <textarea
                          ref={(node) => {
                            partRefs.current[index] = node;
                            if (index === 0) editor.current = node;
                          }}
                          className="editor note-lg literata-reading thread-part"
                          data-testid="thread-part"
                          aria-label={part.finisher ? `Finisher, part ${index + 1} of ${parts.length}` : `Part ${index + 1} of ${parts.length}`}
                          aria-invalid={blocked || contentInvalid || undefined}
                          aria-describedby={contentDescribedBy}
                          placeholder={part.finisher ? "Close the thread" : index === 0 ? "Write a note" : "Next part"}
                          value={part.text}
                          onFocus={() => setActivePart(index)}
                          onChange={(event) => {
                            const value = event.target.value;
                            revision.current += 1;
                            setParts((current) => current.map((item) => (item.id === part.id ? { ...item, text: value } : item)));
                            const next = parts.map((item) => (item.id === part.id ? value : item.text));
                            if (next.every((item) => item.trim())) clearFieldError("content");
                          }}
                          onKeyDown={(event) => {
                            if (blocked) return;
                            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && profile.criteriaState !== "invalid") save.mutate();
                          }}
                        />
                        {parts.length > 1 ? (
                          <button type="button" className="thread-remove" data-testid="remove-part" aria-label={`Remove part ${index + 1}`} onClick={() => removePart(index)}>
                            Remove
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                  <div className="thread-continue">
                    <button type="button" className="thread-quiet" data-testid="add-part" onClick={addPartBelow}>
                      Add post below
                    </button>
                    <button type="button" className="thread-quiet" data-testid="add-finisher" onClick={addFinisher}>
                      Add thread finisher
                    </button>
                  </div>
                </div>
              ) : null}
              {!tipHoldsNote && kind === "reply" ? (
                <div>
                  <Input label="Note id or nevent" data-testid="note-ref" placeholder="Note id or nevent" value={ref} onChange={(event) => { setReplyCarry(null); setRef(event.target.value); }} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="load-context"
                    onClick={() => {
                      void api<{ context: string }>("/api/context", { method: "POST", body: JSON.stringify({ profileId: profile.id, ref }) }).then((body) => setContext(body.context));
                    }}
                  >
                    Load thread
                  </Button>
                  {context ? (
                    <pre data-testid="thread-context" className="note-md">
                      {context}
                    </pre>
                  ) : null}
                  <textarea
                    ref={editor}
                    className="editor note-lg literata-reading"
                    data-testid="reply-text"
                    aria-label="Your reply"
                    aria-invalid={blocked || contentInvalid || undefined}
                    aria-describedby={contentDescribedBy}
                    placeholder="Your reply"
                    value={reply}
                    onChange={(event) => {
                      revision.current += 1;
                      const value = event.target.value;
                      setReply(value);
                      if (value.trim()) clearFieldError("content");
                    }}
                    onKeyDown={(event) => {
                      if (blocked) return;
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && profile.criteriaState !== "invalid") save.mutate();
                    }}
                  />
                </div>
              ) : null}
              {blocked ? (
                <div id="private-key-alert" role="alert" data-testid="private-key-alert" className="error">
                  <p>{pasteWarning}</p>
                </div>
              ) : null}
              <details className="media-attach" data-testid="media-attach" data-tour="compose-media">
                <summary>Add image or video</summary>
                <div className="media-attach-row">
                  <Input
                    className="mono"
                    label="Image or video URL"
                    data-testid="media-url"
                    placeholder="https://"
                    value={mediaUrl}
                    onChange={(event) => setMediaUrl(event.target.value)}
                  />
                  <Button type="button" variant="outline" size="sm" data-testid="media-add-url" onClick={() => addMediaUrl(mediaUrl)} disabled={!mediaUrl.trim()}>
                    Add
                  </Button>
                  <Button type="button" variant="outline" size="sm" data-testid="media-pick" onClick={() => fileInput.current?.click()} disabled={mediaBusy}>
                    {mediaBusy ? "Uploading…" : "Upload"}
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
                {media.length > 0 ? (
                  <ul className="media-chip-list">
                    {media.map((item) => (
                      <li key={item.url}>
                        <button
                          type="button"
                          className="media-chip"
                          data-testid="media-chip"
                          onClick={() => {
                            revision.current += 1;
                            setMedia((current) => current.filter((entry) => entry.url !== item.url));
                          }}
                        >
                          Remove {item.kind}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </details>
            </div>
          </div>
        </div>
        <div className="composer-foot">
          <div className="composer-meta" role="group" aria-label="When and length">
            <span className="meta-pair">
              <span className="meta-name">When</span>
              <WhenField
                value={when}
                onChange={(next) => {
                  revision.current += 1;
                  setWhen(next);
                  clearFieldError("when");
                }}
                invalid={shownError?.field === "when"}
                hint={hint}
              />
            </span>
            {tipHoldsNote ? (
              <span className="meta-pair">
                <span className="meta-name">Count</span>
                <span className="char-count" aria-live={text.length > 280 ? "polite" : "off"} aria-label={`${text.length} of 280 characters`}>
                  {text.length} / 280
                </span>
              </span>
            ) : null}
          </div>
          {profile.criteriaState === "invalid" ? (
            <div className="error" role="alert" data-testid="repair-note">
              <p>{repairCopy}</p>
              <Button type="button" variant="primary" data-testid="repair-profile" onClick={() => onRepair?.()}>
                Repair profile
              </Button>
            </div>
          ) : null}
          {profile.criteriaState === "absent" && !outcomeShowing ? (
            <p className="field-note" data-testid="keep-note">
              {keepCopy}
            </p>
          ) : null}
          {save.isPending ? <p className="schedule-pending" role="status" data-testid="schedule-pending">{pendingCopy}</p> : null}
          {unconfirmed && liveDraft && unconfirmed.profileId === profile.id && sameSnapshot(unconfirmed.draft, liveDraft) && !save.isPending ? (
            <p className="schedule-unknown" role="status" data-testid="schedule-unknown">{unknownCopy}</p>
          ) : null}
          {formError ? <InlineError id="compose-form-error" error={formError} fallback="The note could not be saved. Try again." /> : null}
          <div className="composer-actions">
            <Button type="button" variant="ghost" data-testid="save-note" onClick={() => keep.mutate()} disabled={blocked || keep.isPending || save.isPending}>
              Save without scheduling
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="save-draft"
              title={wide && profile.criteriaState !== "invalid" ? "Control or Command and Enter signs and schedules." : undefined}
              onClick={() => save.mutate()}
              disabled={blocked || save.isPending || keep.isPending || profile.criteriaState === "invalid"}
            >
              Sign &amp; schedule
            </Button>
          </div>
        </div>
      </section>
      <div className="compose-side queue-pane">
        <NotePreview source={previewSource} author={profile.label} handle={profile.label} when={when} media={media} />
      </div>
    </div>
  );
}

function contextTarget(context: string, ref: string): string {
  const id = /[0-9a-f]{64}/.exec(context)?.[0] ?? /[0-9a-f]{64}/.exec(ref)?.[0] ?? "";
  const pubkey = /by ([0-9a-f]{64})/.exec(context)?.[1] ?? "0".repeat(64);
  return JSON.stringify({ eventId: id, rootId: id, pubkey });
}
