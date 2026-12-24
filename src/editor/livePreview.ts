import { convertFileSrc } from "@tauri-apps/api/core";
import { syntaxTree } from "@codemirror/language";
import { type Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { resolveImageSrc } from "../reading/images";
import { findWikiLinks, isExternalHref, isLocalMarkdownHref, markdownLinkAt, wikiLinkAt } from "../wiki";

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget) {
    return this.checked === other.checked && this.from === other.from;
  }

  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "md-task";
    box.tabIndex = -1;
    box.addEventListener("mousedown", (event) => {
      event.preventDefault();
      view.dispatch({
        changes: {
          from: this.from,
          to: this.to,
          insert: this.checked ? "[ ]" : "[x]",
        },
      });
    });
    return box;
  }

  ignoreEvent() {
    return false;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }

  eq(other: ImageWidget) {
    return this.src === other.src && this.alt === other.alt;
  }

  toDOM() {
    const image = document.createElement("img");
    image.src = this.src;
    image.alt = this.alt;
    image.className = "md-image";
    return image;
  }
}

export function buildDecorations(view: EditorView, filePath: string | null): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const imageRanges: Array<{ from: number; to: number }> = [];
  const line = view.state.doc.lineAt(view.state.selection.main.head);

  const add = (from: number, to: number, deco: Decoration) => {
    if (from < to) {
      ranges.push(deco.range(from, to));
    }
  };

  const hide = (from: number, to: number) => {
    if (from >= line.from && to <= line.to) {
      return;
    }
    add(from, to, Decoration.mark({ class: "md-mark" }));
  };

  const first = view.state.doc.line(1).text.trim();
  if (first === "---" && view.state.doc.lines > 1) {
    for (let i = 2; i <= view.state.doc.lines; i += 1) {
      if (view.state.doc.line(i).text.trim() === "---") {
        add(0, view.state.doc.line(i).to, Decoration.mark({ class: "md-frontmatter" }));
        break;
      }
    }
  }

  syntaxTree(view.state).iterate({
    enter(node) {
      const name = node.name;
      if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
        const level = name.replace("ATXHeading", "").replace("SetextHeading", "") || "1";
        add(node.from, node.to, Decoration.mark({ class: `md-h md-h${level}` }));
      } else if (
        name === "HeaderMark"
        || name === "EmphasisMark"
        || name === "CodeMark"
        || name === "QuoteMark"
        || name === "LinkMark"
        || name === "StrikethroughMark"
      ) {
        hide(node.from, node.to);
      } else if (name === "StrongEmphasis") {
        add(node.from, node.to, Decoration.mark({ class: "md-strong" }));
      } else if (name === "Emphasis") {
        add(node.from, node.to, Decoration.mark({ class: "md-em" }));
      } else if (name === "Strikethrough") {
        add(node.from, node.to, Decoration.mark({ class: "md-strike" }));
      } else if (name === "InlineCode" || name === "FencedCode") {
        add(node.from, node.to, Decoration.mark({ class: "md-code" }));
      } else if (name === "Blockquote") {
        add(node.from, node.to, Decoration.mark({ class: "md-quote" }));
      } else if (name === "Table") {
        add(node.from, node.to, Decoration.mark({ class: "md-table" }));
      } else if (name === "URL") {
        add(node.from, node.to, Decoration.mark({ class: "md-link" }));
      } else if (name === "Image") {
        const raw = view.state.doc.sliceString(node.from, node.to);
        const match = /!\[([^\]]*)]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(raw);
        if (match && !(line.from <= node.from && node.to <= line.to)) {
          const src = resolveImageSrc(match[2], filePath, convertFileSrc);
          imageRanges.push({ from: node.from, to: node.to });
          add(
            node.from,
            node.to,
            Decoration.replace({
              widget: new ImageWidget(src, match[1]),
            }),
          );
        }
      } else if (name === "TaskMarker") {
        const mark = view.state.doc.sliceString(node.from, node.to);
        const checked = /\[[xX]\]/.test(mark);
        add(
          node.from,
          node.to,
          Decoration.replace({
            widget: new CheckboxWidget(checked, node.from, node.to),
          }),
        );
      }
    },
  });

  const text = view.state.doc.toString();
  for (const link of findWikiLinks(text)) {
    const openAt = text[link.from] === "!" ? link.from + 1 : link.from;
    hide(openAt, openAt + 2);
    hide(link.to - 2, link.to);
    add(link.from, link.to, Decoration.mark({ class: "md-link md-wiki" }));
  }

  const visible = ranges.filter((range) => {
    const replacement = Boolean((range.value.spec as { widget?: unknown }).widget);
    if (replacement) {
      return true;
    }
    return !imageRanges.some((image) => range.from < image.to && range.to > image.from);
  });

  try {
    return Decoration.set(visible, true);
  } catch {
    return Decoration.none;
  }
}

export function livePreview(filePath: string | null) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, filePath);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = buildDecorations(update.view, filePath);
        }
      }
    },
    { decorations: (value) => value.decorations },
  );
}

export function wikiClickHandler(
  onOpen: (target: string) => void,
  onOpenHref: (href: string) => void,
  modeOf: () => "live" | "source" = () => "live",
) {
  return EditorView.domEventHandlers({
    click(event, view) {
      const coords = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (coords == null) {
        return false;
      }
      const text = view.state.doc.toString();
      const wiki = wikiLinkAt(text, coords);
      const markdown = wiki ? null : markdownLinkAt(text, coords);
      if (!wiki && !markdown) {
        return false;
      }
      const modified = event.metaKey || event.ctrlKey;
      if (modeOf() === "source" && !modified) {
        return false;
      }
      const line = view.state.doc.lineAt(coords);
      const cursorLine = view.state.doc.lineAt(view.state.selection.main.head);
      if (!modified && line.number === cursorLine.number) {
        return false;
      }
      event.preventDefault();
      if (wiki) {
        onOpen(wiki.heading ? `${wiki.target}#${wiki.heading}` : wiki.target);
        return true;
      }
      if (markdown) {
        onOpenHref(markdown.href);
        return true;
      }
      return false;
    },
  });
}

export function shouldOpenMarkdownHref(href: string) {
  return isLocalMarkdownHref(href) || isExternalHref(href) || href.startsWith("#");
}

export const livePreviewTheme = EditorView.theme({
  ".md-mark": { opacity: "0.28" },
  ".md-h": { fontFamily: "var(--serif)", fontWeight: "700", letterSpacing: "-0.02em" },
  ".md-h1": { fontSize: "1.9em" },
  ".md-h2": { fontSize: "1.4em" },
  ".md-h3": { fontSize: "1.18em" },
  ".md-strong": { fontWeight: "700" },
  ".md-em": { fontStyle: "italic" },
  ".md-strike": { textDecoration: "line-through" },
  ".md-code": { fontFamily: "var(--mono)", fontSize: "0.92em", background: "var(--accent-soft)" },
  ".md-quote": { color: "var(--quote)" },
  ".md-table": { fontFamily: "var(--mono)", fontSize: "0.92em" },
  ".md-link": { color: "var(--accent)", textDecoration: "underline" },
  ".md-wiki": { cursor: "pointer" },
  ".md-frontmatter": { opacity: "0.55", fontFamily: "var(--mono)", fontSize: "12px" },
  ".md-task": { marginRight: "6px", verticalAlign: "middle" },
  ".md-image": { maxWidth: "100%", display: "block", margin: "8px 0" },
});
