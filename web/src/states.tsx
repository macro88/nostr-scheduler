import { InlineError as LibraryInlineError, Skeleton } from "@macro88/ui";
import { genericChangeError } from "./errors";
import { humanError, visibleDetail } from "./humanError";

export function LoadingBlock({ pending, label }: { pending: boolean; label: string }) {
  if (!pending) return null;
  return (
    <div data-testid="skeleton" className="stack">
      <Skeleton label={label} />
    </div>
  );
}

export function InlineError({ error, fallback, id }: { error: unknown; fallback?: string; id?: string }) {
  const human = humanError(error);
  const message = fallback && human.sentence === genericChangeError ? fallback : human.sentence;
  const detail = visibleDetail(human, import.meta.env.DEV);
  return (
    <div data-testid="inline-error" className="error">
      <LibraryInlineError id={id}>{message}</LibraryInlineError>
      {detail ? (
        <details className="error-detail">
          <summary>Technical detail</summary>
          <p>{detail}</p>
        </details>
      ) : null}
    </div>
  );
}
