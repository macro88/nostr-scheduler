import { describe, expect, test } from "vitest";
import { appendMediaUrls, classifyMediaUrl, mediaFromText, textWithoutMediaUrls } from "../web/src/media.ts";

describe("media helpers", () => {
  test("classifies image and video URLs", () => {
    expect(classifyMediaUrl("https://cdn.example/a.png")).toBe("image");
    expect(classifyMediaUrl("https://cdn.example/clip.mp4")).toBe("video");
    expect(classifyMediaUrl("https://example.com/post")).toBe("link");
  });

  test("pulls media URLs out of note text", () => {
    expect(mediaFromText("Hello https://cdn.example/a.jpg and more")).toEqual([
      { url: "https://cdn.example/a.jpg", kind: "image" },
    ]);
  });

  test("appends missing media URLs once", () => {
    expect(appendMediaUrls("Hello", ["https://cdn.example/a.jpg"])).toBe("Hello\n\nhttps://cdn.example/a.jpg");
    expect(appendMediaUrls("Hello https://cdn.example/a.jpg", ["https://cdn.example/a.jpg"])).toBe("Hello https://cdn.example/a.jpg");
  });

  test("strips media URLs for the preview body", () => {
    expect(textWithoutMediaUrls("Hello https://cdn.example/a.jpg", [{ url: "https://cdn.example/a.jpg", kind: "image" }])).toBe("Hello");
  });
});
