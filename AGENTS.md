# AGENTS.md

## What this is

A static, browser-based comic reader. Reads `.cbz`, `.cbr`, `.cb7`,
`.cbt`, `.zip`, `.rar`, `.7z`, `.tar`, and `.pdf` locally. No build step,
no backend, no bundler. The repo root is the app; deploy it as-is to
GitHub Pages.

## Run it

```bash
cd /Users/marko/MCBMreader
python3 -m http.server 8000
# open http://localhost:8000/
```

ES modules need http(s); `file://` will not work.

## Files

- `index.html` - markup shell only, loads `style.css` and `js/app.js`
- `style.css` - all styles; theme vars on `:root`, light overrides on `html[data-theme=light]`
- `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`, `icon-maskable.png` - PWA manifest, service worker, icons
- `test-nofsa.html` - copy of `index.html` with the File System Access API deleted, for the nohandle flow
- `tools/make-fixtures.py` - builds the synthetic test cbz fixtures; `tools/recompress.py` - recompresses a cbz's JPEG pages to baseline q80, never growing the file
- `js/` - ES modules, entry point `app.js`, a strict DAG (no cycles). Leaves first: `util.js` (DOM refs, storage, toast), `state.js` (`V`, gens, bmarks), `idb.js` (IndexedDB), `actions.js` (late-bound cross-tier calls), `settings.js`, `zipcore.js` (zip parse/inflate shared with the worker, imports nothing), `archive.js` (cbz/cbr/pdf open), `dialog.js` (ask modal), `book.js` (current book model + per-file persistence). Mid: `decode.js` (dims, bitmaps, canvas LRU), `layout.js` (spreads, book geometry, transforms, `neededDecodeW`), `hud.js` (page label, progress, zoom badge, bookmark state). Features: `flip.js` (double-layout fold), `flow.js` (scroll mode), `thumbs.js` (slider, hover, grid), `view.js` (show/nav/bookmarks/slideshow), `zoom.js` (zoom/pan/gestures), `recents.js` (recent books list). Top: `ui.js` (panel, keys, HUD), `presets.js` (preset snapshots + menu), `files.js` (open/close/folder queues), `app.js` (boot). `zipworker.js` is a module worker, not part of the import DAG; it imports `zipcore.js` only.

Deploy the whole repo root together. `index.html` alone is not enough.

## Architecture

- Plain JS ES modules (`<script type="module">`), no frameworks, no build step, no bundler
- The import graph is a DAG: dependencies only point toward the leaves. Genuinely bidirectional runtime calls (a feature needing an orchestrator's function, e.g. thumbs grid calling `show`, view calling `openHandle`) go through `actions.js`: the owning top module assigns its function declarations at eval, callers invoke `actions.x()` from event handlers only. Never read `actions.*` at module top level.
- ZIP/CBZ parsed natively (EOCD + ZIP64 central directory, `DecompressionStream` for deflate) inside `zipworker.js`, a module worker: inflate and ZipCrypto decryption stay off the main thread. `zipcore.js` holds the zip machinery, shared by the worker and (potentially) the main thread. The worker serializes head requests (background indexing) and lets page blob requests jump the queue. Pages keep central-directory order. ZipCrypto is decrypted in JS with a password prompt; AES-encrypted entries get a clear unsupported error. Entries with compression methods other than stored/deflate are rejected at open.
- Double and scroll layouts paint from provisional page dims instead of waiting for the full index; the background index corrects pairing, cell size, and holder heights once it lands (`provFrame` in `view.js`, `enterFlow` in `flow.js`).
- RAR/CBR/CB7/CBT via `libarchive.js`, lazy-loaded from jsDelivr on first non-zip open. libarchive.js has no ranged extract, so page dims come from `ensureDims` and are persisted per file in IndexedDB (`dim:` keys) after first open; first open of a large cbr in double/scroll layout still decodes every page once.
- PDF via `pdfjs-dist`, lazy-loaded from jsDelivr on first `.pdf` open
- Both CDN deps are pinned versions. Keep them pinned.
- Lazy page decode through `createImageBitmap`; LRU caches for blobs, decoded canvases, and thumbnail previews. Scroll layout uses the same canvas LRU (larger cap) and batches width relayout per frame.
- `localStorage` for settings (`mreader.cfg`) and per-file state (`mreader.pos.`, `mreader.rot.`, `mreader.dir.`, `mreader.bmk.`, `mreader.layout.`, `mreader.fit.`, `mreader.off.` for pairing shift, `mreader.crop.`, `mreader.zoom.`, `mreader.wtn.`). Per-file keys are only written when the book is reopenable: a real handle, or a `nohandle` record on browsers without the File System Access API. Opening a book reads them back into `S`, so the global default follows the last book, same as direction. Any new per-file key must also go in `forgetRecent` in `recents.js`.
- Every new `S` key needs a default and a `normalizeSettings` entry. Presets snapshot all of `S` except `slideshow`/`preset`, so new keys ride along; old presets just lack them.
- Panel sections live in `<details class="grp">` groups (Reading, Controls, Display, More). Open state is chrome, stored in `mreader.grp`, not in `S`.
- Trim margins (`S.crop`): `decode.js` detects margins on a 400px decode and stores fractions per page (`crop:` idb keys, `{v:1,a:[...]}`). `rotatedDims` returns trimmed dims, so every layout picks it up. Toggling must go through `applyCrop` in `ui.js` (clears canvases, pairs, thumbs). Persisted `t:` thumbs stay full-page and get trimmed when shown.
- `ensureAllDims` shows the `#idxbadge` "Indexing pages" counter after 300ms.
- Folder queue: `book.js` tracks the open book's slot (`setDirPos`), falling back to a name match for queues restored at boot. `collectArchives` in `files.js` walks a picked directory. Books reach Continue reading only by being opened: a book writes its recent record (with cover) when it opens.
- Home chrome prefs live in plain localStorage, not `S`: `mreader.acc` (`{a,o}` for `--acc`/`--onacc`), set from the swatches in the panel's Display group. `mreader.touchhint` gates the one-time touch-gesture toast shown after the first open on coarse pointers. The inline head script applies theme + accent before first paint. `niceTitle`/`nameHue` in `util.js` drive display names and spine colors. A record's `hidden` flag drops it from Continue reading; hiding is one-way, there is no unhide UI.
- Back stack (`view.js`): `jump()` records big jumps (go to page, grid, bookmarks, Home/End, slider drags). Plain page turns are not recorded. Cleared per book in `resetFlip`.
- Share target: `sw.js` takes the POST to `share`, parks the file in the `mreader-share` cache and redirects to `?shared=1`; `app.js` picks it up and deletes it. `?src=` also takes `&page=N` (1-based).
- Chrome theme is `data-theme` on `<html>` (`dark`/`light`), persisted as `mreader.theme`, booted by an inline script in `index.html` head and switched from the welcome screen button or the panel's Theme segment. Absent a saved choice it derives from `S.bg === 'white'`. `S.bg` only paints the reading backdrop; it must not set chrome vars again (that coupling was removed). Theme is app chrome, not part of `S`, so presets do not snapshot it.
- IndexedDB (`mreader` db v2: `handles` store for file handles, recent metadata, cover thumbnails, page dims (`dim:` keys), trim margins (`crop:` keys), and the folder queue (`dirqueue`); `thumbs` store for persisted page thumbs). v1 `t:` keys migrate on upgrade.
- `window.__reader` is a small test hook: `openBlob`, `S`, `V`, `pages`, `show`, `next`, `prev`, etc. For handle-backed opens in tests, `await import('/js/files.js')` returns the live module, and `openFile(file, { kind: 'file', name, getFile })` exercises the per-file paths.

## Browser constraints (real, don't paper over them)

- File System Access API features (file handles, folder open, PWA file handler) are Chromium-only.
- Brave disables it by default: `brave://flags/#file-system-access-api`, then relaunch.
- Safari and Firefox store `nohandle` recents instead: same record shape minus the handle, and clicking one re-picks the file, which claims the stored state when the `fileKey` matches. `test-nofsa.html` is a copy of `index.html` plus a head script that deletes the API before load; regenerate it from `index.html` after markup changes.
- The welcome screen shows Continue reading once a book record exists: `.haslib` top-aligns the hero and reveals the strip. `renderRecents` in `recents.js` is the refresh point, so the home stays in sync on open, close, and remove.
- A raw `File` object can't survive a refresh. Reopening always needs one user click unless the browser still holds a handle grant.

## Conventions

- Keep it buildless. ES modules are fine; do not add a bundler, framework, or npm dependencies without asking.
- Match the existing style: compact, no comments unless the code genuinely needs explanation, `var` names like `S` (settings) / `V` (view state).
- UI uses theme vars (`--fg`, `--dim`, `--line`, `--acc`, `--panel`, `--bg`, `--cardbg`, `--welbg`). New UI must follow the same vars so it works on all backgrounds and both themes.
- No copyrighted artwork or images anywhere in the project. CSS and generated assets only.
- The reader must stay fully client-side. Files never leave the browser.
- `localStorage` and IndexedDB payloads can be hand-edited or corrupt. Parse defensively; a bad value must never keep the app from booting or opening a book.

## Testing

- Verify changes in a real browser, not just by reading the code.
- Preferred: the `chrome-devtools` MCP (navigate, `evaluate_script`, `take_screenshot`, `list_console_messages`).
- Fallback: headless Brave:
  `"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" --headless --disable-gpu --screenshot=/tmp/shot.png --window-size=1440,900 http://localhost:8000/`
- Console must be clean after changes.
- For end-to-end tests, build a synthetic `.cbz` with Python's `zipfile`, load it via `?src=test.cbz`, and delete it after.
- `?src=<url>` loads a remote archive (needs CORS on the host). Handy for tests.
- After editing, hard-refresh. The service worker fetches same-origin files with `cache: 'no-cache'` so modules revalidate, but a load the worker does not control yet can still get stale modules from the disk cache. A fresh isolated browser context avoids it in tests.
- Page-turn tests: freeze the flip by overriding `performance.now` and `requestAnimationFrame` with a fixed clock, then compare page rects at the first and last frame against the resting spreads.

## Writing rules (docs, comments, commit messages, UI copy)

No AI slop. Specifically:

- No em dashes or en dashes, ever, in anything: docs, comments, commit messages, UI copy, README. Use commas, colons, or periods.
- No buzzwords or marketing adjectives: "seamless", "robust", "leverage", "elevate", "cutting-edge", "powerful", "blazing". Say what it actually does.
- No filler: "It's important to note", "In today's world", "Whether you're X or Y", "Buckle up".
- No exclamation marks.
- Short sentences. Concrete verbs. If a word adds nothing, cut it.
- Don't narrate code in comments. Explain intent only when non-obvious.
- Don't add comments, docstrings, or README sections unless asked.
- Match the user's voice: direct, lowercase-tolerant, no fluff.

## Git

- Repo: `github.com/markoshaq/MCBMreader` (private). The user deploys to GitHub Pages manually.
- Do not commit, push, tag, or open PRs unless explicitly asked.
- Commit messages: short imperative subject, no trailers, no boilerplate.
- NEVER add AI attribution: no "Generated with", "Co-Authored-By", tool or model names, or bot identities in commits, tags, PRs, or code comments.

<!-- antislop:start -->
## antislop
For UI, copy, people, mobile layout, or code comments work, read `~/.config/devin/skills/antislop/SKILL.md` (core) and then the skill for the task:
- UI / visual: `~/.config/devin/skills/antislop-ui/SKILL.md`
- Copy & text: `~/.config/devin/skills/antislop-copywriting/SKILL.md`
- People: `~/.config/devin/skills/antislop-human/SKILL.md`
- Mobile / responsive: `~/.config/devin/skills/antislop-layoutmobile/SKILL.md`
- Code comments: `~/.config/devin/skills/antislop-code/SKILL.md`
Before starting, follow the core's "Two Usage Modes" section in strict order: explicit session instruction first, then global preference, then ask. A session instruction always wins. For a resolved mode, say `antislop active: <mode> (session override).` or `antislop active: <mode> (global preference).` once before presenting findings or making edits, using the actual mode and source. Acknowledging the user's request without naming the source does not replace this notice.
Only an explicit choice of antislop during or after selects a session mode. A request to review, audit, or avoid file edits does not select a mode; read the global preference in that case. Another skill's mode does not select antislop's mode.
If the mode is unresolved, ask during/after and end the response; wait for the answer before any UI review, planning, or concept. For read-only tasks, put the active-mode notice only at the start of the final answer, never in progress messages. For editing tasks, announce before the first edit and omit it from the final answer.
To update antislop later: download `antislop.md` again, or run `npx antislop-ai --update` if it was installed as skill folders.
<!-- antislop:end -->
