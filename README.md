# MCBMreader (Marko's Comic Book & Manga Reader)

Read comic and manga files in your browser. Open a file and start
reading. Local files never leave your device, and there is no account
or upload.

It opens `.cbz`, `.cbr`, `.cb7`, `.cbt`, `.zip`, `.rar`, `.7z`, `.tar`,
`.pdf`, and image-based `.epub` files.

![MCBMreader open on a comic page](screenshot.png)

## Open a comic

- Click **Open** and pick a file or folder, or drag files onto the page.
- Folder and multi-file queues sort by their full relative paths. The
  settings panel shows the queue, progress, and the current book.
- Opening a folder resumes the queued book you read most recently when
  it can be identified.
- Turning past the last page opens the next queued file. Turning back
  before the first page opens the previous one. Press `[` and `]` to
  skip between books.
- On Android, the installed app can appear in the share menu. On
  Chrome/Edge, it can appear as an **Open with** target for comic files.

## Reading basics

- Use single page, two-page spread, or continuous scroll.
- Fit the screen, width, height, or original size.
- Zoom with ctrl + wheel or pinch. Pan by dragging. Double click or
  double tap to zoom in and back out.
- Read left to right or right to left. The direction is remembered per
  book, so manga stays RTL.
- Press the arrow keys, scroll the mouse wheel, or click the page edges
  to turn pages.

## More control

- Scroll mode has adjustable column width, gapless mode, and a webtoon
  mode for tall strips.
- Landscape pages get their own page so scanned spreads stay whole. If
  a scan's spreads are off by one, shift the pairing.
- Rotate pages 0/90/180/270 degrees.
- Brightness, contrast, and saturation sliders help with difficult
  scans.
- Trim margins cuts blank borders off scans.
- Press `l` or long press for a magnifier. It decodes the original page
  at magnifier resolution when more detail is available.
- Page turns can slide or jump instantly. Keep-zoom mode holds zoom and
  position across turns. A slideshow can turn pages on a timer and roll
  into the next queued file.

## Find your place

- Click the page counter or press `g` to jump to a page.
- Press `t` for a grid of every page.
- Scrub the bottom slider to skim thumbnails.
- Press `b` to bookmark a page. Bookmarks get thumbnails in the panel.
- Backspace returns to where you were after a big jump.
- Press `i` for ComicInfo.xml, EPUB, or PDF metadata.
- Press `e` to save the current page as a PNG. The settings panel can
  save the original archive page instead.

## It remembers you

Position, rotation, direction, layout, fit, zoom, and bookmarks save
per file. Reader settings save per browser. Recent files show covers
and progress, and resume where you stopped. Hidden recents can be
restored from the settings panel or undone right after hiding.

You can save groups of reader settings as presets, switch between dark
and light themes, and pick a separate background color for the reading
area.

## Phones and tablets

The controls reflow on small screens. Scroll mode supports touch pan
and pinch zoom. Tap the edges to turn pages, press and hold for the
magnifier, and install the app if you want it in the system share menu.
Press `?` or open Help for the full keyboard map.

## Limits and browser support

- Big zip-based local files work well, including files over 1 GB. Pages
  slice and decode on demand instead of loading the whole book into the
  page. Rar, 7z, and tar support loads the archive into memory once.
- The first open of a large `.cbr` in spread or scroll layout decodes
  every page once to measure it. The measurements are stored, so later
  opens are faster.
- The reader needs Chrome 111+, Firefox 113+, Safari 16.4+, or a
  compatible browser.
- Folder opening and handle-backed recents need the File System Access
  API: Chrome, Edge, Opera, or Brave with
  `brave://flags/#file-system-access-api` enabled.
- Safari and Firefox still read files and keep recents. Clicking a
  recent asks you to pick the file once, then your page and settings
  come back.
- ZipCrypto-encrypted zips and password-protected PDFs ask for a
  password. AES-encrypted zips and encrypted rar or 7z archives are not
  supported.
- ComicInfo.xml fills in real titles in the title bar and recents. Its
  `Manga` field and EPUB page progression can set the first reading
  direction. A direction you choose yourself still wins.
- Image-based EPUB files follow spine order. EPUBs that arrange several
  images on one XHTML page are not reflowed into one canvas.

## Advanced opening

A link can open a remote archive directly. Append a URL-encoded `src`
parameter to the reader address:

```
?src=https%3A%2F%2Fexample.com%2Fbook.cbz&page=25
```

The remote host needs CORS enabled. `page` is optional and 1-based.
Remote files download into memory before opening, so very large files
work better as local files.

## Technical notes

The app is plain HTML, CSS, and JavaScript ES modules. There is no
backend, framework, build step, or bundler. The repo root is the app.

Zip and cbz files are parsed directly in a module worker. The parser
reads the central directory, including ZIP64, inflates deflate entries
with `DecompressionStream`, and decrypts ZipCrypto off the main thread.
Only stored and deflate zip entries are supported. Multi-disk zips are
rejected. JPEG EXIF orientation is included in page measurements, so
phone-scanned pages keep their visual aspect.

Rar, 7z, and tar support uses libarchive.js 2.0.2. PDF support uses
pdf.js 4.10.38. Both packages are vendored in `vendor/`, so offline use
does not depend on a CDN. Keep their versions pinned when upgrading.

The service worker caches the app shell and static assets, not opened
comic files. Decoded pages, archive blobs, magnifier pages, and stored
thumbnails have count, byte, or quota limits instead of growing without
bound.

Settings use `localStorage`. File handles, recent metadata, covers,
page measurements, trim data, thumbnails, and the folder queue use
IndexedDB. Everything stays in the browser.

## Run it locally

```bash
python3 -m http.server 8000
# open http://localhost:8000/
```

ES modules need http(s); opening `index.html` with `file://` will not
work. Set up and run the browser tests with:

```bash
python3 -m venv .venv
.venv/bin/pip install -r tools/browser_tests/requirements.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python tools/make-fixtures.py
.venv/bin/python tools/browser_tests/run.py
```

`.github/workflows/browser-tests.yml` runs the same suite on pushes and
pull requests.

For sharper pages, run books through
[MCBMupscaler](https://github.com/markoshaq/mangaupscale) first. It
upscales cbz/cbr pages 4x.
