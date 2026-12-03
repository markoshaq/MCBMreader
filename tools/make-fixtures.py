#!/usr/bin/env python3
"""Build the test archives into ./test-fixtures/.

Run from the repo root:  python3 tools/make-fixtures.py
Outputs are git-ignored test data. Delete the folder when done.
"""
import io
import os
import sys
import zipfile

from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'test-fixtures')
os.makedirs(OUT, exist_ok=True)

PALETTE = [(220, 60, 60), (60, 160, 80), (60, 90, 200), (230, 170, 40),
           (150, 60, 180), (40, 170, 170)]
FONT = ImageFont.load_default(size=140)


def page(n, w=900, h=1300, margin=60):
    """One page with a black frame, a color fill, stripes near the edges, and a number."""
    im = Image.new('RGB', (w, h), (245, 245, 240))
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, w - 1, h - 1], outline=(0, 0, 0), width=5)
    d.rectangle([margin, margin, w - margin - 1, h - margin - 1], fill=PALETTE[n % len(PALETTE)])
    for x in range(12, margin, 18):
        d.line([(x, 0), (x, h)], fill=(0, 0, 0), width=2)
        d.line([(w - x, 0), (w - x, h)], fill=(0, 0, 0), width=2)
    d.text((w // 2 - 40, h // 2 - 80), str(n + 1), fill=(255, 255, 255), font=FONT)
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=90)
    return buf.getvalue()


COMICINFO = """<?xml version="1.0"?>
<ComicInfo>
  <Series>Test Series</Series><Volume>3</Volume><Number>12</Number><Title>Fixture Issue</Title>
  <Writer>Writer One</Writer><Penciller>Penciller Two</Penciller><Inker>Inker Three</Inker>
  <Colorist>Colorist Four</Colorist><Publisher>Test Publisher</Publisher><Year>2024</Year>
  <Genre>Test</Genre><Summary>A short summary for the fixture book.</Summary>
</ComicInfo>"""


def sizes_for(n):
    """Cycle through portrait, a slightly wider portrait, a landscape spread, and odd shapes."""
    return [(900, 1300), (950, 1320), (1500, 1000), (880, 1240), (1100, 1450)][:n] if n <= 5 else \
        [(900, 1300), (950, 1320), (880, 1240)] * ((n + 2) // 3)


def write_cbz(path, n, sizes=None, info=None, level=6, comment_pages=None):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED, compresslevel=level) as z:
        if info:
            z.writestr('ComicInfo.xml', info)
        for i in range(n):
            w, h = (sizes or sizes_for(n))[i % len(sizes or sizes_for(n))]
            z.writestr(f'pages/{i:03d}.jpg', page(i, w, h))


def write_margin_book(path, n=6):
    """160px white margins on every side, so Trim Margins has something to cut."""
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for i in range(n):
            im = Image.new('RGB', (1100, 1500), (250, 250, 250))
            d = ImageDraw.Draw(im)
            d.rectangle([160, 160, 939, 1339], fill=PALETTE[i % 6])
            d.rectangle([160, 160, 939, 1339], outline=(0, 0, 0), width=4)
            d.text((520, 720), str(i + 1), fill=(255, 255, 255), font=FONT)
            buf = io.BytesIO()
            im.save(buf, 'JPEG', quality=90)
            z.writestr(f'p{i:02d}.jpg', buf.getvalue())


def write_spread_book(path, n=8):
    """Landscape pages only, like a scanned spread book."""
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for i in range(n):
            z.writestr(f's{i:02d}.jpg', page(i, 1600, 1100))


def write_zipcrypto(path, pw, n=4):
    """Traditional ZipCrypto. pyzipper is not a dependency, so fall back to zip(1)."""
    tmp = os.path.join(OUT, '_tmp_zipcrypto')
    os.makedirs(tmp, exist_ok=True)
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_STORED) as z:
        for i in range(n):
            z.writestr(f'p{i}.jpg', page(i))
    # the stdlib cannot write ZipCrypto; use the Info-ZIP CLI if present
    import shutil
    import subprocess
    if not shutil.which('zip'):
        print('zip not found; skipping', path)
        return
    cmd = ['zip', '-q', '-P', pw, '-0', os.path.basename(path), *[f'p{i}.jpg' for i in range(n)]]
    # build from the temp dir instead: simpler and avoids shell quoting
    for i in range(n):
        with open(os.path.join(tmp, f'p{i}.jpg'), 'wb') as f:
            f.write(page(i))
    out = os.path.join(OUT, os.path.basename(path))
    subprocess.run(['zip', '-q', '-j', '-P', pw, out] + [os.path.join(tmp, f'p{i}.jpg') for i in range(n)], check=True)



def write_webtoon_book(path, n=3, h=12000):
    """Tall strip pages like a real webtoon chapter: past the 8192 decode cap."""
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for i in range(n):
            im = Image.new('RGB', (900, h), (245, 245, 240))
            d = ImageDraw.Draw(im)
            rows = h // 1300
            for r in range(rows):
                y0 = r * 1300
                d.rectangle([40, y0 + 40, 859, y0 + 1259],
                            fill=PALETTE[(i * 3 + r) % len(PALETTE)],
                            outline=(0, 0, 0), width=4)
                d.text((420, y0 + 560), f'{i + 1}.{r + 1}', fill=(255, 255, 255), font=FONT)
            buf = io.BytesIO()
            im.save(buf, 'JPEG', quality=90)
            z.writestr(f'strip{i:02d}.jpg', buf.getvalue())

def write_bad(path, data):
    with open(os.path.join(OUT, path), 'wb') as f:
        f.write(data)


def main():
    q = os.path.join(OUT, 'queue')
    os.makedirs(q, exist_ok=True)

    a_sizes = [(900, 1300), (950, 1320), (1500, 1000)] + \
        [(900, 1300), (950, 1320), (880, 1240)] * 3
    write_cbz(os.path.join(OUT, 'A_mixed.cbz'), 12, sizes=a_sizes, info=COMICINFO)
    write_cbz(os.path.join(OUT, 'B_even.cbz'), 10)
    write_cbz(os.path.join(OUT, 'C_odd.cbz'), 11)
    write_cbz(os.path.join(OUT, 'D_single.cbz'), 1)
    write_cbz(os.path.join(OUT, 'E_01.cbz'), 6)
    write_cbz(os.path.join(OUT, 'F_02.cbz'), 6)
    write_margin_book(os.path.join(OUT, 'G_margins.cbz'))
    write_spread_book(os.path.join(OUT, 'H_spreads.cbz'))
    write_webtoon_book(os.path.join(OUT, 'N_webtoon.cbz'))
    write_cbz(os.path.join(q, '01_alpha.cbz'), 5)
    write_cbz(os.path.join(q, '02_beta.cbz'), 5)
    write_cbz(os.path.join(q, '03_gamma.cbz'), 5)
    with open(os.path.join(q, '04_readme.txt'), 'w') as f:
        f.write('not a comic\n')
    try:
        write_zipcrypto(os.path.join(OUT, 'I_encrypted.cbz'), 'test1234')
    except Exception as e:
        print('zipcrypto fixture failed:', e)
    write_bad('J_empty.cbz', b'')
    write_bad('K_notazip.cbz', b'this is not an archive at all')
    # EOCD with a nonzero central-directory start disk: the parser must
    # reject it as multi-disk before counting entries
    write_bad('M_multidisk.zip', b'PK\x05\x06' + b'\x00\x00' + b'\x01\x00' + b'\x00' * 14)

    print('fixtures written to', OUT)
    for root, _, files in os.walk(OUT):
        for f in sorted(files):
            p = os.path.join(root, f)
            print(' ', os.path.relpath(p, OUT), os.path.getsize(p))


if __name__ == '__main__':
    sys.exit(main())
