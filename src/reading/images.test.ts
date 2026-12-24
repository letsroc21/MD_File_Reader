import { describe, expect, it } from "vitest";
import { resolveImageSrc, resolveImages } from "./images";

describe("image paths", () => {
  const toAsset = (path: string) => `asset://${path}`;

  it("resolves relative images against the document folder", () => {
    expect(resolveImageSrc("images/photo.png", "/notes/today.md", toAsset)).toBe(
      "asset:///notes/images/photo.png",
    );
  });

  it("leaves remote and data images alone", () => {
    expect(resolveImageSrc("https://example.com/a.png", "/notes/today.md", toAsset)).toBe(
      "https://example.com/a.png",
    );
  });

  it("rewrites img tags in rendered HTML", () => {
    const html = '<p><img src="pic.png" alt="Pic"></p>';
    expect(resolveImages(html, "/notes/today.md", toAsset)).toContain(
      'src="asset:///notes/pic.png"',
    );
  });
});
