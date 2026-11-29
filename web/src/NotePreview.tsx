import { formatQueueWhen } from "./format";
import { mediaFromText, textWithoutMediaUrls, type MediaRef } from "./media";
import { previewParts, type PreviewSource } from "./preview";

export type NotePreviewProps = {
  source: PreviewSource;
  author: string;
  when: number;
  media?: readonly MediaRef[];
};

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

function ActionIcon({ kind }: { kind: "reply" | "repost" | "like" | "zap" }) {
  if (kind === "reply") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 12.5c0-3.7 3.3-6.7 7.5-6.7s7.5 3 7.5 6.7-3.3 6.7-7.5 6.7c-.7 0-1.4-.1-2-.2L5.8 20.2l.8-3.1C5.3 15.9 4.5 14.3 4.5 12.5Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "repost") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7 7h9.5a3 3 0 0 1 3 3v2.2M17 17H7.5a3 3 0 0 1-3-3v-2.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="m14.2 4.8 2.8 2.2-2.8 2.2M9.8 19.2 7 17l2.8-2.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "like") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 19.2s-6.4-3.9-8.2-7.4C2.4 9.3 3.7 6.8 6.4 6.4c1.6-.2 3.1.5 4 1.8.9-1.3 2.4-2 4-1.8 2.7.4 4 2.9 2.6 5.4-1.8 3.5-8 7.4-8 7.4Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13.2 3.5 6.8 13h4.2l-.7 7.5 6.8-10.2h-4.4l.5-7.8Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function ActionRow() {
  return (
    <div className="note-preview-actions" aria-hidden="true">
      <span className="note-preview-action" title="Reply">
        <ActionIcon kind="reply" />
      </span>
      <span className="note-preview-action" title="Repost">
        <ActionIcon kind="repost" />
      </span>
      <span className="note-preview-action" title="Like">
        <ActionIcon kind="like" />
      </span>
      <span className="note-preview-action" title="Zap">
        <ActionIcon kind="zap" />
      </span>
    </div>
  );
}

export function NotePreview({ source, author, when, media = [] }: NotePreviewProps) {
  const projection = previewParts(source);
  if (projection.lines.length === 0 && media.length === 0) return null;
  const joined = projection.lines.join("\n");
  const fromText = mediaFromText(joined);
  const seen = new Set(media.map((item) => item.url));
  const merged = [...media, ...fromText.filter((item) => !seen.has(item.url))];

  return (
    <aside className="compose-preview note-preview" data-testid="compose-preview" aria-label="Preview" tabIndex={0} hidden={projection.lines.length === 0 && merged.length === 0}>
      <article className="note-preview-card" data-testid="note-preview-card">
        <AvatarMark label={author} />
        <div className="note-preview-main">
          <div className="note-preview-head">
            <p className="note-preview-name">{author}</p>
            <span className="note-preview-dot" aria-hidden="true">
              ·
            </span>
            <time className="note-preview-when" dateTime={new Date(when * 1000).toISOString()}>
              {formatQueueWhen(when)}
            </time>
          </div>
          {source.kind === "thread"
            ? projection.lines.map((line, index) => {
                const lineMedia = mediaFromText(line);
                const lineBody = textWithoutMediaUrls(line, lineMedia);
                return (
                  <div key={index} className="note-preview-segment" data-testid="preview-line">
                    {lineBody ? <p className="note-preview-body note-md">{lineBody}</p> : <p className="note-preview-body note-md">&nbsp;</p>}
                    {index < projection.lines.length - 1 ? <div className="note-preview-thread-rule" aria-hidden="true" /> : null}
                  </div>
                );
              })
            : projection.lines.map((line, index) => {
                const lineBody = textWithoutMediaUrls(line, mediaFromText(line));
                return (
                  <p key={index} className="note-preview-body note-md" data-testid="preview-line">
                    {lineBody || "\u00a0"}
                  </p>
                );
              })}
          <MediaBlock items={merged} />
          <ActionRow />
        </div>
      </article>
    </aside>
  );
}
