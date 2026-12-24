import { describe, expect, it } from "vitest";
import { isPlainObject, splitFrontMatter } from "./frontMatter";

describe("front matter", () => {
  it("splits YAML front matter from the body", () => {
    const split = splitFrontMatter("---\ntitle: Fidelity\ntags: [a]\n---\n\n# Body\n");
    expect(split.raw).toContain("title: Fidelity");
    expect(split.body).toContain("# Body");
    expect(isPlainObject(split.data)).toBe(true);
  });

  it("accepts a BOM and CRLF fences", () => {
    const split = splitFrontMatter("\uFEFF---\r\ntitle: x\r\n---\r\nHello");
    expect(split.raw).toContain("title: x");
    expect(split.body).toBe("Hello");
  });

  it("leaves documents without front matter unchanged", () => {
    const text = "# Just a heading\n";
    expect(splitFrontMatter(text)).toEqual({ raw: null, data: null, body: text });
  });

  it("keeps invalid YAML as raw text", () => {
    const split = splitFrontMatter("---\n: :\n---\nBody\n");
    expect(split.body).toContain("Body");
    expect(split.raw).toBeTruthy();
  });
});
