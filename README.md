# Marko's Comic Book & Manga Reader

Read comics without installing anything. Open a
.cbz/.cbr/.cb7/.cbt/.zip/.rar/.7z/.tar/.pdf or a whole folder by picker,
drag and drop, recents, file handler, or `?src=URL`. No upload, no
account, it all runs in the browser. Ships as an installable PWA and,
on Chrome/Edge, registers as a comic file opener.

## Read it

```
python3 -m http.server
# http://localhost:8000/
```

ES modules need http(s); `file://` will not work. For GitHub Pages put
the folder at the repo root (or `docs/`) and enable Pages;
`manifest.webmanifest`, `sw.js`, and the icons must ship together.

## While you read

- Single page, two-page spread, or continuous scroll with adjustable
  column width and gapless mode. Landscape pages get their own page so
  scanned spreads stay whole. If a scan's spreads are off by one,
  shift the pairing. Layout, fit and reading direction are remembered
  per book, so manga stays RTL.
- Zoom into the line work: fit screen/width/height/100%, wheel or
  pinch zoom, drag pan, double click or double tap, rotate
  0/90/180/270, plus brightness, contrast and saturation sliders.
  Trim margins cuts the blank border off scans. Press l or long press
  for a magnifier.
- Turn pages your way: optional slide animation, keep-zoom mode that
  holds zoom and position across turns, and a slideshow on a timer
  that rolls into the next queued file.
- Find any page: click the page counter or press g to jump, t for a
  grid of every page, the slider's thumbnail scrubber to skim,
  bookmarks with thumbnails on b. Backspace goes back after a big jump.
  i shows ComicInfo.xml or PDF metadata, e saves the page as a PNG.
- It remembers you: position, rotation, direction, layout, fit and
  bookmarks save per file; settings save per browser. Recents can be
  removed one at a time from the panel. Recents show covers and
  progress and resume where you stopped. Dark and light themes,
  separate from the reading background.
- Whole libraries: open a folder and every archive queues up; turning
  past the last page opens the next file, before the first opens the
  previous, and [ ] skip between books. The queue survives restarts
  while the browser holds the folder grant. Dropping several files or
  a folder queues them the same way. The installed app on Android
  shows up in the share menu.
- Works on phones: controls reflow to two rows, scroll mode takes
  touch pan and pinch. Press `?` for the full keyboard map.

## Good to know

- Big files are fine (1GB+): pages slice and decode on demand. First
  open of a large .cbr in spread or scroll layout decodes every page
  once for dimensions; dims persist after that.
- Needs Chrome 111+, Firefox 113+, or Safari 16.4+
  (`DecompressionStream`, `color-mix`).
- Recents and the folder queue need the File System Access API:
  Chrome/Edge/Opera, or Brave with
  brave://flags/#file-system-access-api. Safari and Firefox read fine
  and keep recents without handles: clicking a card asks for the file
  once, then your page and settings come back.
- rar/7z/tar and pdf lazy-load libarchive.js/pdf.js from jsdelivr on
  first open; the service worker caches them after. The first non-zip
  open needs network once.
- ZipCrypto-encrypted zips prompt for a password; AES-encrypted zips
  are not supported. ComicInfo.xml fills in real titles in the title
  bar, recents, and library cards.

For sharper pages, run books through
[mangaupscale](https://github.com/markoshaq/mangaupscale) first: it
upscales cbz/cbr pages 4x.
