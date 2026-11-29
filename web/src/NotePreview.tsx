import { formatQueueWhen, localZoneLabel } from "./format";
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

function ActionRow() {
  return (
    <div className="note-preview-actions" aria-hidden="true">
      <span>Reply</span>
      <span>Repost</span>
      <span>Like</span>
      <span>Zap</span>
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
    <aside className="compose-preview note-preview" data-testid="compose-preview" aria-label="Preview" hidden={projection.lines.length === 0 && merged.length === 0}>
      <article className="note-preview-card" data-testid="note-preview-card">
        <header className="note-preview-head">
          <AvatarMark label={author} />
          <div className="note-preview-meta">
            <p className="note-preview-name">{author}</p>
            <time dateTime={new Date(when * 1000).toISOString()}>
              <span className="when-unit">{formatQueueWhen(when)}</span>
              <span className="when-unit">{localZoneLabel(when)}</span>
            </time>
          </div>
        </header>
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
      </article>
    </aside>
  );
}
