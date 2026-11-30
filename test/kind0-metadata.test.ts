import { describe, expect, test } from "vitest";
import { parseKind0Profile } from "../src/research/kind0-metadata.ts";

describe("parseKind0Profile", () => {
  test("reads primal-style metadata fields", () => {
    const json = JSON.stringify({
      name: "macro88",
      display_name: " Macro ",
      about: "Life after the purple pill.",
      picture: "https://example.com/p.jpg",
      banner: "https://example.com/b.jpg",
      nip05: "macro88@exosquare.com",
      website: "https://github.com/macro88",
    });
    expect(parseKind0Profile(json)).toEqual({
      name: "Macro",
      about: "Life after the purple pill.",
      picture: "https://example.com/p.jpg",
      banner: "https://example.com/b.jpg",
      nip05: "macro88@exosquare.com",
      website: "https://github.com/macro88",
    });
  });

  test("returns nulls for invalid json", () => {
    expect(parseKind0Profile("nope")).toEqual({
      name: null,
      about: null,
      picture: null,
      banner: null,
      nip05: null,
      website: null,
    });
  });
});