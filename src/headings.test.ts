import { describe, expect, it } from "vitest";
import { parseHeadings, slugify, splitWikiTarget } from "./headings";
import { countWords } from "./wordCount";

describe("headings and counts", () => {
  it("slugifies heading text", () => {
    expect(slugify("Wiki links")).toBe("wiki-links");
  });

  it("parses ATX headings and wiki targets", () => {
    const headings = parseHeadings("# Welcome\n\n## A small example\n");
    expect(headings.map((item) => item.slug)).toEqual(["welcome", "a-small-example"]);
    expect(splitWikiTarget("wiki#Wiki links")).toEqual({ note: "wiki", heading: "Wiki links" });
  });

  it("counts words outside front matter and code", () => {
    expect(countWords("---\ntitle: x\n---\n\nHello world\n\n```\nignore me\n```\n")).toBe(2);
  });
});
