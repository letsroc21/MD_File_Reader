import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import MarkdownEditor, { type MarkdownEditorHandle } from "./editor/MarkdownEditor";
import ReadingView from "./reading/ReadingView";
import { splitFrontMatter } from "./reading/frontMatter";
import { renderExportDocument, renderReadingHtml } from "./reading/render";
import { parseHeadings, slugify, splitWikiTarget } from "./headings";
import { countWords } from "./wordCount";
import { isExternalHref, isLocalMarkdownHref } from "./wiki";
import {
  cancelQuit,
  checkForUpdate,
  clearRecent,
  listRecent,
  openBlankWindow,
  openExternal,
  openInNewWindow,
  pickExportPath,
  pickFile,
  pickSavePath,
  printDocument,
  readDocument,
  registerWindow,
  removeRecent,
  resolveNote,
  revealInFinder,
  setNativeTheme,
  setWindowDirty,
  setWindowOccupied,
  setWindowPath,
  unsavedDialog,
  watchFile,
  writeDocument,
  writeExport,
} from "./api";
import { applyThemeToDocument, readStoredTheme, THEME_KEY, THEMES, VIEW_KEY, type Theme } from "./theme";

type ViewMode = "live" | "source" | "reading";
type SaveState = "saved" | "edited" | "idle";

const AUTOSAVE_KEY = "md-file-reader-autosave";

function fileName(path: string | null) {
  if (!path) {
    return "Untitled";
  }
  return path.split(/[/\\]/).pop() || path;
}

function queryFile() {
  const params = new URLSearchParams(window.location.search);
  const file = params.get("file");
  if (!file) {
    return null;
  }
  try {
    return decodeURIComponent(file);
  } catch {
    return file;
  }
}

function readStoredView(): ViewMode {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === "live" || saved === "source" || saved === "reading") {
      return saved;
    }
  } catch {
    // ignore
  }
  return "live";
}

function readStoredAutosave() {
  try {
    return localStorage.getItem(AUTOSAVE_KEY) !== "0";
  } catch {
    return true;
  }
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const [view, setView] = useState<ViewMode>(() => readStoredView());
  const [path, setPath] = useState<string | null>(queryFile());
  const [text, setText] = useState("");
  const [lineEnding, setLineEnding] = useState("lf");
  const [trailingNewline, setTrailingNewline] = useState(true);
  const [docId, setDocId] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [recent, setRecent] = useState<string[]>([]);
  const [diskBanner, setDiskBanner] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [booting, setBooting] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [autosave, setAutosave] = useState(readStoredAutosave);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [scrollToId, setScrollToId] = useState<string | null>(null);
  const [linkPrompt, setLinkPrompt] = useState(false);
  const dirtyRef = useRef(false);
  const textRef = useRef("");
  const pathRef = useRef<string | null>(path);
  const autosaveTimer = useRef<number | null>(null);
  const printAfterReading = useRef(false);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const pendingHeading = useRef<string | null>(null);
  const linkResolver = useRef<((value: string | null) => void) | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const saveLock = useRef(Promise.resolve());
  const viewRef = useRef(view);

  pathRef.current = path;
  viewRef.current = view;

  const hasDocument = path !== null || text.length > 0 || dirty || docId > 0;

  useEffect(() => {
    setWindowOccupied(hasDocument).catch(() => undefined);
  }, [hasDocument]);

  useEffect(() => {
    applyThemeToDocument(theme);
    localStorage.setItem(THEME_KEY, theme);
    setNativeTheme(theme === "night").catch(() => undefined);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(VIEW_KEY, view);
  }, [view]);

  useEffect(() => {
    localStorage.setItem(AUTOSAVE_KEY, autosave ? "1" : "0");
  }, [autosave]);

  const markDirty = useCallback((next: string) => {
    textRef.current = next;
    dirtyRef.current = true;
    setText(next);
    setDirty(true);
    setSaveState("edited");
    setWindowDirty(true).catch(() => undefined);
  }, []);

  const applyLoadedDocument = useCallback((doc: { path: string; text: string; lineEnding: string; trailingNewline: boolean }, remount: boolean) => {
    const snapshot = remount ? null : editorRef.current?.getSelection();
    setPath(doc.path);
    pathRef.current = doc.path;
    setText(doc.text);
    textRef.current = doc.text;
    setLineEnding(doc.lineEnding);
    setTrailingNewline(doc.trailingNewline);
    setDirty(false);
    dirtyRef.current = false;
    setSaveState("saved");
    setDiskBanner(false);
    setErrorBanner(null);
    setWindowDirty(false).catch(() => undefined);
    setWindowPath(doc.path).catch(() => undefined);
    try {
      getCurrentWindow().setTitle(fileName(doc.path)).catch(() => undefined);
    } catch {
      /* not in Tauri */
    }
    if (remount) {
      setDocId((id) => id + 1);
    } else {
      editorRef.current?.setText(doc.text);
      if (snapshot) {
        requestAnimationFrame(() => {
          editorRef.current?.restoreSelection(snapshot.from, snapshot.to, snapshot.scrollTop);
        });
      }
    }
  }, []);

  const loadPath = useCallback(async (nextPath: string, inPlace = true) => {
    if (!inPlace && hasDocument) {
      await openInNewWindow(nextPath);
      return;
    }
    try {
      const doc = await readDocument(nextPath);
      const remount = pathRef.current !== doc.path || docId === 0;
      applyLoadedDocument(doc, remount);
      await watchFile(doc.path).catch((error) => {
        setErrorBanner(error instanceof Error ? error.message : String(error));
      });
      const heading = pendingHeading.current;
      pendingHeading.current = null;
      if (heading) {
        const slug = slugify(heading);
        setScrollToId(slug);
        requestAnimationFrame(() => {
          const match = parseHeadings(doc.text).find((item) => item.slug === slug || slugify(item.text) === slug);
          if (match) {
            editorRef.current?.scrollToLine(match.line);
          }
        });
      }
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    }
  }, [applyLoadedDocument, docId, hasDocument]);

  const openNote = useCallback(async (target: string) => {
    const { note, heading } = splitWikiTarget(target);
    const local = note || pathRef.current || "";
    if (!note && heading) {
      const slug = slugify(heading);
      setScrollToId(slug);
      const match = parseHeadings(textRef.current).find((item) => item.slug === slug);
      if (match) {
        editorRef.current?.scrollToLine(match.line);
      }
      return;
    }
    pendingHeading.current = heading || null;
    const resolved = await resolveNote(pathRef.current, local).catch(() => null);
    if (!resolved) {
      pendingHeading.current = null;
      setErrorBanner(`Could not find “${note}” in this folder.`);
      return;
    }
    if (resolved === pathRef.current && heading) {
      pendingHeading.current = null;
      const slug = slugify(heading);
      setScrollToId(slug);
      const match = parseHeadings(textRef.current).find((item) => item.slug === slug);
      if (match) {
        editorRef.current?.scrollToLine(match.line);
      }
      return;
    }
    await loadPath(resolved, true);
  }, [loadPath]);

  const openHref = useCallback(async (href: string) => {
    if (href.startsWith("#")) {
      const slug = slugify(href.slice(1));
      setScrollToId(slug);
      const match = parseHeadings(textRef.current).find((item) => item.slug === slug);
      if (match) {
        editorRef.current?.scrollToLine(match.line);
      }
      return;
    }
    if (isExternalHref(href)) {
      await openExternal(href).catch((error) => {
        setErrorBanner(error instanceof Error ? error.message : String(error));
      });
      return;
    }
    if (isLocalMarkdownHref(href) || href) {
      await openNote(href);
    }
  }, [openNote]);

  const save = useCallback(async (saveAs = false) => {
    const run = saveLock.current.then(async () => {
      let target = pathRef.current;
      if (!target || saveAs) {
        const picked = await pickSavePath(fileName(target));
        if (!picked) {
          return false;
        }
        target = picked;
      }
      try {
        await writeDocument({
          path: target,
          text: textRef.current,
          lineEnding,
          trailingNewline,
        });
      } catch (error) {
        setErrorBanner(error instanceof Error ? error.message : String(error));
        setSaveState("edited");
        return false;
      }
      setPath(target);
      pathRef.current = target;
      setDirty(false);
      dirtyRef.current = false;
      setSaveState("saved");
      setErrorBanner(null);
      setWindowDirty(false).catch(() => undefined);
      setWindowPath(target).catch(() => undefined);
      try {
        getCurrentWindow().setTitle(fileName(target)).catch(() => undefined);
      } catch {
        /* not in Tauri */
      }
      await watchFile(target).catch(() => undefined);
      return true;
    });
    saveLock.current = run.then(() => undefined, () => undefined);
    return run;
  }, [lineEnding, trailingNewline]);

  useEffect(() => {
    if (!autosave || !path || !dirty) {
      return;
    }
    if (autosaveTimer.current) {
      window.clearTimeout(autosaveTimer.current);
    }
    autosaveTimer.current = window.setTimeout(() => {
      save(false).catch(() => undefined);
    }, 1500);
    return () => {
      if (autosaveTimer.current) {
        window.clearTimeout(autosaveTimer.current);
      }
    };
  }, [autosave, dirty, path, text, save]);

  useEffect(() => {
    const onBlur = () => {
      if (autosave && pathRef.current && dirtyRef.current) {
        save(false).catch(() => undefined);
      }
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [autosave, save]);

  const confirmClose = useCallback(async () => {
    const untitled = !pathRef.current;
    if (!dirtyRef.current && !untitled) {
      return true;
    }
    if (!dirtyRef.current && untitled && !textRef.current.trim()) {
      return true;
    }
    if (!dirtyRef.current && pathRef.current) {
      return true;
    }
    const result = await unsavedDialog(fileName(pathRef.current));
    if (result === "cancel") {
      return false;
    }
    if (result === "save") {
      return save(false);
    }
    return true;
  }, [save]);

  async function handleOpen() {
    const picked = await pickFile();
    if (!picked) {
      return;
    }
    await loadPath(picked, !hasDocument);
  }

  async function handleNew() {
    if (hasDocument) {
      await openBlankWindow();
      return;
    }
    setPath(null);
    pathRef.current = null;
    setText("");
    textRef.current = "";
    setDirty(false);
    dirtyRef.current = false;
    setDocId((id) => id + 1);
    setSaveState("idle");
  }

  async function handleCheckUpdates() {
    if (checkingUpdate) {
      return;
    }
    setCheckingUpdate(true);
    try {
      await checkForUpdate();
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handlePrint() {
    if (view === "reading") {
      await printDocument().catch((error) => {
        setErrorBanner(error instanceof Error ? error.message : String(error));
      });
      return;
    }
    printAfterReading.current = true;
    setView("reading");
  }

  async function handleExportHtml() {
    const { raw, body } = splitFrontMatter(textRef.current || "");
    const source = body.trim() ? body : raw !== null ? "" : "";
    const article = renderReadingHtml(source || "<p></p>", pathRef.current, convertFileSrc);
    const html = renderExportDocument(fileName(pathRef.current), article);
    const picked = await pickExportPath(`${fileName(pathRef.current).replace(/\.[^.]+$/, "") || "Untitled"}.html`);
    if (!picked) {
      return;
    }
    try {
      await writeExport(picked, html);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleReveal() {
    if (!pathRef.current) {
      return;
    }
    await revealInFinder(pathRef.current).catch((error) => {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    });
  }

  async function handleCopyPath() {
    if (!pathRef.current) {
      return;
    }
    try {
      await navigator.clipboard.writeText(pathRef.current);
    } catch (error) {
      setErrorBanner(error instanceof Error ? error.message : String(error));
    }
  }

  function askUrl() {
    setLinkPrompt(true);
    return new Promise<string | null>((resolve) => {
      linkResolver.current = resolve;
    });
  }

  function closeLinkPrompt(value: string | null) {
    setLinkPrompt(false);
    linkResolver.current?.(value);
    linkResolver.current = null;
  }

  const confirmCloseRef = useRef(confirmClose);
  const loadPathRef = useRef(loadPath);
  const handleOpenRef = useRef(handleOpen);
  const handleNewRef = useRef(handleNew);
  const handlePrintRef = useRef(handlePrint);
  const handleExportRef = useRef(handleExportHtml);
  const handleRevealRef = useRef(handleReveal);
  const saveRef = useRef(save);
  confirmCloseRef.current = confirmClose;
  loadPathRef.current = loadPath;
  handleOpenRef.current = handleOpen;
  handleNewRef.current = handleNew;
  handlePrintRef.current = handlePrint;
  handleExportRef.current = handleExportHtml;
  handleRevealRef.current = handleReveal;
  saveRef.current = save;

  useEffect(() => {
    if (view !== "reading" || !printAfterReading.current) {
      return;
    }
    printAfterReading.current = false;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!cancelled) {
          printDocument().catch(() => undefined);
        }
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [view]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      if (event.key === "s") {
        event.preventDefault();
        saveRef.current(event.shiftKey);
      } else if (event.key === "o") {
        event.preventDefault();
        handleOpenRef.current();
      } else if (event.key === "n") {
        event.preventDefault();
        handleNewRef.current();
      } else if (event.key === "p") {
        event.preventDefault();
        handlePrintRef.current();
      } else if (event.key === "f") {
        if (view === "reading") {
          event.preventDefault();
          setView("live");
          requestAnimationFrame(() => editorRef.current?.openSearch());
        }
      } else if (event.key === "1") {
        setView("live");
      } else if (event.key === "2") {
        setView("source");
      } else if (event.key === "3") {
        setView("reading");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

  useEffect(() => {
    let current;
    try {
      current = getCurrentWindow();
    } catch {
      setBooting(false);
      return;
    }
    if (!("__TAURI_INTERNALS__" in window)) {
      setBooting(false);
      return;
    }
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    (async () => {
      cleanups.push(await current.onCloseRequested(async (event) => {
        event.preventDefault();
        if (await confirmCloseRef.current()) {
          await current.destroy();
        }
      }));

      cleanups.push(await current.listen<string>("open-file", async (event) => {
        if (!event.payload) {
          return;
        }
        await loadPathRef.current(event.payload, true);
      }));

      cleanups.push(await current.listen("quit-requested", async () => {
        if (await confirmCloseRef.current()) {
          await current.destroy();
        } else {
          await cancelQuit();
        }
      }));

      cleanups.push(await current.listen<string>("menu-action", async (event) => {
        switch (event.payload) {
          case "new":
            await handleNewRef.current();
            break;
          case "open":
            await handleOpenRef.current();
            break;
          case "save":
            await saveRef.current(false);
            break;
          case "save-as":
            await saveRef.current(true);
            break;
          case "print":
            await handlePrintRef.current();
            break;
          case "export-html":
            await handleExportRef.current();
            break;
          case "reveal":
            await handleRevealRef.current();
            break;
          case "check-updates":
            await checkForUpdate().catch((error) => {
              setErrorBanner(error instanceof Error ? error.message : String(error));
            });
            break;
          case "find":
            if (viewRef.current === "reading") {
              setView("live");
            }
            requestAnimationFrame(() => editorRef.current?.openSearch());
            break;
          default:
            break;
        }
      }));

      cleanups.push(await listen<string>("file-changed", async (event) => {
        if (event.payload !== pathRef.current) {
          return;
        }
        if (!dirtyRef.current) {
          await loadPathRef.current(event.payload, true);
        } else {
          setDiskBanner(true);
        }
      }));

      cleanups.push(await listen<string[]>("recent-changed", (event) => {
        setRecent(event.payload);
      }));

      cleanups.push(await current.onDragDropEvent(async (event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setDragOver(true);
          return;
        }
        if (event.payload.type === "leave") {
          setDragOver(false);
          return;
        }
        if (event.payload.type !== "drop") {
          return;
        }
        setDragOver(false);
        const files = event.payload.paths.filter((item) =>
          /\.(md|markdown|mdown|mkd|txt)$/i.test(item),
        );
        if (!files.length) {
          return;
        }
        const [first, ...rest] = files;
        await loadPathRef.current(first, !pathRef.current && !textRef.current);
        for (const extra of rest) {
          await openInNewWindow(extra);
        }
      }));

      if (cancelled) {
        return;
      }

      listRecent().then(setRecent).catch(() => undefined);
      const files = await registerWindow().catch(() => [] as string[]);
      if (cancelled) {
        return;
      }
      const toOpen = files[0] || queryFile();
      if (toOpen) {
        await loadPathRef.current(toOpen, true);
      }
      setBooting(false);
      void checkForUpdate(true).catch(() => undefined);
    })().catch(() => {
      setBooting(false);
    });

    return () => {
      cancelled = true;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, []);

  useEffect(() => {
    if (linkPrompt) {
      linkInputRef.current?.focus();
    }
  }, [linkPrompt]);

  const recentNames = useMemo(
    () => recent.map((item) => ({ path: item, name: fileName(item) })),
    [recent],
  );
  const headings = useMemo(() => parseHeadings(text), [text]);
  const words = useMemo(() => countWords(text), [text]);

  const showStart = !booting && !hasDocument && !queryFile();

  return (
    <div className={`app view-${view}${dragOver ? " is-dragover" : ""}`}>
      <header className="chrome" data-tauri-drag-region="deep">
        <div className="chrome-title">
          <span className="app-name-row">
            <span className="app-name">MD File Reader</span>
            <button type="button" className="title-update" onClick={handleCheckUpdates} disabled={checkingUpdate}>
              {checkingUpdate ? "Checking…" : "Updates"}
            </button>
          </span>
          <span className="file-name">
            {fileName(path)}
            <span className={`save-pill save-${saveState}`}>
              {saveState === "edited" ? "Edited" : saveState === "saved" ? "Saved" : ""}
            </span>
            {hasDocument ? <span className="word-count">{words} words</span> : null}
          </span>
        </div>
        <div className="chrome-actions">
          <button type="button" onClick={handleNew}>New</button>
          <button type="button" onClick={handleOpen}>Open</button>
          <button type="button" onClick={() => save(false)}>Save</button>
          <button type="button" onClick={handlePrint}>Print</button>
          <button type="button" onClick={() => setOutlineOpen((open) => !open)} disabled={!hasDocument}>
            Outline
          </button>
          <button
            type="button"
            className={autosave ? "is-active-toggle" : ""}
            onClick={() => setAutosave((value) => !value)}
            aria-pressed={autosave}
          >
            Autosave
          </button>
          <div className="mode-switch" role="group" aria-label="View mode">
            <button type="button" className={view === "live" ? "is-active" : ""} aria-pressed={view === "live"} onClick={() => setView("live")}>Live</button>
            <button type="button" className={view === "source" ? "is-active" : ""} aria-pressed={view === "source"} onClick={() => setView("source")}>Source</button>
            <button type="button" className={view === "reading" ? "is-active" : ""} aria-pressed={view === "reading"} onClick={() => setView("reading")}>Reading</button>
          </div>
          <div className="theme-switch" role="group" aria-label="Theme">
            {THEMES.map((name) => (
              <button
                key={name}
                type="button"
                className={`theme-swatch theme-swatch-${name}${theme === name ? " is-active" : ""}`}
                onClick={() => setTheme(name)}
                title={name[0].toUpperCase() + name.slice(1)}
                aria-label={`${name} theme`}
                aria-pressed={theme === name}
              />
            ))}
          </div>
        </div>
      </header>

      {diskBanner ? (
        <div className="banner" role="alert">
          File changed on disk
          <button type="button" onClick={() => path && loadPath(path, true)}>Reload</button>
          <button type="button" onClick={() => setDiskBanner(false)}>Keep mine</button>
        </div>
      ) : null}

      {errorBanner ? (
        <div className="banner banner-error" role="alert">
          {errorBanner}
          <button type="button" onClick={() => setErrorBanner(null)}>Dismiss</button>
        </div>
      ) : null}

      <main className="workspace">
        {showStart ? (
          <section className="start">
            <h1>Open a Markdown file</h1>
            <p>Double-click a `.md` file in Finder, drop one here, or pick from recent files.</p>
            <button type="button" className="start-open" onClick={handleOpen}>Open…</button>
            <button type="button" className="start-update" onClick={handleCheckUpdates} disabled={checkingUpdate}>
              {checkingUpdate ? "Checking GitHub…" : "Check for updates"}
            </button>
            {recentNames.length ? (
              <div className="recent">
                <div className="pane-label">Recent</div>
                {recentNames.map((item) => (
                  <div key={item.path} className="recent-row">
                    <button type="button" className="recent-item" onClick={() => loadPath(item.path, true)}>
                      {item.name}
                      <span>{item.path}</span>
                    </button>
                    <button
                      type="button"
                      className="recent-remove"
                      onClick={() => removeRecent(item.path).catch(() => undefined)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => clearRecent()}>Clear recent</button>
              </div>
            ) : null}
          </section>
        ) : booting && !hasDocument ? (
          <section className="start">
            <p>Opening…</p>
          </section>
        ) : (
          <div className={`document-layout${outlineOpen ? " has-outline" : ""}`}>
            {outlineOpen ? (
              <nav className="outline" aria-label="Document outline">
                {headings.length ? headings.map((heading) => (
                  <button
                    key={`${heading.slug}-${heading.line}`}
                    type="button"
                    className={`outline-item outline-l${heading.level}`}
                    onClick={() => {
                      setScrollToId(heading.slug);
                      editorRef.current?.scrollToLine(heading.line);
                    }}
                  >
                    {heading.text}
                  </button>
                )) : <p className="outline-empty">No headings</p>}
                {path ? (
                  <div className="outline-actions">
                    <button type="button" onClick={handleReveal}>Reveal in Finder</button>
                    <button type="button" onClick={handleCopyPath}>Copy path</button>
                    <button type="button" onClick={handleExportHtml}>Export HTML</button>
                  </div>
                ) : (
                  <div className="outline-actions">
                    <button type="button" onClick={handleExportHtml}>Export HTML</button>
                  </div>
                )}
              </nav>
            ) : null}
            <div className="document-main">
              <div className={`page editor-page${view === "reading" ? " is-hidden" : ""}`}>
                <MarkdownEditor
                  key={docId}
                  ref={editorRef}
                  initialText={text}
                  mode={view === "source" ? "source" : "live"}
                  filePath={path}
                  onChange={markDirty}
                  onOpenNote={openNote}
                  onOpenHref={openHref}
                  onAskUrl={askUrl}
                />
              </div>
              {view === "reading" ? (
                <ReadingView
                  text={text}
                  filePath={path}
                  scrollToId={scrollToId}
                  onOpenNote={openNote}
                  onOpenExternal={(url) => {
                    openExternal(url).catch((error) => {
                      setErrorBanner(error instanceof Error ? error.message : String(error));
                    });
                  }}
                />
              ) : null}
            </div>
          </div>
        )}
      </main>

      {linkPrompt ? (
        <div className="prompt-backdrop">
          <form
            className="prompt-card"
            onSubmit={(event) => {
              event.preventDefault();
              const value = linkInputRef.current?.value.trim() || "";
              closeLinkPrompt(value || null);
            }}
          >
            <label>
              Link URL
              <input ref={linkInputRef} type="url" defaultValue="https://" />
            </label>
            <div className="prompt-actions">
              <button type="button" onClick={() => closeLinkPrompt(null)}>Cancel</button>
              <button type="submit">Insert</button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
