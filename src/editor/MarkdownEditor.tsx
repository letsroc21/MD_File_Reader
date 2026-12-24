import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { livePreview, livePreviewTheme, wikiClickHandler } from "./livePreview";
import { markdownShortcuts } from "./shortcuts";

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "700" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "var(--mono)" },
  { tag: tags.meta, opacity: 0.6 },
]);

export type MarkdownEditorHandle = {
  setText: (text: string) => void;
  getSelection: () => { from: number; to: number; scrollTop: number };
  restoreSelection: (from: number, to: number, scrollTop: number) => void;
  scrollToLine: (line: number) => void;
  openSearch: () => void;
};

type MarkdownEditorProps = {
  initialText: string;
  mode: "live" | "source";
  filePath: string | null;
  onChange: (text: string) => void;
  onOpenNote?: (target: string) => void;
  onOpenHref?: (href: string) => void;
  onAskUrl?: () => Promise<string | null>;
};

const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor(
  { initialText, mode, filePath, onChange, onOpenNote, onOpenHref, onAskUrl },
  ref,
) {
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const previewConf = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onOpenNoteRef = useRef(onOpenNote);
  const onOpenHrefRef = useRef(onOpenHref);
  const onAskUrlRef = useRef(onAskUrl);
  const modeRef = useRef(mode);
  const filePathRef = useRef(filePath);
  const silentRef = useRef(false);
  onChangeRef.current = onChange;
  onOpenNoteRef.current = onOpenNote;
  onOpenHrefRef.current = onOpenHref;
  onAskUrlRef.current = onAskUrl;
  modeRef.current = mode;
  filePathRef.current = filePath;

  useImperativeHandle(ref, () => ({
    setText(text: string) {
      const view = viewRef.current;
      if (!view || view.state.doc.toString() === text) {
        return;
      }
      silentRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
      silentRef.current = false;
    },
    getSelection() {
      const view = viewRef.current;
      if (!view) {
        return { from: 0, to: 0, scrollTop: 0 };
      }
      const range = view.state.selection.main;
      return { from: range.from, to: range.to, scrollTop: view.scrollDOM.scrollTop };
    },
    restoreSelection(from: number, to: number, scrollTop: number) {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const max = view.state.doc.length;
      view.dispatch({
        selection: EditorSelection.range(Math.min(from, max), Math.min(to, max)),
      });
      view.scrollDOM.scrollTop = scrollTop;
    },
    scrollToLine(line: number) {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
      view.dispatch({
        selection: EditorSelection.cursor(target.from),
        effects: EditorView.scrollIntoView(target.from, { y: "start" }),
      });
      view.focus();
    },
    openSearch() {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      view.focus();
      openSearchPanel(view);
    },
  }));

  useEffect(() => {
    if (!parentRef.current) {
      return;
    }

    try {
      const view = new EditorView({
        state: EditorState.create({
          doc: initialText,
          extensions: [
            history(),
            markdown({ base: markdownLanguage, codeLanguages: languages }),
            lineNumbers(),
            placeholder("Start writing Markdown…"),
            search({ top: true }),
            highlightSelectionMatches(),
            keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
            markdownShortcuts(() => onAskUrlRef.current?.() ?? Promise.resolve(null)),
            wikiClickHandler(
              (target) => onOpenNoteRef.current?.(target),
              (href) => onOpenHrefRef.current?.(href),
              () => modeRef.current,
            ),
            syntaxHighlighting(markdownHighlight),
            syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
            EditorView.lineWrapping,
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !silentRef.current) {
                onChangeRef.current(update.state.doc.toString());
              }
            }),
            EditorView.theme({
              "&": {
                height: "100%",
                background: "transparent",
                color: "var(--ink)",
                fontSize: "16px",
              },
              ".cm-scroller": {
                fontFamily: "var(--serif)",
                lineHeight: "1.65",
              },
              ".cm-content": { padding: "28px 8px 48px" },
              ".cm-gutters": {
                background: "transparent",
                border: "none",
                color: "var(--muted)",
              },
              "&.cm-focused": { outline: "none" },
            }),
            previewConf.current.of(
              mode === "live" ? [livePreview(filePathRef.current), livePreviewTheme] : [],
            ),
          ],
        }),
        parent: parentRef.current,
      });

      viewRef.current = view;
      return () => {
        view.destroy();
        viewRef.current = null;
      };
    } catch (error) {
      parentRef.current.textContent = initialText || String(error);
      return undefined;
    }
    // Recreate only when a new document is loaded (parent should set key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: previewConf.current.reconfigure(
        mode === "live" ? [livePreview(filePath), livePreviewTheme] : [],
      ),
    });
    parentRef.current?.classList.toggle("mode-source", mode === "source");
  }, [mode, filePath]);

  return <div ref={parentRef} className={`cm-host mode-${mode}`} />;
});

export default MarkdownEditor;
