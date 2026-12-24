import { describe, expect, it } from "vitest";
import {
  findWikiLinks,
  isExternalHref,
  isLocalMarkdownHref,
  markdownItWikiLinks,
  markdownLinkAt,
  parseWikiInner,
  wikiLinkAt,
} from "./wiki";
import MarkdownIt from "markdown-it";

describe("wiki links", () => {
  it("parses aliases and heading fragments", () => {
    expect(parseWikiInner("Note|Alias")).toEqual({
      target: "Note",
      heading: "",
      alias: "Alias",
    });
    expect(parseWikiInner("Note#Heading")).toEqual({
      target: "Note",
      heading: "Heading",
      alias: "Note#Heading",
    });
  });

  it("finds wiki links and locates a cursor inside one", () => {
    const text = "See [[welcome]] and [[fidelity|the fixture]].";
    const links = findWikiLinks(text);
    expect(links).toHaveLength(2);
    expect(wikiLinkAt(text, text.indexOf("welcome"))?.target).toBe("welcome");
    expect(wikiLinkAt(text, 0)).toBeNull();
  });

  it("renders wiki links without stalling markdown-it", () => {
    const md = new MarkdownIt().use(markdownItWikiLinks);
    const html = md.render("Go to [[welcome|start]] and [[wiki#Wiki links]].");
    expect(html).toContain('data-wiki-target="welcome"');
    expect(html).toContain('data-wiki-target="wiki#Wiki links"');
    expect(html).toContain(">start<");
  });

  it("classifies local and external hrefs", () => {
    expect(isLocalMarkdownHref("welcome.md")).toBe(true);
    expect(isLocalMarkdownHref("https://example.com")).toBe(false);
    expect(isExternalHref("https://example.com/docs")).toBe(true);
    expect(isExternalHref("mailto:hi@example.com")).toBe(true);
  });

  it("finds a markdown link at a cursor position", () => {
    const text = "Read [Welcome](welcome.md) next.";
    expect(markdownLinkAt(text, text.indexOf("welcome.md"))?.href).toBe("welcome.md");
  });
});
