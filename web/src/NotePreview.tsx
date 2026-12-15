import { mediaFromText, textWithoutMediaUrls, type MediaRef } from "./media";
import { previewParts, type PreviewSource } from "./preview";

export type NotePreviewProps = {
  source: PreviewSource;
  author: string;
  handle?: string;
  when: number;
  media?: readonly MediaRef[];
};

function handleOf(author: string, handle?: string): string {
  const raw = (handle?.trim() || author).trim();
  const slug = raw.replace(/^@/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "") || "note";
  return `@${slug}`;
}

function AvatarMark({ label }: { label: string }) {
  const letter = (label.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="note-preview-avatar" aria-hidden="true">
      {letter}
    </span>
  );
}

function MediaBlock({ items }: { items: readonly MediaRef[] }) {
  if (items.length === 0) return null;
  return (
    <div className="note-preview-media" data-testid="preview-media">
      {items.map((item) =>
        item.kind === "video" ? (
          <video key={item.url} className="note-preview-video" src={item.url} controls playsInline preload="metadata" />
        ) : (
          <img key={item.url} className="note-preview-image" src={item.url} alt="" loading="lazy" decoding="async" />
        ),
      )}
    </div>
  );
}

function EngagementIcon({ kind }: { kind: "reply" | "repost" | "like" | "views" | "share" }) {
  if (kind === "reply") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M1.751 10c0-4.42 3.584-8 8.005-8h4.366c4.49 0 8.129 3.64 8.129 8.13 0 2.96-1.607 5.68-4.196 7.11l-8.054 4.46v-3.69h-.067c-4.49.1-8.183-3.51-8.183-8.01Z" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (kind === "repost") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.75 3.79l4.603 4.3-1.706 1.82L6 8.38v7.37c0 .97.784 1.75 1.75 1.75H13V20H7.75c-2.347 0-4.25-1.9-4.25-4.25V8.38L1.853 9.91.147 8.09l4.603-4.3Zm11.5 2.71H11V4h5.25c2.347 0 4.25 1.9 4.25 4.25v7.37l1.647-1.53 1.706 1.82-4.603 4.3-4.603-4.3 1.706-1.82L18 15.62V8.25c0-.97-.784-1.75-1.75-1.75Z" fill="currentColor" />
      </svg>
    );
  }
  if (kind === "like") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16.697 5.5c-1.222-.06-2.679.51-3.89 2.16l-.805 1.09-.806-1.09C9.984 6.01 8.526 5.44 7.304 5.5c-1.243.07-2.349.78-2.91 1.91-.552 1.12-.633 2.78.43 4.82 1.155 2.22 3.984 5.29 7.18 8.16 3.194-2.87 6.022-5.94 7.177-8.16 1.063-2.04.982-3.7.431-4.82-.561-1.13-1.667-1.84-2.91-1.91Z" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (kind === "views") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8.75 21V3h2v18h-2ZM18 21V8.5h2V21h-2ZM4 21l.004-10H6v10H4Zm9.248 0v-7h2v7h-2Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.59l5.7 5.7-1.41 1.42L13 6.41V16h-2V6.41l-3.3 3.3-1.41-1.42L12 2.59ZM21 15l-.02 3.51c0 1.38-1.12 2.49-2.5 2.49H5.5C4.11 21 3 19.88 3 18.5V15h2v3.5c0 .28.22.5.5.5h12.98c.28 0 .5-.22.5-.5L19 15h2Z" fill="currentColor" />
    </svg>
  );
}

const ENGAGEMENT = [
  { kind: "reply" as const, label: "54" },
  { kind: "repost" as const, label: "123" },
  { kind: "like" as const, label: "1.2K" },
  { kind: "views" as const, label: "753.6K" },
  { kind: "share" as const, label: "" },
];

function EngagementRow() {
  return (
    <div className="note-preview-actions" aria-hidden="true" data-testid="preview-engagement">
      {ENGAGEMENT.map((item) => (
        <span key={item.kind} className="note-preview-action" title={item.kind}>
          <EngagementIcon kind={item.kind} />
          {item.label ? <span className="note-preview-stat">{item.label}</span> : null}
        </span>
      ))}
    </div>
  );
}

function PostBody({
  lines,
  media,
  author,
  handle,
  threaded,
}: {
  lines: readonly string[];
  media: readonly MediaRef[];
  author: string;
  handle: string;
  threaded: boolean;
}) {
  const shown = lines.length > 0 ? lines : [""];
  return (
    <>
      {shown.map((line, index) => {
        const lineMedia = mediaFromText(line);
        const lineBody = textWithoutMediaUrls(line, lineMedia);
        const segmentMedia = index === 0 ? media : lineMedia;
        return (
          <article key={index} className="note-preview-card" data-testid={index === 0 ? "note-preview-card" : undefined}>
            <AvatarMark label={author} />
            <div className="note-preview-main">
              <div className="note-preview-head">
                <p className="note-preview-name">{author}</p>
                <span className="note-preview-handle">{handle}</span>
              </div>
              {lineBody ? (
                <p className="note-preview-body note-md" data-testid="preview-line">
                  {lineBody}
                </p>
              ) : (
                <p className="note-preview-body note-md note-preview-empty" data-testid="preview-line">
                  &nbsp;
                </p>
              )}
              <MediaBlock items={segmentMedia} />
              <EngagementRow />
              {threaded && index < shown.length - 1 ? <div className="note-preview-thread-rule" aria-hidden="true" /> : null}
            </div>
          </article>
        );
      })}
    </>
  );
}

export function NotePreview({ source, author, handle, media = [] }: NotePreviewProps) {
  const projection = previewParts(source);
  const joined = projection.lines.join("\n");
  const fromText = mediaFromText(joined);
  const seen = new Set(media.map((item) => item.url));
  const merged = [...media, ...fromText.filter((item) => !seen.has(item.url))];
  const at = handleOf(author, handle);

  return (
    <aside className="compose-preview note-preview mobile-preview" data-testid="compose-preview" aria-label="Mobile Preview">
      <div className="mobile-preview-chrome">
        <div className="mobile-preview-meta">
          <p className="mobile-preview-device">iPhone 17 / Pro</p>
          <p className="mobile-preview-size" aria-hidden="true">
            402 × 874
          </p>
        </div>
        <div className="mobile-preview-phone" data-testid="mobile-preview-phone">
          <div className="mobile-preview-notch" aria-hidden="true" />
          <div className="mobile-preview-screen">
            <header className="mobile-preview-xbar" aria-hidden="true">
              <span className="mobile-preview-xmark">𝕏</span>
              <div className="mobile-preview-tabs">
                <span className="is-active">For you</span>
                <span>Following</span>
              </div>
            </header>
            <div className="mobile-preview-feed">
              <PostBody lines={projection.lines} media={merged} author={author} handle={at} threaded={source.kind === "thread"} />
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
