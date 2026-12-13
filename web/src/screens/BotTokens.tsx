import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "@macro88/ui";
import { api } from "../api";

type BotTokenView = {
  id: string;
  label: string;
  scopes: "mcp";
  createdAt: number;
  revokedAt: number | null;
};

function failure(error: unknown): string {
  const message = error instanceof Error ? error.message : "The request failed.";
  if (message === "unauthorized") return "Sign in to mint a bot token.";
  if (message === "unpaid") return "Pay the Lightning invoice before minting a bot.";
  if (message === "not found") return "That bot token is already gone.";
  return message;
}

function CopyToken({ value }: { value: string }) {
  const [status, setStatus] = useState("");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    window.clearTimeout(timer.current);
    setStatus("");
    let copied = false;
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
    } catch {
      copied = false;
    }
    const message = copied ? "Copied" : "Copy failed";
    window.requestAnimationFrame(() => setStatus(message));
    timer.current = window.setTimeout(() => setStatus(""), 2000);
  }

  return (
    <span className="copy">
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
        Copy token
      </Button>
      <span className="tip" role="status">
        {status}
      </span>
    </span>
  );
}

export function BotTokens({ connect }: { connect?: string }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const bots = useQuery({
    queryKey: ["bots"],
    queryFn: () => api<{ bots: BotTokenView[] }>("/api/bots"),
    retry: false,
  });
  const mint = useMutation({
    mutationFn: (name: string) =>
      api<{ id: string; label: string; token: string }>("/api/bots", {
        method: "POST",
        body: JSON.stringify({ label: name }),
      }),
    onSuccess: async (minted) => {
      setSecret(minted.token);
      setLabel("");
      setError("");
      await queryClient.invalidateQueries({ queryKey: ["bots"] });
    },
    onError: (caught: unknown) => setError(failure(caught)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/bots/${encodeURIComponent(id)}/revoke`, { method: "POST" }),
    onSuccess: async () => {
      setError("");
      await queryClient.invalidateQueries({ queryKey: ["bots"] });
    },
    onError: (caught: unknown) => setError(failure(caught)),
  });

  useEffect(() => {
    if (!secret) return;
    document.getElementById("bot-secret")?.focus();
  }, [secret]);

  const remote = connect !== undefined && /^https?:\/\//.test(connect);

  return (
    <section className="bot-tokens" aria-labelledby="bot-tokens-title" data-testid="bot-tokens">
      <h2 id="bot-tokens-title">Bot tokens</h2>
      {remote ? (
        <p>
          Remote HTTPS is <span className="mono">{connect}</span>. Send header <span className="mono">Authorization: Bearer</span> and a bot
          token.
        </p>
      ) : (
        <p>
          Remote HTTPS sends header <span className="mono">Authorization: Bearer</span> and a bot token to the connect URL. Set
          NOSTR_SCHEDULER_MCP_CONNECT to that https address. Loopback MCP stays open while NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN is unset.
        </p>
      )}
      {bots.isPending ? <p className="sr">Loading bot tokens</p> : null}
      {bots.isError ? <p>{failure(bots.error)}</p> : null}
      {bots.data ? (
        <>
          <form
            aria-labelledby="bot-tokens-title"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const name = label.trim();
              if (!name || mint.isPending) return;
              mint.mutate(name);
            }}
          >
            <Input
              id="bot-label"
              name="label"
              label="Label"
              hint="Up to 64 characters. The secret is shown once."
              value={label}
              maxLength={64}
              required
              autoComplete="off"
              error={error || undefined}
              onChange={(event) => {
                setLabel(event.target.value);
                if (error) setError("");
              }}
            />
            <div className="profile-actions">
              <Button type="submit" variant="primary" data-testid="bot-mint" disabled={mint.isPending}>
                Mint token
              </Button>
            </div>
          </form>
          {secret ? (
            <div className="bot-secret">
              <Input
                id="bot-secret"
                className="mono"
                label="Bot token"
                hint="Copy this into the Authorization header. It will not be shown again."
                value={secret}
                readOnly
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                autoComplete="off"
                data-testid="bot-token"
                onFocus={(event) => event.currentTarget.select()}
                onChange={() => undefined}
              />
              <CopyToken value={secret} />
            </div>
          ) : null}
          {bots.data.bots.length > 0 ? (
            <ul className="bot-list">
              {bots.data.bots.map((bot) => (
                <li key={bot.id} className="bot-row" data-testid={`bot-row-${bot.id}`}>
                  <span>{bot.label}</span>
                  {bot.revokedAt !== null ? (
                    <span className="status">Revoked</span>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(bot.id)}>
                      Revoke {bot.label}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
