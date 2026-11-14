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
- `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png` - PWA manifest, service worker, icons
- `js/` - ES modules, entry point `app.js`, a strict DAG (no cycles). Leaves first: `util.js` (DOM refs, storage, toast), `state.js` (`V`, gens, bmarks), `idb.js` (IndexedDB), `actions.js` (late-bound cross-tier calls), `settings.js`, `archive.js` (cbz/cbr/pdf open), `dialog.js` (ask modal), `book.js` (current book model + per-file persistence). Mid: `decode.js` (dims, bitmaps, canvas LRU), `layout.js` (spreads, book geometry, transforms, `neededDecodeW`), `hud.js` (page label, progress, zoom badge, bookmark state). Features: `flip.js` (double-layout fold), `flow.js` (scroll mode), `thumbs.js` (slider, hover, grid), `view.js` (show/nav/bookmarks/slideshow), `zoom.js` (zoom/pan/gestures), `recents.js` (recent books list). Top: `ui.js` (panel, keys, HUD), `presets.js` (preset snapshots + menu), `files.js` (open/close/folder queues), `app.js` (boot)

Deploy the whole repo root together. `index.html` alone is not enough.

## Architecture

- Plain JS ES modules (`<script type="module">`), no frameworks, no build step, no bundler
- The import graph is a DAG: dependencies only point toward the leaves. Genuinely bidirectional runtime calls (a feature needing an orchestrator's function, e.g. thumbs grid calling `show`, view calling `openHandle`) go through `actions.js`: the owning top module assigns its function declarations at eval, callers invoke `actions.x()` from event handlers only. Never read `actions.*` at module top level.
- ZIP/CBZ parsed natively (EOCD + ZIP64 central directory, `DecompressionStream` for deflate)
- RAR/CBR/CB7/CBT via `libarchive.js`, lazy-loaded from jsDelivr on first non-zip open
- PDF via `pdfjs-dist`, lazy-loaded from jsDelivr on first `.pdf` open
- Both CDN deps are pinned versions. Keep them pinned.
- Lazy page decode through `createImageBitmap`; LRU caches for blobs, decoded canvases, and thumbnail previews
- `localStorage` for settings (`mreader.cfg`) and per-file state (`mreader.pos.`, `mreader.rot.`, `mreader.dir.`, `mreader.bmk.`)
- Chrome theme is `data-theme` on `<html>` (`dark`/`light`), persisted as `mreader.theme`, booted by an inline script in `index.html` head and switched from the welcome screen button or the panel's Theme segment. Absent a saved choice it derives from `S.bg === 'white'`. `S.bg` only paints the reading backdrop; it must not set chrome vars again (that coupling was removed). Theme is app chrome, not part of `S`, so presets do not snapshot it.
- IndexedDB (`mreader` db, `handles` store) for file handles, recent metadata, cover thumbnails, persisted page thumbs (`t:` keys), and the folder queue (`dirqueue`)
- `window.__reader` is a small test hook: `openBlob`, `S`, `V`, `pages`, `show`, `next`, `prev`, etc.

## Browser constraints (real, don't paper over them)

- File System Access API features (recents, folder open, PWA file handler) are Chromium-only.
- Brave disables it by default: `brave://flags/#file-system-access-api`, then relaunch.
- Safari and Firefox can't store recents. That's expected, not a bug.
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
- After editing, hard-refresh. The service worker revalidates but the first load can show a stale page.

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

- Repo: `github.com/markoshaq/MCBMR` (private). The user deploys to GitHub Pages manually.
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
