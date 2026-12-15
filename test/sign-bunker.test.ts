import { describe, expect, test } from "vitest";
import { signBunkerView, signerIntent, type BunkerQuery, type SignerIntent } from "../web/src/sign-bunker.ts";

const pairedSentence = "Amber is paired for this profile.";

describe("sign bunker state", () => {
  test("a paired bunker can sign on HTTP, and an unpaired bunker says what to do", () => {
    const paired = signBunkerView({
      intent: "bunker",
      query: { state: "ready", paired: true },
      listening: false,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(paired.bunkerEnabled).toBe(true);
    expect(paired.httpsWarning).toBe(false);
    expect(paired.status).toBe("Paired");
    expect(paired.support).toBe(pairedSentence);
    expect(paired.nextStep).toBe("");
    expect(paired.showPairing).toBe(false);
    expect(paired.primary).toBe("bunker");
    expect(paired.support.includes("Not paired")).toBe(false);

    const missing = signBunkerView({
      intent: "bunker",
      query: { state: "ready", paired: false },
      listening: false,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(missing.bunkerEnabled).toBe(false);
    expect(missing.status).toBe("Not paired");
    expect(missing.nextStep).toBe("Sign with bunker stays off until you scan the Amber code or paste a bunker link.");
    expect(missing.httpsWarning).toBe(false);
    expect(missing.showPairing).toBe(true);
    expect(missing.support.includes("is paired")).toBe(false);
    expect(missing.support.includes(pairedSentence)).toBe(false);
  });

  test("an unknown bunker response does not claim the signer is paired", () => {
    const pending = signBunkerView({
      intent: "bunker",
      query: { state: "pending" },
      listening: true,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(pending.status).toBe("Checking the bunker");
    expect(pending.status).not.toBe("Paired");
    expect(pending.status).not.toBe("Not paired");
    expect(pending.support).toBe("Checking the bunker connection.");
    expect(pending.support.includes(pairedSentence)).toBe(false);
    expect(pending.bunkerEnabled).toBe(false);
    expect(pending.nextStep).toBe("Checking whether Amber is connected.");
    expect(pending.showPairing).toBe(false);
  });

  test("the HTTPS warning shows only when the browser extension is the signer and the page is HTTP", () => {
    const onHttp = signBunkerView({
      intent: "browser",
      query: { state: "ready", paired: false },
      listening: false,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(onHttp.httpsWarning).toBe(true);
    expect(onHttp.primary).toBe("browser");

    const onHttps = signBunkerView({
      intent: "browser",
      query: { state: "ready", paired: true },
      listening: false,
      httpPage: false,
      bunkerBusy: false,
    });
    expect(onHttps.httpsWarning).toBe(false);

    const bunker = signBunkerView({
      intent: "bunker",
      query: { state: "ready", paired: true },
      listening: false,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(bunker.httpsWarning).toBe(false);

    const mock = signBunkerView({
      intent: signerIntent("mock"),
      query: { state: "ready", paired: false },
      listening: false,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(mock.httpsWarning).toBe(false);
    expect(signerIntent("nip07")).toBe("browser");
    expect(signerIntent("nip46")).toBe("bunker");
    expect(signerIntent("nip55")).toBe("other");
  });

  test("signing stays marked paired and says to wait", () => {
    const busy = signBunkerView({
      intent: "bunker",
      query: { state: "ready", paired: true },
      listening: true,
      httpPage: true,
      bunkerBusy: true,
    });
    expect(busy.status).toBe("Paired");
    expect(busy.support).toBe(pairedSentence);
    expect(busy.bunkerEnabled).toBe(false);
    expect(busy.nextStep).toBe("Waiting for the signer.");
    expect(busy.httpsWarning).toBe(false);
  });

  test("a profile with no relay tells you to add one instead of claiming a pair state", () => {
    const blocked = signBunkerView({
      intent: "bunker",
      query: { state: "failed", message: "add a relay before pairing" },
      listening: true,
      httpPage: true,
      bunkerBusy: false,
    });
    expect(blocked.nextStep).toBe("Add a relay on this profile, then pair Amber.");
    expect(blocked.status).toBe(blocked.nextStep);
    expect(blocked.status).not.toBe("Paired");
    expect(blocked.status).not.toBe("Not paired");
    expect(blocked.bunkerEnabled).toBe(false);
    expect(blocked.showPairing).toBe(false);
    expect(blocked.httpsWarning).toBe(false);
  });

  test("the status line and the bunker action never contradict each other", () => {
    const intents: SignerIntent[] = ["browser", "bunker", "other"];
    const queries: BunkerQuery[] = [
      { state: "pending" },
      { state: "failed", message: "add a relay before pairing" },
      { state: "failed", message: "request failed" },
      { state: "ready", paired: true },
      { state: "ready", paired: false },
    ];
    for (const intent of intents) {
      for (const query of queries) {
        for (const listening of [false, true]) {
          for (const bunkerBusy of [false, true]) {
            for (const httpPage of [false, true]) {
              const view = signBunkerView({ intent, query, listening, httpPage, bunkerBusy });
              const claimsPaired = view.status === "Paired" || view.support === pairedSentence;
              const claimsMissing = view.status === "Not paired";
              expect(claimsPaired && claimsMissing).toBe(false);
              if (view.bunkerEnabled) {
                expect(view.phase).toBe("paired");
                expect(view.nextStep).toBe("");
                expect(view.status).toBe("Paired");
              } else {
                expect(view.nextStep.length).toBeGreaterThan(0);
              }
              expect(view.httpsWarning).toBe(httpPage && intent === "browser");
              expect(view.showPairing).toBe(view.phase === "waiting" || view.phase === "unpaired");
            }
          }
        }
      }
    }
  });
});
