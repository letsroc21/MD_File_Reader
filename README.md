# MD File Reader

A small macOS app for reading and writing Markdown files. Double-click a `.md` file in Finder and it opens here — rendered, editable, and saved back as the same text.

This is a Tauri 2 app. The editor keeps the **raw Markdown buffer** as the source of truth, so opening and saving without edits does not rewrite the file.

## Test

```bash
npm run test:all
```

That typechecks the frontend, runs the Vitest suite, and runs the Rust unit tests.

## Run it

You need Rust (`rustup`) and Xcode command-line tools.

```bash
npm install
npm run dev
```

## Make it the default .md app

```bash
npm run dist
```

That builds `src-tauri/target/release/bundle/macos/MD File Reader.app`. Copy it to `/Applications`. Local signed builds use `~/.tauri/md-file-reader.key`.

Then in Finder: select any `.md` file → **Get Info** → **Open with** → **MD File Reader** → **Change All**.

If macOS blocks the first launch, right-click the app → **Open**, or run:

```bash
xattr -cr "/Applications/MD File Reader.app"
```

Finder spacebar preview is separate; [QLMarkdown](https://github.com/sbarex/QLMarkdown) covers that.

## Views

- **Live** (`Cmd+1`) — Obsidian-style live preview over the raw text
- **Source** (`Cmd+2`) — plain Markdown
- **Reading** (`Cmd+3`) — read-only rendered HTML, also used for Print / Save as PDF (`Cmd+P`)

Themes: Paper, Sepia, Night. Autosave is on for files that already have a path.

Wiki links (`[[Note]]`, `[[Note|alias]]`) open a Markdown file in the same folder. Click in Reading; click in Live unless the cursor is on that line; Cmd-click in Source.

## Updates

Pushes to `main` run tests, then publish a signed GitHub Release with updater artifacts. The Dock app checks that release on launch and from **Updates**. If a newer version is available, it can download, install, and relaunch.

The first updater-enabled build still has to be installed once by hand. After that, later releases can update the installed app.

The signing private key stays in `~/.tauri/md-file-reader.key` and in the GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY`. Do not commit that key.

`samples/fidelity.md` is the round-trip test file (front matter, tables, task lists, raw HTML, footnotes).
