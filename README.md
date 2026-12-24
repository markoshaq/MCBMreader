# MCBMreader

**Marko's Comic Book & Manga Reader**

Open a comic in your browser and start reading. The reader runs locally.
There is no account or upload step, and your files stay on your device.

It reads `.cbz`, `.cbr`, `.cb7`, `.cbt`, `.zip`, `.rar`, `.7z`, `.tar`,
`.pdf`, and image-based `.epub` files. It works offline after the first
load, can install as an app, and supports keyboard, mouse, and touch.

![MCBMreader showing a two-page spread with generated demo pages](screenshot.png)

*The screenshots use generated demo pages, not scanned comic artwork.*

Folder queues, a continue-reading shelf, spread pairing, webtoon mode,
margin trimming, bookmarks, and per-book reading state are built in. Local
zip-based books do not load the whole archive into memory. Pages load and
decode as you read, even in files over 1 GB.

## Run it locally

```bash
git clone https://github.com/markoshaq/MCBMreader.git
cd MCBMreader
python3 -m http.server 8000
# open http://localhost:8000/
```

There is no build step. ES modules need http(s); opening `index.html`
with `file://` will not work. Any static web server can host the repo
root as-is.

## Open a book

- Click **Open** and choose a file or folder, or drag files and folders
  anywhere onto the page.
- Drop several files or open a folder to queue them. The queue keeps
  books in path order and appears in the settings panel.
- Opening a folder resumes the queued book you read most recently when
  it can be identified.
- Turn past the last page to move to the next queued book. Turn back
  before the first page to move to the previous one. Press `[` and `]`
  to skip between books.
- In Chrome, Edge, and other Chromium browsers, the installed app can
  register as an **Open with** target for comic files. On Android, it can
  appear in the system share menu.

## Read it your way

- Use a single page, a two-page spread, or continuous scroll.
- Fit the screen, width, height, or original size.
- Zoom with ctrl + wheel or pinch. Pan by dragging. Double click or
  double tap to zoom in and back out.
- Read left to right or right to left. The direction is remembered per
  book, so manga stays RTL. ComicInfo.xml and EPUB metadata can set the
  starting direction; a direction you choose yourself wins.
- Scroll mode has adjustable column width, gapless mode, and a webtoon
  mode for tall strips.
- In double-page mode, landscape scans are shown alone, so wide spreads
  stay whole. If the spreads are off by one, shift the pairing.
- Rotate pages as needed. Page turns can animate or jump instantly. Zoom
  can carry across turns, and the slideshow can continue into the next
  queued book.

## Make difficult scans readable

- Trim margins cuts blank borders from scanned pages.
- Brightness, contrast, and saturation sliders help with dark, faded,
  or oversaturated scans.
- Press `l` or long press for a magnifier that uses the original scan
  detail.
- Press `e` to save the current page as a PNG, or save the original
  archive page from the settings panel.

## Move through a book

- Scrub the bottom slider and skim page thumbnails.
- Press `t` for a grid of every page.
- Press `g` or click the page counter to jump to a page.
- Press `b` to bookmark a page. Bookmarks get thumbnails in the panel.
- Backspace returns to where you were after a big jump.
- Press `i` for ComicInfo.xml, EPUB, or PDF metadata.
- ComicInfo.xml can replace file names with real titles in the title bar
  and recents.

## Pick up where you stopped

Position, rotation, direction, layout, fit, zoom, and bookmarks are saved
per file. Recent books show covers and progress, and resume where you
stopped. Reader settings are saved per browser, and you can save groups
of reader settings as presets.

![The MCBMreader home screen with a generated continue-reading shelf](screenshot-home.png)

The home screen can use your own backdrop image, color, brightness, and
saturation. Dark and light themes are separate from the reading
background. Hidden books can be restored from the settings panel.

## Small screens

Buttons and panels adjust to phones and tablets. Tap the edges to turn
pages, pinch to zoom, drag to pan, and press and hold for the magnifier.
Use continuous scroll for vertical reading.

<p align="center">
  <img src="screenshot-mobile.png" width="320" alt="MCBMreader continuous scroll on a phone with generated demo pages">
</p>

## MCBMupscaler

[MCBMupscaler](https://github.com/markoshaq/mangaupscale) is the
companion command-line project for low-resolution scans. It upscales every
page of a comic archive 4x with the IllustrationJaNai V3 detail model and
writes a new `.cbz` next to each input archive. It accepts `.cbz`,
`.zip`, `.cbr`, `.rar`, `.cb7`, `.7z`, `.cbt`, `.tar`, and `.gz`.

```text
book.cbz -> MCBMupscaler -> book.4x.cbz -> MCBMreader
```

```bash
mangaupscale book.cbz
# creates book.4x.cbz
```

It can use CUDA, ROCm, Intel XPU, Apple Silicon MPS, DirectML, or the
CPU. Interrupted jobs resume from staged pages, finished books are
skipped on rerun, PNG pages stay lossless by default, and files such as
`ComicInfo.xml` pass through unchanged.

## Privacy and offline use

- There is no backend and no account system.
- Opened comic files are not uploaded or cached by the service worker.
- Settings live in `localStorage`; handles, covers, measurements,
  thumbnails, trim data, and the folder queue live in IndexedDB.
- Remote opening only happens when you use a `?src=` link. The remote
  host needs CORS enabled.

## Format support

| Format | Support |
| --- | --- |
| `.cbz`, `.zip` | ZIP64, stored and deflate entries. ZipCrypto asks for a password. AES-encrypted zips are not supported. |
| `.cbr`, `.rar`, `.cb7`, `.7z`, `.cbt`, `.tar` | Supported when unencrypted. Encrypted rar and 7z archives are not supported. |
| `.pdf` | PDF pages through pdf.js. Password-protected files ask for a password. |
| `.epub` | Image-based EPUBs in spine order. |

EPUB XHTML pages with several images become separate reader pages; their
original layout is not preserved.

Opening a rar, 7z, or tar archive loads it into memory once. The first
open of a large `.cbr` in spread or scroll layout decodes each page once
to measure it; those measurements are stored for later opens.

## Browser support

- Chrome 111+, Firefox 113+, Safari 16.4+, or a compatible browser.
- Chrome, Edge, Opera, and Brave can open folders, register as system
  **Open with** targets, and reopen recents without asking you to pick
  the file again. Brave needs `brave://flags/#file-system-access-api`
  enabled.
- Safari and Firefox still read files and keep recents. Clicking a
  recent asks you to pick the file once, then your page and settings
  come back.

## Remote opening

Append a URL-encoded `src` parameter to the reader address. `page` is
optional and 1-based:

```text
?src=https%3A%2F%2Fexample.com%2Fbook.cbz&page=25
```

The browser downloads remote files into memory before opening them, so
use local files for very large books.

## Keyboard map

| Keys | Action |
| --- | --- |
| arrows, space, wheel | turn pages or scroll |
| ctrl + wheel, pinch, `+` `-` `0` | zoom |
| `m`, `v`, `d`, `r` | layout, fit, direction, rotation |
| `t`, `g`, `b`, backspace | grid, go to page, bookmark, back |
| `l` or long press | magnifier |
| `[` `]` | previous or next queued book |
| `i`, `e`, `f` | book info, save page, fullscreen |
| `s`, `p`, `q`, `?` | settings, presets, close book, help |

<details>
<summary>Technical notes</summary>

The app is plain HTML, CSS, and JavaScript ES modules. There is no
framework, bundler, backend, or build step.

Zip and cbz files are parsed in a module worker. The parser reads the
central directory, including ZIP64, inflates deflate entries with
`DecompressionStream`, and decrypts ZipCrypto off the main thread.
Only stored and deflate zip entries are supported. Multi-disk zips are
rejected.

Rar, 7z, and tar support uses libarchive.js 2.0.2. PDF support uses
pdf.js 4.10.38. Both are vendored in `vendor/`, so offline use does not
depend on a CDN.

Decoded pages, archive blobs, magnifier pages, and stored thumbnails
have count, byte, or quota limits instead of growing without bound.
JPEG EXIF orientation is included in page measurements.

Run the browser test suite with:

```bash
python3 -m venv .venv
.venv/bin/pip install -r tools/browser_tests/requirements.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python tools/make-fixtures.py
.venv/bin/python tools/browser_tests/run.py
```

</details>

## License

MIT. See [LICENSE](LICENSE).
