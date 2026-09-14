import { convertFileSrc } from "@tauri-apps/api/core";
import DOMPurify, { type Config } from "dompurify";
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import type { ChangeEvent, MouseEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { isLocalMarkdownHref, markdownItWikiLinks } from "../wiki";
import FrontMatterBlock from "./FrontMatterBlock";
import { splitFrontMatter } from "./frontMatter";

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
})
  .use(footnote)
  .use(taskLists, { enabled: true, label: true })
  .use(markdownItWikiLinks);

const PURIFY_CONFIG: Config = {
  ADD_TAGS: ["input"],
  ADD_ATTR: ["checked", "disabled", "type", "class", "id", "data-wiki-target"],
  ALLOWED_URI_REGEXP:
    /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|asset):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

const WIDTH_KEY = "md-file-reader-reading-width";
const FRONTMATTER_KEY = "md-file-reader-show-frontmatter";
const DEFAULT_WIDTH = 1600;
const MIN_WIDTH = 680;
const MAX_WIDTH = 2400;

function readStoredWidth() {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
      return saved;
    }
  } catch {
    // ignore
  }
  return DEFAULT_WIDTH;
}

function readStoredFrontMatter() {
  try {
    return localStorage.getItem(FRONTMATTER_KEY) !== "0";
  } catch {
    return true;
  }
}

function resolveImages(html: string, filePath: string | null) {
  if (!filePath) {
    return html;
  }
  const dir = filePath.replace(/[/\\][^/\\]+$/, "");
  return html.replace(/<img\s+([^>]*?)src="([^"]+)"/g, (full, attrs, src) => {
    if (/^(https?:|data:|asset:|blob:)/i.test(src)) {
      return full;
    }
    const absolute = `${dir}/${src}`;
    try {
      return `<img ${attrs}src="${convertFileSrc(absolute)}"`;
    } catch {
      return full;
    }
  });
}

type ReadingViewProps = {
  text: string;
  filePath: string | null;
  onOpenNote?: (target: string) => void;
};

export default function ReadingView({ text, filePath, onOpenNote }: ReadingViewProps) {
  const [width, setWidth] = useState(readStoredWidth);
  const [showFrontMatter, setShowFrontMatter] = useState(readStoredFrontMatter);
  const { raw, data, body } = useMemo(() => splitFrontMatter(text || ""), [text]);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // ignore
    }
  }, [width]);

  useEffect(() => {
    try {
      localStorage.setItem(FRONTMATTER_KEY, showFrontMatter ? "1" : "0");
    } catch {
      // ignore
    }
  }, [showFrontMatter]);

  let html = "";
  try {
    const source = body.trim()
      ? body
      : raw !== null
        ? ""
        : "<p><em>Nothing to preview.</em></p>";
    const rendered = resolveImages(md.render(source), filePath);
    html = DOMPurify.sanitize(rendered, PURIFY_CONFIG);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;");
    const source = (body || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;");
    html = `<p><code>${message}</code></p><pre>${source}</pre>`;
  }

  function handleClick(event: MouseEvent<HTMLElement>) {
    const anchor = (event.target as HTMLElement | null)?.closest("a");
    if (!anchor || !onOpenNote) {
      return;
    }
    const wiki = anchor.getAttribute("data-wiki-target");
    const href = anchor.getAttribute("href") || "";
    if (wiki) {
      event.preventDefault();
      onOpenNote(wiki);
      return;
    }
    if (isLocalMarkdownHref(href)) {
      event.preventDefault();
      onOpenNote(href.split("#")[0]);
    }
  }

  function handleWidth(event: ChangeEvent<HTMLInputElement>) {
    setWidth(Number(event.target.value));
  }

  return (
    <div className="reading-layout">
      <div className="reading-shell" style={{ maxWidth: `${width}px` }}>
        <article className="reading-page" onClick={handleClick}>
          {raw !== null ? (
            showFrontMatter ? (
              <FrontMatterBlock data={data} raw={raw} onHide={() => setShowFrontMatter(false)} />
            ) : (
              <button type="button" className="fm-reveal" onClick={() => setShowFrontMatter(true)}>
                Show front matter
              </button>
            )
          ) : null}
          <div className="reading-body" dangerouslySetInnerHTML={{ __html: html }} />
        </article>
      </div>
      <label className="reading-width-control">
        <span>Width</span>
        <input
          type="range"
          min={MIN_WIDTH}
          max={MAX_WIDTH}
          step={20}
          value={width}
          onChange={handleWidth}
          aria-valuetext={`${width} pixels`}
        />
        <span className="reading-width-value">{width}px</span>
      </label>
    </div>
  );
}
