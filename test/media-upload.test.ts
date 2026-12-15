import { describe, expect, test } from "vitest";
import { readMediaUpload, readUploadConfig, uploadNotConfigured } from "../web/src/media-upload.ts";

const notConfigured = "Set NOSTR_SCHEDULER_MEDIA_UPLOAD to a public media host, or paste an https image or video URL.";

describe("readMediaUpload", () => {
  test("a configured host that returns an https image URL is ready to attach", () => {
    const result = readMediaUpload(200, { url: "https://cdn.example/pic.png", contentType: "image/png" });
    expect(result).toEqual({ ok: true, url: "https://cdn.example/pic.png", kind: "image" });
  });

  test("a video upload stays a video", () => {
    const result = readMediaUpload(200, { url: "https://cdn.example/clip.mp4", contentType: "video/mp4" });
    expect(result).toEqual({ ok: true, url: "https://cdn.example/clip.mp4", kind: "video" });
  });

  test("a missing media host is one sentence and the setting name stays out of it", () => {
    const result = readMediaUpload(400, { error: notConfigured });
    expect(result).toEqual({ ok: false, sentence: uploadNotConfigured });
    expect(uploadNotConfigured).not.toContain("NOSTR_SCHEDULER");
  });

  test("a file that is not an image or video asks for one", () => {
    expect(readMediaUpload(400, { error: "only image or video files can be attached" })).toEqual({
      ok: false,
      sentence: "Choose an image or a video.",
    });
    expect(readMediaUpload(400, { error: "file is required" })).toEqual({
      ok: false,
      sentence: "Choose an image or a video.",
    });
  });

  test("a file over 40 MB says so", () => {
    expect(readMediaUpload(400, { error: "media must be 40MB or smaller" })).toEqual({
      ok: false,
      sentence: "That file is larger than 40 MB.",
    });
  });

  test("a host that returns no public https link says so", () => {
    expect(readMediaUpload(400, { error: "media host did not return a public https URL" })).toEqual({
      ok: false,
      sentence: "The media host did not return a public link. Paste an https URL.",
    });
    expect(readMediaUpload(200, { url: "http://cdn.example/pic.png", contentType: "image/png" })).toEqual({
      ok: false,
      sentence: "The media host did not return a public link. Paste an https URL.",
    });
  });

  test("a failed host response does not dump the status code", () => {
    const result = readMediaUpload(502, { error: "media upload failed (502)" });
    expect(result).toEqual({ ok: false, sentence: "The upload did not go through. Paste an https URL." });
    expect(readMediaUpload(500, {})).toEqual({ ok: false, sentence: "The upload did not go through. Paste an https URL." });
  });
});

describe("readUploadConfig", () => {
  test("reads the configured flag and ignores anything else", () => {
    expect(readUploadConfig({ uploadConfigured: false })).toBe(false);
    expect(readUploadConfig({ uploadConfigured: true })).toBe(true);
    expect(readUploadConfig({ uploadConfigured: "false" })).toBeNull();
    expect(readUploadConfig(null)).toBeNull();
  });
});
