import os
import re

from harness import FIXTURES, ROOT


def test_boot_welcome_clean(t):
    t.goto('/')
    assert t.page.locator('#welcome').is_visible()
    assert t.page.locator('#btnWelcomeOpen').count() == 1
    t.page.click('#btnWelcomeOpen')
    t.page.wait_for_selector('#openmenu.on')
    items = t.page.locator('#openmenu [role=menuitem]').all_text_contents()
    assert 'Open file' in items
    assert 'Open folder' in items


def test_modulepreloads_cover_static_import_graph(t):
    t.goto('/')
    seen = set()
    stack = ['app.js']
    while stack:
        fn = stack.pop()
        if fn in seen:
            continue
        seen.add(fn)
        src = open(os.path.join(ROOT, 'js', fn), encoding='utf-8').read()
        stack += re.findall(r"import(?:[^'\"]*?from\s*)?['\"]\./([^'\"]+\.js)['\"]", src)
    for page in ('index.html', 'test-nofsa.html'):
        html = open(os.path.join(ROOT, page), encoding='utf-8').read()
        pre = set(re.findall(r'<link rel="modulepreload" href="js/([^"]+\.js)">', html))
        assert pre == seen, f'{page}: missing {sorted(seen - pre)}, extra {sorted(pre - seen)}'
    count = t.page.locator('link[rel=modulepreload]').count()
    assert count == len(seen)


def test_sw_shell_js_list_matches_disk(t):
    sw = open(os.path.join(ROOT, 'sw.js'), encoding='utf-8').read()
    seg = re.search(r'\.\.\.\[(.*?)\]\.map\(n => ', sw, re.S)
    assert seg, 'sw.js SHELL module list not found'
    names = set(re.findall(r"'([^']+)'", seg.group(1)))
    disk = {f[:-3] for f in os.listdir(os.path.join(ROOT, 'js')) if f.endswith('.js')}
    assert names == disk, f'SHELL js list {sorted(names)} vs js/ {sorted(disk)}'
    # test-nofsa files are dev-only; they must stay out of the shell pre-cache
    shell = re.search(r'const SHELL = \[(.*?)\];', sw, re.S).group(1)
    assert 'test-nofsa' not in shell, 'test-nofsa files leaked into the shell cache'


def test_nofsa_page_stays_in_sync(t):
    a = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    b = open(os.path.join(ROOT, 'test-nofsa.html'), encoding='utf-8').read()
    b = b.replace('<script src="test-nofsa.js"></script>\n', '', 1)
    assert a == b, 'test-nofsa.html drifted from index.html'


def test_open_cbz_mixed(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.wait_label('1/12')
    st = t.state()
    assert 'hasfile' in st['bodyClass'].split()
    assert st['label'] == '1/12'
    t.wait_painted()
    assert st['title'] == 'Test Series v3 #12 Fixture Issue'
    assert t.page.evaluate('() => document.title') == 'Test Series v3 #12 Fixture Issue - MCBMreader'
    assert t.page.eval_on_selector(
        '#stage canvas.page',
        "el => [el.getAttribute('role'), el.getAttribute('aria-label')]",
    ) == ['img', 'Page 1']

    t.page.click('#btnInfo')
    t.page.wait_for_selector('#info.on')
    rows = t.page.evaluate(
        """() => Object.fromEntries([...document.querySelectorAll('#infotable tr')]
            .map(tr => [...tr.children].map(td => td.textContent)))"""
    )
    for key, value in {
        'Series': 'Test Series',
        'Volume': '3',
        'Number': '12',
        'Title': 'Fixture Issue',
        'Writer': 'Writer One',
        'Art': 'Penciller Two',
        'Inks': 'Inker Three',
        'Colors': 'Colorist Four',
        'Publisher': 'Test Publisher',
        'Year': '2024',
        'Genre': 'Test',
        'Summary': 'A short summary for the fixture book.',
        'Pages': '12',
    }.items():
        assert rows.get(key) == value, f'{key}: {rows.get(key)!r}'
    t.page.click('#btnInfoX')

    t.page.click('#btnGrid')
    t.page.wait_for_selector('#grid.on')
    t.page.wait_for_function("() => document.querySelectorAll('#grid .gcell').length === 12")


def test_open_pdf_basic(t):
    t.open_fixture('O_basic.pdf')
    t.wait_pages(3, timeout=30000)
    t.wait_painted(timeout=20000)


def test_open_pdf_text_uses_standard_fonts(t):
    t.open_fixture('Y_text.pdf')
    t.wait_pages(1, timeout=30000)
    t.wait_painted(timeout=20000)
    dark = t.page.evaluate(
        """() => {
            const src = document.querySelector('#stage canvas');
            const cv = document.createElement('canvas');
            cv.width = src.width; cv.height = src.height;
            const g = cv.getContext('2d');
            g.drawImage(src, 0, 0);
            const d = g.getImageData(0, 0, cv.width, cv.height).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4)
                if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) n++;
            return n;
        }"""
    )
    assert dark > 1000, dark


def test_open_tar_basic(t):
    t.open_fixture('P_basic.cbt')
    t.wait_pages(4, timeout=30000)
    t.wait_painted(timeout=20000)


def test_open_7z_basic(t):
    if not os.path.exists(os.path.join(FIXTURES, 'U_basic.cb7')):
        return
    t.open_fixture('U_basic.cb7')
    t.wait_pages(4, timeout=30000)
    t.wait_painted(timeout=20000)
