export type SignerIntent = "browser" | "bunker" | "other";

export type BunkerQuery =
  | { readonly state: "pending" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "ready"; readonly paired: boolean };

export type BunkerPhase = "checking" | "blocked" | "waiting" | "unpaired" | "paired";

export type SignBunkerView = {
  readonly phase: BunkerPhase;
  readonly status: string;
  readonly support: string;
  readonly nextStep: string;
  readonly bunkerEnabled: boolean;
  readonly httpsWarning: boolean;
  readonly showPairing: boolean;
  readonly primary: "browser" | "bunker";
};

const pairedSupport = "Amber is paired for this profile.";
const pairingSupport = "In Amber, open Applications, tap +, and scan this code. Keep this page open.";

export function signerIntent(kind: string): SignerIntent {
  if (kind === "nip07") return "browser";
  if (kind === "nip46") return "bunker";
  return "other";
}

export function signBunkerView(input: {
  readonly intent: SignerIntent;
  readonly query: BunkerQuery;
  readonly listening: boolean;
  readonly httpPage: boolean;
  readonly bunkerBusy: boolean;
}): SignBunkerView {
  const httpsWarning = input.httpPage && input.intent === "browser";
  const primary = input.intent === "bunker" ? "bunker" : "browser";
  const frame = (phase: BunkerPhase, status: string, support: string, nextStep: string, showPairing: boolean): SignBunkerView => ({
    phase,
    status,
    support,
    nextStep,
    bunkerEnabled: phase === "paired" && nextStep === "",
    httpsWarning,
    showPairing,
    primary,
  });

  if (input.query.state === "pending") {
    return frame("checking", "Checking the bunker", "Checking the bunker connection.", "Checking whether Amber is connected.", false);
  }
  if (input.query.state === "failed") {
    const next = bunkerBlock(input.query.message);
    return frame("blocked", next, next, next, false);
  }
  if (input.query.paired) {
    return frame("paired", "Paired", pairedSupport, input.bunkerBusy ? "Waiting for the signer." : "", false);
  }
  if (input.listening) {
    return frame("waiting", "Waiting for Amber", pairingSupport, "Sign with bunker stays off until Amber approves the code on this page.", true);
  }
  return frame("unpaired", "Not paired", pairingSupport, "Sign with bunker stays off until you scan the Amber code or paste a bunker link.", true);
}

function bunkerBlock(message: string): string {
  const text = message.toLowerCase();
  if (text.includes("add a relay")) return "Add a relay on this profile, then pair Amber.";
  if (text.includes("did not connect")) return "Amber did not connect in time. Keep this page open and try again.";
  const trimmed = message.trim();
  if (trimmed.length > 0 && trimmed.length < 180 && !trimmed.startsWith("{") && !trimmed.includes("too_small")) return trimmed;
  return "The bunker status could not be loaded. Try again.";
}
