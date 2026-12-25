#!/usr/bin/env python3
"""Build the test archives into ./test-fixtures/.

Run from the repo root:  python3 tools/make-fixtures.py
Outputs are git-ignored test data. Delete the folder when done.
"""
import io
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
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

COMICINFO_LTR = """<?xml version="1.0"?>
<ComicInfo>
  <Series>Direction Fixture</Series><Title>Lefty</Title><Manga>No</Manga>
</ComicInfo>"""

COMICINFO_RTL = """<?xml version="1.0"?>
<ComicInfo>
  <Series>Direction Fixture</Series><Title>Righty</Title><Manga>Yes</Manga>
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


def write_exif_book(path):
    """JPEG pixels are portrait, while EXIF orientation 6 makes the visual page landscape."""
    im = Image.new('RGB', (900, 1300), (245, 245, 240))
    d = ImageDraw.Draw(im)
    d.rectangle([80, 80, 819, 1219], fill=PALETTE[1], outline=(0, 0, 0), width=4)
    d.polygon([(450, 150), (650, 500), (250, 500)], fill=(255, 255, 255))
    buf = io.BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    im.save(buf, 'JPEG', quality=90, exif=exif)
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('oriented.jpg', buf.getvalue())


def write_late_exif_book(src_zip, path):
    with zipfile.ZipFile(src_zip) as zin:
        data = zin.read('oriented.jpg')
    pos = 2
    app1 = sof = None
    while pos + 4 < len(data):
        if data[pos] != 0xff:
            break
        marker = data[pos + 1]
        if marker == 0xda:
            break
        if marker in (0xd8, 0x01) or 0xd0 <= marker <= 0xd7:
            pos += 2
            continue
        size = int.from_bytes(data[pos + 2:pos + 4], 'big')
        end = pos + 2 + size
        if marker == 0xe1 and data[pos + 4:pos + 10] == b'Exif\x00\x00':
            app1 = (pos, end)
        if 0xc0 <= marker <= 0xcf and marker not in (0xc4, 0xc8, 0xcc):
            sof = (pos, end)
            break
        pos = end
    if not app1 or not sof:
        raise ValueError('fixture JPEG layout not recognized')
    app = data[app1[0]:app1[1]]
    rest = data[:app1[0]] + data[app1[1]:]
    insert = sof[1] - (app1[1] - app1[0])
    out = rest[:insert] + app + rest[insert:]
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('oriented.jpg', out)


def write_exif_xmp_book(src_zip, path):
    with zipfile.ZipFile(src_zip) as zin:
        data = zin.read('oriented.jpg')
    pos = 2
    app1_end = None
    while pos + 4 < len(data):
        if data[pos] != 0xff:
            break
        marker = data[pos + 1]
        if marker == 0xda:
            break
        if marker in (0xd8, 0x01) or 0xd0 <= marker <= 0xd7:
            pos += 2
            continue
        size = int.from_bytes(data[pos + 2:pos + 4], 'big')
        end = pos + 2 + size
        if marker == 0xe1 and data[pos + 4:pos + 10] == b'Exif\x00\x00':
            app1_end = end
            break
        pos = end
    if not app1_end:
        raise ValueError('fixture JPEG layout not recognized')
    payload = b'http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta/>'
    seg = b'\xff\xe1' + (len(payload) + 2).to_bytes(2, 'big') + payload
    out = data[:app1_end] + seg + data[app1_end:]
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('oriented.jpg', out)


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
    # build from the temp dir instead: simpler and avoids shell quoting
    for i in range(n):
        with open(os.path.join(tmp, f'p{i}.jpg'), 'wb') as f:
            f.write(page(i))
    out = os.path.join(OUT, os.path.basename(path))
    subprocess.run(['zip', '-q', '-j', '-P', pw, out] + [os.path.join(tmp, f'p{i}.jpg') for i in range(n)], check=True)



def write_zip_aes(path, pw='test1234', n=4, mem='AES256', info=None):
    """WinZip AES entries (method 99 + extra 0x9901); only 7z can write them."""
    exe = shutil.which('7zz') or shutil.which('7z')
    if not exe:
        print('7z not found; skipping', path)
        return
    with tempfile.TemporaryDirectory() as tmp:
        names = []
        if info:
            with open(os.path.join(tmp, 'ComicInfo.xml'), 'w') as f:
                f.write(info)
            names.append('ComicInfo.xml')
        for i in range(n):
            name = f'p{i}.jpg'
            with open(os.path.join(tmp, name), 'wb') as f:
                f.write(page(i))
            names.append(name)
        subprocess.run([exe, 'a', '-tzip', f'-mem={mem}', f'-p{pw}', path] + names,
                       cwd=tmp, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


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

def write_pdf_book(path, n=3):
    ims = []
    for i in range(n):
        im = Image.new('RGB', (700, 1000), (245, 245, 240))
        d = ImageDraw.Draw(im)
        d.rectangle([60, 60, 639, 939], fill=PALETTE[(i + 1) % len(PALETTE)], outline=(0, 0, 0), width=4)
        d.text((315, 450), str(i + 1), fill=(255, 255, 255), font=FONT)
        ims.append(im)
    ims[0].save(path, 'PDF', save_all=True, append_images=ims[1:], resolution=144)


def write_text_pdf(path):
    objs = []
    def obj(s): objs.append(s.encode('latin1'))
    obj('<< /Type /Catalog /Pages 2 0 R >>')
    obj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
    obj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] '
        '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>')
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    stream = 'BT /F1 64 Tf 90 350 Td (FONTTEST) Tj ET'
    obj(f'<< /Length {len(stream)} >>\nstream\n{stream}\nendstream')
    out = bytearray(b'%PDF-1.4\n')
    pos = [0]
    for i, data in enumerate(objs, 1):
        pos.append(len(out))
        out += f'{i} 0 obj\n'.encode() + data + b'\nendobj\n'
    xref = len(out)
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode()
    for p in pos[1:]:
        out += f'{p:010d} 00000 n \n'.encode()
    out += (f'trailer << /Size {len(objs) + 1} /Root 1 0 R >>\n'
            f'startxref\n{xref}\n%%EOF\n').encode()
    with open(path, 'wb') as f:
        f.write(out)


def write_encrypted_pdf(src, path, pw):
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        print('pypdf not installed; skipping', path)
        return
    reader = PdfReader(src)
    writer = PdfWriter()
    for p in reader.pages:
        writer.add_page(p)
    writer.encrypt(pw)
    with open(path, 'wb') as f:
        writer.write(f)


def write_epub_book(path):
    opf = '''<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">fixture-epub</dc:identifier>
    <dc:title>Fixture Epub</dc:title>
    <dc:creator>Epub Tester</dc:creator>
  </metadata>
  <manifest>
    <item id="p1" href="text/p001.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="text/p002.xhtml" media-type="application/xhtml+xml"/>
    <item id="p3" href="text/p003.xhtml" media-type="application/xhtml+xml"/>
    <item id="i1" href="img/p 001.jpg" media-type="image/jpeg"/>
    <item id="i2" href="img/p 002.jpg" media-type="image/jpeg"/>
    <item id="i3" href="img/p 003.jpg" media-type="image/jpeg"/>
  </manifest>
  <spine page-progression-direction="ltr">
    <itemref idref="p1"/><itemref idref="p2"/><itemref idref="p3"/>
  </spine>
</package>'''
    container = '''<?xml version="1.0" encoding="utf-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>'''
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        z.writestr('OEBPS/img/p 002.jpg', page(1, 900, 1300))
        z.writestr('OEBPS/img/p 001.jpg', page(0, 900, 1300))
        z.writestr('OEBPS/img/p 003.jpg', page(2, 900, 1300))
        z.writestr('META-INF/container.xml', container)
        z.writestr('OEBPS/content.opf', opf)
        for i in range(3):
            z.writestr(f'OEBPS/text/p{i + 1:03d}.xhtml', f'''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../img/p%20{i + 1:03d}.jpg" alt="page {i + 1}"/></body></html>''')


def write_tar_book(path, n=4, sizes=None):
    with tarfile.open(path, 'w') as tf:
        dims = sizes or sizes_for(n)
        for i in range(n):
            w, h = dims[i % len(dims)]
            data = page(i, w, h)
            ti = tarfile.TarInfo(f'pages/{i:03d}.jpg')
            ti.size = len(data)
            tf.addfile(ti, io.BytesIO(data))


def write_7z_book(path, n=4):
    import shutil
    import subprocess
    exe = shutil.which('7zz') or shutil.which('7z')
    if not exe:
        print('7z not found; skipping', path)
        return
    tmp = os.path.join(OUT, '_tmp_7z')
    os.makedirs(tmp, exist_ok=True)
    names = []
    for i in range(n):
        name = f'p{i:02d}.jpg'
        names.append(name)
        with open(os.path.join(tmp, name), 'wb') as f:
            f.write(page(i))
    subprocess.run([exe, 'a', '-t7z', path] + names, cwd=tmp, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def write_7z_encrypted(path, pw='test1234'):
    exe = shutil.which('7zz') or shutil.which('7z')
    if not exe:
        return
    with tempfile.TemporaryDirectory() as tmp:
        names = []
        for i in range(2):
            name = f'p{i}.jpg'
            with open(os.path.join(tmp, name), 'wb') as f:
                f.write(page(i))
            names.append(name)
        subprocess.run([exe, 'a', '-t7z', f'-p{pw}', '-mhe=off', path] + names,
                       cwd=tmp, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def write_zip_noimages(path):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('readme.txt', 'this archive has text but no images\n')


def write_zip_bzip2(path):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_BZIP2) as z:
        z.writestr('p00.jpg', page(0))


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
    write_cbz(os.path.join(OUT, 'V_ltr.cbz'), 4, info=COMICINFO_LTR)
    write_cbz(os.path.join(OUT, 'W_rtl.cbz'), 4, info=COMICINFO_RTL)
    write_margin_book(os.path.join(OUT, 'G_margins.cbz'))
    write_exif_book(os.path.join(OUT, 'Z_exif.cbz'))
    write_late_exif_book(os.path.join(OUT, 'Z_exif.cbz'), os.path.join(OUT, 'Z_exif_late.cbz'))
    write_exif_xmp_book(os.path.join(OUT, 'Z_exif.cbz'), os.path.join(OUT, 'Z_exif_xmp.cbz'))
    write_spread_book(os.path.join(OUT, 'H_spreads.cbz'))
    write_webtoon_book(os.path.join(OUT, 'N_webtoon.cbz'))
    write_pdf_book(os.path.join(OUT, 'O_basic.pdf'))
    write_text_pdf(os.path.join(OUT, 'Y_text.pdf'))
    write_encrypted_pdf(os.path.join(OUT, 'O_basic.pdf'), os.path.join(OUT, 'Q_encrypted.pdf'), 'test1234')
    write_epub_book(os.path.join(OUT, 'R_spine.epub'))
    write_tar_book(os.path.join(OUT, 'P_basic.cbt'))
    write_tar_book(os.path.join(OUT, 'X_large.cbt'), 2, sizes=[(1800, 2700)])
    write_7z_book(os.path.join(OUT, 'U_basic.cb7'))
    write_7z_encrypted(os.path.join(OUT, 'V_encrypted.cb7'))
    write_cbz(os.path.join(OUT, 'X_large.cbz'), 6, sizes=[(1800, 2700)])
    write_zip_noimages(os.path.join(OUT, 'L_zip_noimages.zip'))
    write_zip_bzip2(os.path.join(OUT, 'W_bzip2.zip'))
    write_cbz(os.path.join(q, '01_alpha.cbz'), 5)
    write_cbz(os.path.join(q, '02_beta.cbz'), 5)
    write_cbz(os.path.join(q, '03_gamma.cbz'), 5)
    with open(os.path.join(q, '04_readme.txt'), 'w') as f:
        f.write('not a comic\n')
    try:
        write_zipcrypto(os.path.join(OUT, 'I_encrypted.cbz'), 'test1234')
    except Exception as e:
        print('zipcrypto fixture failed:', e)
    write_zip_aes(os.path.join(OUT, 'Z_aes256.cbz'), 'test1234', info=COMICINFO)
    write_zip_aes(os.path.join(OUT, 'Z_aes128.cbz'), 'test1234', n=2, mem='AES128')
    write_bad('J_empty.cbz', b'')
    write_bad('K_notazip.cbz', b'this is not an archive at all')
    # EOCD with a nonzero central-directory start disk: the parser must
    # reject it as multi-disk before counting entries
    write_bad('M_multidisk.zip', b'PK\x05\x06' + b'\x00\x00' + b'\x01\x00' + b'\x00' * 14)
    valid = open(os.path.join(OUT, 'A_mixed.cbz'), 'rb').read()
    write_bad('S_truncated.cbz', valid[:len(valid) // 2])
    corrupt = bytearray(valid)
    eocd = valid.rfind(b'PK\x05\x06')
    cdoff = struct.unpack('<I', valid[eocd + 16:eocd + 20])[0]
    corrupt[cdoff:cdoff + 4] = b'NOPE'
    write_bad('T_corrupt_cd.cbz', bytes(corrupt))

    print('fixtures written to', OUT)
    for root, _, files in os.walk(OUT):
        for f in sorted(files):
            p = os.path.join(root, f)
            print(' ', os.path.relpath(p, OUT), os.path.getsize(p))


if __name__ == '__main__':
    sys.exit(main())
