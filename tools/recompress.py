#!/usr/bin/env python3
"""Recompress the JPEG pages of a cbz/zip to a sane quality.

Comic scans often ship JPEGs at absurd quality (600KB+ for a 700x1000
page). Decode cost scales with bytes, so recompressing to q80 makes
pages decode 2-3x faster and the file 3-4x smaller, with no visible
difference at reader display sizes.

Run from the repo root:
    python3 tools/recompress.py book.cbz [-o out.cbz] [-q 80]

Writes a new file next to the input (book.smaller.cbz) unless -o or
--overwrite is given. Entry order, ComicInfo.xml, and every non-JPEG
file are copied byte for byte. A page is only replaced when the
recompressed copy is actually smaller, so the output is never worse.
PNG/WebP/GIF pages are left alone; converting those is a separate,
lossy decision the tool does not make for you.
"""
import argparse
import io
import os
import sys
import zipfile

from PIL import Image, ImageOps

JPEG_EXTS = ('.jpg', '.jpeg')


def recompress_jpeg(data, q):
    im = Image.open(io.BytesIO(data))
    fmt = (im.format or '').upper()
    if fmt != 'JPEG':
        return None
    icc = im.info.get('icc_profile')
    im = ImageOps.exif_transpose(im)
    if im.mode not in ('RGB', 'L'):
        im = im.convert('RGB')
    out = io.BytesIO()
    # baseline, not progressive: progressive saves a few percent but
    # decodes measurably slower, which is the thing this tool exists to fix
    opts = {'icc_profile': icc} if icc else {}
    im.save(out, 'JPEG', quality=q, optimize=True, **opts)
    return out.getvalue()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('input')
    ap.add_argument('-o', '--output')
    ap.add_argument('-q', '--quality', type=int, default=80)
    ap.add_argument('--overwrite', action='store_true')
    args = ap.parse_args()

    src = args.input
    if not os.path.isfile(src):
        sys.exit(f'no such file: {src}')
    dst = args.output or (src[:-4] + '.smaller.cbz' if src.lower().endswith('.cbz')
                          else os.path.splitext(src)[0] + '.smaller.zip')
    if os.path.abspath(dst) == os.path.abspath(src) and not args.overwrite:
        sys.exit('output equals input; pass --overwrite to replace in place')

    before = os.path.getsize(src)
    pages_done = pages_kept = 0
    with zipfile.ZipFile(src) as zin, \
            zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
        zout.comment = zin.comment
        for info in zin.infolist():
            data = zin.read(info.filename)
            if info.filename.lower().endswith(JPEG_EXTS):
                try:
                    smaller = recompress_jpeg(data, args.quality)
                except Exception:
                    smaller = None
                if smaller and len(smaller) < len(data):
                    data = smaller
                    pages_done += 1
                else:
                    pages_kept += 1
            zout.writestr(info, data)

    after = os.path.getsize(dst)
    print(f'{pages_done} pages recompressed, {pages_kept} kept as they were')
    print(f'{before / 1e6:.1f} MB -> {after / 1e6:.1f} MB '
          f'({after * 100 // max(before, 1)}% of the original)')
    print(f'wrote {dst}')


if __name__ == '__main__':
    main()
