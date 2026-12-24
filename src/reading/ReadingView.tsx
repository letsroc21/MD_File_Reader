import { convertFileSrc } from "@tauri-apps/api/core";
import type { ChangeEvent, MouseEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { isExternalHref, isLocalMarkdownHref } from "../wiki";
import FrontMatterBlock from "./FrontMatterBlock";
import { splitFrontMatter } from "./frontMatter";
import { renderReadingHtml } from "./render";

const WIDTH_KEY = "md-file-reader-reading-width";
const FONT_KEY = "md-file-reader-reading-font";
const FRONTMATTER_KEY = "md-file-reader-show-frontmatter";
const DEFAULT_WIDTH = 1600;
const MIN_WIDTH = 680;
const MAX_WIDTH = 2400;
const DEFAULT_FONT = 19;
const MIN_FONT = 15;
const MAX_FONT = 28;

function readStoredNumber(key: string, fallback: number, min: number, max: number) {
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isFinite(saved) && saved >= min && saved <= max) {
      return saved;
    }
  } catch {
    // ignore
  }
  return fallback;
}

function readStoredFrontMatter() {
  try {
    return localStorage.getItem(FRONTMATTER_KEY) !== "0";
  } catch {
    return true;
  }
}

type ReadingViewProps = {
  text: string;
  filePath: string | null;
  scrollToId?: string | null;
  onOpenNote?: (target: string) => void;
  onOpenExternal?: (url: string) => void;
};

export default function ReadingView({
  text,
  filePath,
  scrollToId,
  onOpenNote,
  onOpenExternal,
}: ReadingViewProps) {
  const [width, setWidth] = useState(() => readStoredNumber(WIDTH_KEY, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH));
  const [fontSize, setFontSize] = useState(() => readStoredNumber(FONT_KEY, DEFAULT_FONT, MIN_FONT, MAX_FONT));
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
      localStorage.setItem(FONT_KEY, String(fontSize));
    } catch {
      // ignore
    }
  }, [fontSize]);

  useEffect(() => {
    try {
      localStorage.setItem(FRONTMATTER_KEY, showFrontMatter ? "1" : "0");
    } catch {
      // ignore
    }
  }, [showFrontMatter]);

  const html = useMemo(() => {
    try {
      const source = body.trim()
        ? body
        : raw !== null
          ? ""
          : "<p><em>Nothing to preview.</em></p>";
      return renderReadingHtml(source, filePath, convertFileSrc);
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;");
      const source = (body || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;");
      return `<p><code>${message}</code></p><pre>${source}</pre>`;
    }
  }, [body, filePath, raw]);

  useEffect(() => {
    if (!scrollToId) {
      return;
    }
    const node = document.getElementById(scrollToId);
    node?.scrollIntoView({ block: "start" });
  }, [html, scrollToId]);

  function handleClick(event: MouseEvent<HTMLElement>) {
    const anchor = (event.target as HTMLElement | null)?.closest("a");
    if (!anchor) {
      return;
    }
    const wiki = anchor.getAttribute("data-wiki-target");
    const href = anchor.getAttribute("href") || "";
    if (wiki && onOpenNote) {
      event.preventDefault();
      onOpenNote(wiki);
      return;
    }
    if (href.startsWith("#")) {
      event.preventDefault();
      document.getElementById(href.slice(1))?.scrollIntoView({ block: "start" });
      return;
    }
    if (isLocalMarkdownHref(href) && onOpenNote) {
      event.preventDefault();
      onOpenNote(href);
      return;
    }
    if (isExternalHref(href)) {
      event.preventDefault();
      onOpenExternal?.(href);
    }
  }

  function handleWidth(event: ChangeEvent<HTMLInputElement>) {
    setWidth(Number(event.target.value));
  }

  function handleFont(event: ChangeEvent<HTMLInputElement>) {
    setFontSize(Number(event.target.value));
  }

  return (
    <div className="reading-layout">
      <div className="reading-shell" style={{ maxWidth: `${width}px` }}>
        <article
          className="reading-page"
          style={{ fontSize: `${fontSize}px` }}
          onClick={handleClick}
        >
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
      <div className="reading-controls">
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
        <label className="reading-width-control">
          <span>Size</span>
          <input
            type="range"
            min={MIN_FONT}
            max={MAX_FONT}
            step={1}
            value={fontSize}
            onChange={handleFont}
            aria-valuetext={`${fontSize} pixels`}
          />
          <span className="reading-width-value">{fontSize}px</span>
        </label>
      </div>
    </div>
  );
}
