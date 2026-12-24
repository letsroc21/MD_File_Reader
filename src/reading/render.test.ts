import { describe, expect, it } from "vitest";
import { splitFrontMatter } from "./frontMatter";
import { renderExportDocument, renderReadingHtml } from "./render";

const FIDELITY = `---
title: Fidelity fixture
tags: [tables, tasks, html]
---

# Fidelity

This file exists to prove save-without-edit does not rewrite the document.

## Task list

- [ ] Unchecked item
- [x] Checked item

## Table

| Col A | Col B |
| ----- | ----- |
| left  | right |

## Raw HTML

<div class="note">Keep this HTML intact.</div>

## Footnote

A claim with a footnote.[^1]

[^1]: Footnote body stays put.
`;

describe("reading render", () => {
  it("renders the fidelity fixture with tables, tasks, footnotes, and sanitized HTML", () => {
    const { body } = splitFrontMatter(FIDELITY);
    const html = renderReadingHtml(body, "/samples/fidelity.md", (path) => path);
    expect(html).toContain("<table>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("disabled");
    expect(html).toContain("footnote");
    expect(html).toContain('class="note"');
    expect(html).toContain('id="fidelity"');
    expect(html).not.toContain("<script");
  });

  it("strips dangerous HTML from untrusted markdown", () => {
    const html = renderReadingHtml('<img src=x onerror="alert(1)"><script>alert(1)</script>', null, (path) => path);
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<script");
  });

  it("wraps exported HTML in a document", () => {
    const doc = renderExportDocument("Notes", "<h1>Hi</h1>");
    expect(doc).toContain("<title>Notes</title>");
    expect(doc).toContain("<h1>Hi</h1>");
  });
});
