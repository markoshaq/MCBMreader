# Marko's Comic Book & Manga Reader

A comic archive reader (.cbz / .cbr / .cb7 / .cbt / .zip / .rar / .tar / .pdf)
that runs fully in the browser. No
build step, no server side, nothing is uploaded. Works on GitHub Pages and
handles very large files. Installable as a PWA; on Chrome/Edge it can
register as a comic file opener.

## Use it

Serve the folder over http; ES modules do not run from `file://`:

```
python3 -m http.server
# then visit http://localhost:8000/
```

For GitHub Pages: put the folder contents at your repo root (or a `docs/`
folder) and enable Pages. `manifest.webmanifest`, `sw.js`, and the icons all
need to ship together.

## Features

- Open .cbz, .cbr, .cb7, .cbt, .pdf or a whole folder by picker, drag and
  drop, recent files, file handler, or `?src=URL`.
- Folder open queues every archive in the directory: turning past the last
  page opens the next file, before the first opens the previous one. The
  queue survives restarts when the browser still holds the folder grant.
- ComicInfo.xml is read for real titles (Series v3 #7) in the title bar,
  recents, and library cards.
- Recent files show cover thumbnails and reading progress, and resume at
  your page. Needs the File System Access API: Chrome/Edge/Opera, or Brave
  with brave://flags/#file-system-access-api. Not available in Safari or
  Firefox.
- Very large files (1GB+) are fine: pages are sliced and decoded on demand.
- Fit screen / width / height / 100%, wheel or pinch zoom, drag to pan,
  double click or double tap to zoom, rotate 0/90/180/270.
- Works on phones: controls reflow to two rows, tap targets are touch
  sized, and the scroll layout supports touch pan and pinch.
- Optional slide animation on page turns, and a keep-zoom mode that holds
  your zoom level and view position across turns.
- Single page, two page spread, or continuous scroll with adjustable column
  width and gapless mode. Landscape pages show alone so scanned spreads
  stay whole. Right to left is remembered per book.
- Page brightness and contrast sliders, bookmarks with thumbnails (b),
  thumbnail scrubber on the page slider, click the page counter or press g
  to jump to a page, or press t for a grid of every page.
- Optional slideshow turns pages on a timer and rolls into the next file
  in the folder.
- Settings persist per browser, reading position and bookmarks per file.
- Dark and light interface themes, separate from the reading background.
  Toggle on the welcome screen or in settings.
- Full keyboard map, press `?` in the reader to see it.

## How it works

- CBZ is parsed natively: EOCD/ZIP64 central directory plus
  `DecompressionStream`. No dependencies.
- CBR, CB7 and CBT use libarchive.js wasm from jsdelivr, lazy per-page
  extraction in a Web Worker. PDF uses pdf.js, also lazy from jsdelivr.
  First non-zip open needs network once; the service worker caches it after.
- Decoded pages are cached in a small LRU and re-decoded at higher resolution
  when you zoom deep, so memory stays bounded even with huge pages.

Needs Chrome 80+, Firefox 113+, or Safari 16.4+ (`DecompressionStream`).

For sharper pages, run archives through
[mangaupscale](https://github.com/markoshaq/mangaupscale) first: it
upscales cbz/cbr pages 4x.
