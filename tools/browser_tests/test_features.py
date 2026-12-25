import base64
import os
import shutil
import zipfile
from urllib.parse import quote


def test_epub_spine_order_and_direction(t):
    t.open_fixture_file('R_spine.epub', 3)
    names = t.page.evaluate("() => window.__reader.pages")
    assert names == [
        'OEBPS/img/p 001.jpg',
        'OEBPS/img/p 002.jpg',
        'OEBPS/img/p 003.jpg',
    ], names
    st = t.state()
    assert st['title'] == 'Fixture Epub'
    assert st['settings']['dir'] == 'ltr'
    t.wait_painted()


def test_comicinfo_manga_direction_hint(t):
    t.open_fixture_file('V_ltr.cbz', 4)
    assert t.state()['settings']['dir'] == 'ltr'
    t.page.click('#btnInfo')
    t.page.wait_for_selector('#info.on')
    rows = t.page.evaluate(
        """() => Object.fromEntries([...document.querySelectorAll('#infotable tr')]
            .map(tr => [...tr.children].map(td => td.textContent)))"""
    )
    assert rows.get('Manga') == 'No'
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#info.on')

    t.open_fixture_file('W_rtl.cbz', 4)
    assert t.state()['settings']['dir'] == 'rtl'


def test_encrypted_pdf_password_flow(t):
    t.goto('/')

    t.open_fixture_file('Q_encrypted.pdf', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.click('#askcancel')
    t.wait_until_gone('#ask.on')
    t.wait_toast('Password required')
    t.wait_no_book()

    t.open_fixture_file('Q_encrypted.pdf', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', 'wrong-pass')
    t.page.click('#askok')
    t.page.wait_for_function(
        "() => document.getElementById('ask').classList.contains('on') && document.getElementById('askhint').textContent.includes('Wrong password')"
    )
    t.page.fill('#askinput', 'test1234')
    t.page.click('#askok')
    t.wait_pages(3, timeout=30000)
    t.wait_painted(timeout=20000)


def test_reject_truncated_zip(t):
    t.goto('/')
    t.open_fixture_file('S_truncated.cbz', await_open=True)
    t.wait_toast('Not a zip archive')
    t.wait_no_book()


def test_reject_corrupt_central_directory(t):
    t.goto('/')
    t.open_fixture_file('T_corrupt_cd.cbz', await_open=True)
    t.page.wait_for_function(
        "() => document.getElementById('toast').classList.contains('on') && /zip|archive/i.test(document.getElementById('toast').textContent)"
    )
    t.wait_no_book()


def test_service_worker_cache_scope(t):
    t.goto('/')
    t.wait_sw()
    t.open_fixture('A_mixed.cbz', 12)
    keys = t.page.evaluate(
        """async () => {
            const out = [];
            for (const name of await caches.keys()) {
                if (!name.startsWith('mreader-') || name === 'mreader-share') continue;
                const c = await caches.open(name);
                for (const r of await c.keys()) out.push(r.url);
            }
            return out;
        }"""
    )
    assert keys, 'service worker shell cache is empty'
    assert not any('test-fixtures' in u for u in keys), keys
    assert any('/vendor/pdfjs/pdf.min.mjs' in u for u in keys), keys
    assert any('/vendor/pdfjs/cmaps/UniJIS-UTF8-H.bcmap' in u for u in keys), keys
    assert any('/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf' in u for u in keys), keys
    assert any('/vendor/libarchive/libarchive.wasm' in u for u in keys), keys


def test_vendored_pdf_and_libarchive_open_offline(t):
    t.goto('/')
    t.wait_sw()
    t.context.set_offline(True)
    try:
        t.open_fixture_file('O_basic.pdf', 3)
        t.wait_painted()
        t.page.keyboard.press('q')
        t.wait_no_book()
        t.open_fixture_file('P_basic.cbt', 4)
        t.wait_painted()
    finally:
        t.context.set_offline(False)


def test_keyboard_routes_overlays_menus_and_ranges(t):
    t.open_fixture('A_mixed.cbz', 12)

    t.page.keyboard.press('t')
    t.page.wait_for_selector('#grid.on')
    assert t.page.evaluate("() => document.getElementById('viewport').inert")
    assert 'Page 1' in t.page.evaluate("() => document.activeElement.textContent")
    t.page.keyboard.press('ArrowRight')
    assert 'Page 2' in t.page.evaluate("() => document.activeElement.textContent")
    assert t.state()['idx'] == 0
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#grid.on')
    assert not t.page.evaluate("() => document.getElementById('viewport').inert")

    t.page.keyboard.press('i')
    t.page.wait_for_selector('#info.on')
    t.page.keyboard.press('ArrowLeft')
    assert t.state()['idx'] == 0
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#info.on')

    t.page.keyboard.press('?')
    t.page.wait_for_selector('#help.on')
    t.page.keyboard.press('ArrowLeft')
    assert t.state()['idx'] == 0
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#help.on')

    t.page.click('#btnOpenMenu')
    t.page.wait_for_selector('#openmenu.on')
    first = t.page.evaluate("() => document.activeElement && document.activeElement.textContent")
    t.page.keyboard.press('ArrowDown')
    second = t.page.evaluate("() => document.activeElement && document.activeElement.textContent")
    assert first and second and second != first
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#openmenu.on')
    assert t.state()['idx'] == 0

    t.page.click('#btnOpenMenu')
    t.page.wait_for_selector('#openmenu.on')
    t.page.keyboard.press('Tab')
    t.wait_until_gone('#openmenu.on')
    assert t.page.evaluate("() => document.activeElement && document.activeElement.id") == 'btnOpenMenu'

    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.evaluate("() => document.getElementById('dimslider').focus()")
    t.page.keyboard.press('ArrowLeft')
    assert t.state()['idx'] == 0
    t.wait_setting('dim', '95')
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#panel.on')

    t.page.keyboard.press('ArrowRight')   # default direction is ltr: right is forward
    t.wait_idx(1)


def test_share_target_opens_shared_file(t):
    t.goto('/')
    t.wait_sw()
    t.page.evaluate(
        """() => {
            const form = document.createElement('form');
            form.method = 'post';
            form.action = '/share';
            form.id = 'sharetestform';
            form.enctype = 'multipart/form-data';
            const input = document.createElement('input');
            input.type = 'file';
            input.name = 'file';
            input.id = 'sharetestinput';
            form.appendChild(input);
            document.body.appendChild(form);
        }"""
    )
    t.page.set_input_files('#sharetestinput', t.fixture_path('A_mixed.cbz'))
    t.page.evaluate("() => document.getElementById('sharetestform').submit()")
    t.wait_pages(12, timeout=30000)
    t.wait_painted()
    assert t.page.evaluate(
        "async () => (await (await caches.open('mreader-share')).keys()).length"
    ) == 0


def clear_idb_file_cache(t):
    # persistFile is fire-and-forget inside openFile: wait for the metadata
    # key to land first, then wipe, or the write can race past the clear
    t.page.wait_for_function(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            return ks.some(k => typeof k === 'string' && k.startsWith('fm:'));
        }"""
    )
    t.page.evaluate(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            for (const k of ks)
                if (typeof k === 'string' && (k.startsWith('file:') || k.startsWith('fm:')))
                    await m.idb.remove(k);
        }"""
    )


def test_nohandle_recent_repick_restores_state(t):
    t.goto('/test-nofsa.html')
    assert t.page.evaluate("() => !('showOpenFilePicker' in window)")
    t.open_fixture_raw('A_mixed.cbz', 12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)
    t.page.evaluate("() => window.__reader.writeRecent()")
    clear_idb_file_cache(t)

    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    t.page.wait_for_selector('#recents.on .libcard')
    renamed = t.fixture_path('renamed_copy.cbz')
    shutil.copy2(t.fixture_path('A_mixed.cbz'), renamed)
    try:
        with t.page.expect_file_chooser() as fc_info:
            t.page.click('#recents.on .libcard')
        fc_info.value.set_files(renamed)
        t.wait_pages(12)
        t.wait_idx(3)
    finally:
        os.remove(renamed)


def test_nohandle_recent_reopens_from_session_cache(t):
    t.goto('/test-nofsa.html')
    t.open_fixture_raw('A_mixed.cbz', 12)
    t.page.evaluate(
        """async () => {
            await window.__reader.writeRecent();
            const files = await import('/js/files.js');
            files.closeFile();
        }"""
    )
    t.page.wait_for_selector('#recents.on .libcard')
    chooser = []
    t.page.on('filechooser', lambda fc: chooser.append(fc))
    t.page.click('#recents.on .libcard')
    t.wait_pages(12)
    t.page.wait_for_timeout(300)
    assert not chooser, 'file picker should not open for a cached recent'


def test_nohandle_recent_reopens_after_reload_from_idb(t):
    t.goto('/test-nofsa.html')
    t.open_fixture_raw('A_mixed.cbz', 12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)
    t.page.evaluate("() => window.__reader.writeRecent()")
    # the write is fire-and-forget; wait until the bytes actually landed
    t.page.wait_for_function(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            return ks.some(k => typeof k === 'string' && k.startsWith('file:'));
        }"""
    )

    # the newest recent now silently reopens at boot, same as a live grant
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader && window.__reader.pages.length === 12")
    t.wait_idx(3)

    # and a non-newest recent reopens by click from the same cache
    t.open_fixture_raw('B_even.cbz', 10)
    t.page.evaluate("() => window.__reader.writeRecent()")
    t.page.wait_for_function(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            return ks.filter(k => typeof k === 'string' && k.startsWith('file:')).length === 2;
        }"""
    )
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader && window.__reader.pages.length > 0")
    t.page.evaluate(
        """async () => {
            const files = await import('/js/files.js');
            files.closeFile();
        }"""
    )
    t.page.wait_for_selector('#recents.on .libcard')
    chooser = []
    t.page.on('filechooser', lambda fc: chooser.append(fc))
    t.page.evaluate(
        """() => [...document.querySelectorAll('#recents.on .libcard')]
            .find(c => c.title === 'A_mixed.cbz').click()"""
    )
    t.page.wait_for_function(
        "() => window.__reader.pages.length === 12 && document.title.startsWith('Test Series')"
    )
    t.wait_idx(3)
    t.page.wait_for_timeout(300)
    assert not chooser, 'file picker should not open when the book is in idb'


def test_forget_recent_drops_cached_blob(t):
    t.goto('/test-nofsa.html')
    t.open_fixture_raw('A_mixed.cbz', 12)
    t.page.evaluate("() => window.__reader.writeRecent()")
    t.page.wait_for_function(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            return ks.some(k => typeof k === 'string' && k.startsWith('file:'));
        }"""
    )
    t.page.evaluate(
        """async () => {
            const r = await import('/js/recents.js');
            const recs = await r.bookRecords();
            for (const it of recs) await r.forgetRecent(it);
        }"""
    )
    left = t.page.evaluate(
        """async () => {
            const m = await import('/js/idb.js');
            const ks = await m.idb.keys();
            return ks.filter(k => typeof k === 'string' && (k.startsWith('file:') || k.startsWith('fm:')));
        }"""
    )
    assert not left, left


def test_open_button_skips_menu_without_folder_support(t):
    t.goto('/test-nofsa.html')
    with t.page.expect_file_chooser():
        t.page.click('#btnWelcomeOpen')
    t.page.wait_for_timeout(200)
    assert not t.page.evaluate("() => document.getElementById('openmenu').classList.contains('on')")


def remote_src(name, marker):
    return '/?src=' + quote('test-fixtures/' + name + '?mark=' + marker, safe='/')


def test_remote_keys_include_query(t):
    t.goto(remote_src('A_mixed.cbz', 'one'))
    t.wait_pages(12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)
    t.page.wait_for_function(
        "() => Object.keys(localStorage).some(k => k.startsWith('mreader.pos.remote:') && localStorage.getItem(k) === '3')"
    )
    assert not t.page.evaluate(
        "() => Object.keys(localStorage).some(k => k.includes('mark=one'))"
    )

    t.goto(remote_src('A_mixed.cbz', 'two'))
    t.wait_pages(12)
    assert t.state()['idx'] == 0

    t.goto(remote_src('A_mixed.cbz', 'one'))
    t.wait_pages(12)
    t.wait_idx(3)


def test_remote_recent_repick_matches_bytes(t):
    t.goto(remote_src('A_mixed.cbz', 'one'))
    t.wait_pages(12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)
    t.page.evaluate("() => window.__reader.writeRecent()")
    clear_idb_file_cache(t)

    t.goto('/')
    t.page.wait_for_selector('#recents.on .libcard')
    with t.page.expect_file_chooser() as fc_info:
        t.page.click('#recents.on .libcard')
    fc_info.value.set_files(t.fixture_path('A_mixed.cbz'))
    t.wait_pages(12)
    t.wait_idx(3)
    assert not t.page.evaluate(
        "() => Object.keys(localStorage).some(k => k.includes('mark=one'))"
    )


def aspect_rows(t):
    return t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            const l = await import('/js/layout.js');
            return [0, 1, 3, 4].map(i => {
                const rd = d.rotatedDims(i), bd = l.bookDims(i);
                return { i, src: rd.w / rd.h, out: bd.w / bd.h, cell: l.bookCellWidth / l.bookHeight };
            });
        }"""
    )


def test_page_shape_original_and_uniform(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.click_seg('layout', 'double')
    t.ensure_all_dims()
    t.page.wait_for_function("async () => { const l = await import('/js/layout.js'); return !!l.pairs; }")
    original = aspect_rows(t)
    for row in original:
        assert abs(row['out'] - row['src']) < .0001, row

    t.click_seg('stretch', 'on')
    uniform = aspect_rows(t)
    changed = [r for r in uniform if abs(r['out'] - r['src']) > .001]
    assert changed, uniform
    for row in changed:
        assert abs(row['out'] - row['cell']) < .0001, row


def test_trim_margins_changes_dimensions_and_paints(t):
    t.open_fixture('G_margins.cbz', 6)
    t.ensure_dims(0)
    before = t.rotated_dims(0)
    before_ratio = before['w'] / before['h']

    t.click_seg('crop', 'on')
    crop = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            await d.ensureCrop(0);
            return { crop: await d.ensureCrop(0), dims: { ...d.rotatedDims(0) } };
        }"""
    )
    assert crop['crop']['l'] > .05, crop
    assert crop['crop']['t'] > .04, crop
    ratio = crop['dims']['w'] / crop['dims']['h']
    assert .55 < ratio < before_ratio - .03, (before_ratio, ratio, crop)

    t.wait_painted(timeout=20000)
    pixels = t.page.evaluate(
        """() => {
            const canvas = document.querySelector('#stage canvas.page');
            const scratch = document.createElement('canvas');
            scratch.width = canvas.width; scratch.height = canvas.height;
            const g = scratch.getContext('2d');
            g.drawImage(canvas, 0, 0);
            const px = g.getImageData(Math.min(10, canvas.width - 1), canvas.height >> 1, 1, 1).data;
            return { ratio: canvas.width / canvas.height, px: [...px] };
        }"""
    )
    assert .55 < pixels['ratio'] < .75, pixels
    assert not all(v > 220 for v in pixels['px'][:3]), pixels


def test_canvas_cache_stays_under_byte_cap(t):
    t.open_fixture('X_large.cbz', 6)
    stats = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            await d.ensureAllDims();
            for (const i of [0, 1, 2, 3, 4, 5]) await d.renderPage(i, 3000);
            let bytes = 0;
            for (const rec of d.canvasCache.values())
                for (const canvas of rec.canvasList || [rec.canvas]) bytes += canvas.width * canvas.height * 4;
            const scale = ((navigator.deviceMemory || 4) < 4 ? .5 : 1);
            return { entries: d.canvasCache.size, bytes, cap: 80 * 1024 * 1024 * scale };
        }"""
    )
    assert stats['bytes'] <= stats['cap'], stats
    assert stats['entries'] < 6, stats


def test_loupe_decodes_source_at_higher_resolution(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.wait_for_function(
        "() => { const c = document.querySelector('#stage canvas.page'); return !!c && c.width > 300; }",
        timeout=20000,
    )
    first = t.page.evaluate(
        "async () => (await import('/js/decode.js')).canvasCache.get(0).bitmapWidth"
    )
    t.page.mouse.move(640, 425)
    t.page.keyboard.press('l')
    t.page.wait_for_selector('#loupe.on')

    def sharper():
        widths = t.page.evaluate("() => window.__reader.loupeHiResWidths()")
        return max(widths) if widths and max(widths) > first * 1.1 else None

    improved = t.wait_for(sharper, timeout=10, message='loupe did not decode a sharper page')
    assert improved > first


def test_save_original_page_bytes(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    with t.page.expect_download() as dl_info:
        t.page.click('#btnSaveOrig')
    download = dl_info.value
    assert download.suggested_filename.endswith('.jpg')
    got = open(download.path(), 'rb').read()
    with zipfile.ZipFile(t.fixture_path('A_mixed.cbz')) as z:
        want = z.read('pages/000.jpg')
    assert got == want


def queue_item_data(name):
    with open(os.path.join(os.path.dirname(__file__), '..', '..', 'test-fixtures', name), 'rb') as f:
        return base64.b64encode(f.read()).decode('ascii')


def test_queue_sorts_full_paths(t):
    t.goto('/')
    b64 = queue_item_data('A_mixed.cbz')
    t.page.evaluate(
        """async b64 => {
            const s = atob(b64);
            const bytes = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
            const mk = (name, path) => {
                const file = new File([bytes], name, { type: 'application/octet-stream' });
                return { handle: { name, loose: true, getFile: async () => file }, path };
            };
            const files = await import('/js/files.js');
            files.openQueue([
                mk('01_z.cbz', 'z/01_z.cbz'),
                mk('02_a.cbz', 'a/02_a.cbz'),
            ]);
        }""",
        b64,
    )
    t.wait_pages(12)
    t.page.wait_for_function(
        "() => document.getElementById('queueselect').options.length === 2"
    )
    opts = t.page.eval_on_selector_all('#queueselect option', 'els => els.map(el => el.textContent)')
    assert opts[0].endswith('a/02_a.cbz'), opts
    assert opts[1].endswith('z/01_z.cbz'), opts
    assert t.page.eval_on_selector('#queueselect', 'el => el.value') == '0'
    before = t.page.eval_on_selector('#title', 'el => el.title')
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.select_option('#queueselect', '1')
    t.page.wait_for_function(
        "before => document.getElementById('title').title !== before",
        arg=before,
        timeout=30000,
    )
    after = t.page.eval_on_selector('#title', 'el => el.title')
    assert after != before


def test_folder_queue_resumes_recent_book(t):
    t.goto('/')
    data = {
        'a/01_alpha.cbz': queue_item_data('A_mixed.cbz'),
        'z/02_beta.cbz': queue_item_data('B_even.cbz'),
    }
    t.page.evaluate(
        """async data => {
            const mk = path => {
                const s = atob(data[path]);
                const bytes = new Uint8Array(s.length);
                for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
                const name = path.split('/').pop();
                const file = new File([bytes], name, { type: 'application/octet-stream' });
                return { kind: 'file', name, loose: true, getFile: async () => file };
            };
            const a = mk('a/01_alpha.cbz'), z = mk('z/02_beta.cbz');
            const files = await import('/js/files.js');
            await files.openFile(await z.getFile(), null);
            await window.__reader.writeRecent();
            const dir = {
                kind: 'directory', name: 'fixture',
                values: async function* () { yield a; yield z; },
            };
            files.openDir(dir);
        }""",
        data,
    )
    t.wait_pages(10, timeout=30000)
    t.page.wait_for_function(
        "() => document.getElementById('queueselect').value === '1'"
    )


def test_hidden_recent_undo_and_unhide(t):
    t.open_fixture_raw('A_mixed.cbz', 12)
    t.page.evaluate("() => window.__reader.writeRecent()")
    t.page.keyboard.press('q')
    t.page.wait_for_selector('#recents.on .libcard')

    t.page.click('#recents .libcell > .bmx')
    t.page.wait_for_function("() => !document.getElementById('recents').classList.contains('on')")
    t.page.click('#toast button')
    t.page.wait_for_selector('#recents.on .libcard')

    t.page.click('#recents .libcell > .bmx')
    t.page.wait_for_function("() => !document.getElementById('recents').classList.contains('on')")
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.click('#panel details[data-grp=more] > summary')
    t.page.click('#hiddenrecents button')
    t.page.wait_for_selector('#recents.on .libcard')


def test_idb_v1_page_thumbs_migrate(t):
    t.page.goto(t.base_url + '/test-fixtures/', wait_until='domcontentloaded')
    t.page.evaluate(
        """() => new Promise((res, rej) => {
            const r = indexedDB.open('mreader', 1);
            r.onupgradeneeded = () => r.result.createObjectStore('handles');
            r.onsuccess = () => {
                const db = r.result;
                const tx = db.transaction('handles', 'readwrite');
                tx.objectStore('handles').put(new Blob(['thumb-bytes'], { type: 'image/jpeg' }), 't:book:1:2:0');
                tx.oncomplete = () => { db.close(); res(true); };
                tx.onerror = () => rej(tx.error);
            };
            r.onerror = () => rej(r.error);
        })"""
    )
    t.goto('/')
    got = t.page.evaluate(
        """async () => {
            const m = await import('/js/idb.js');
            const moved = await m.idb.get('t:book:1:2:0', 'thumbs');
            const old = await m.idb.get('t:book:1:2:0', 'handles');
            return { moved: moved && moved.size, type: moved && moved.type, old: old === undefined };
        }"""
    )
    assert got == {'moved': 11, 'type': 'image/jpeg', 'old': True}, got


def test_preset_exit_flow_resets_zoom(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.evaluate("() => window.__reader.setLayout('flow')")
    t.page.keyboard.press('+')
    assert t.page.evaluate('() => window.__reader.V.zoom') > 1
    t.page.evaluate(
        """() => {
            const snap = { ...window.__reader.S, layout: 'single' };
            delete snap.slideshow;
            delete snap.preset;
            localStorage.setItem('mreader.presets', JSON.stringify({ single: snap }));
        }"""
    )
    t.page.click('#btnPreset')
    t.page.wait_for_selector('#presetmenu.on')
    t.page.evaluate(
        """() => [...document.querySelectorAll('#presetmenu button')]
            .find(b => b.textContent === 'single').click()"""
    )
    t.page.wait_for_function("() => window.__reader.S.layout === 'single'")
    assert t.page.evaluate('() => window.__reader.V.zoom') == 1


def test_preset_menu_stays_in_viewport(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.evaluate(
        """() => {
            const p = {};
            for (let i = 0; i < 30; i++) p['Preset ' + i + ' with a long name'] = { fit: 'contain' };
            localStorage.setItem('mreader.presets', JSON.stringify(p));
        }"""
    )
    t.page.click('#btnPreset')
    t.page.wait_for_selector('#presetmenu.on')
    box = t.page.evaluate(
        """() => {
            const r = document.getElementById('presetmenu').getBoundingClientRect();
            const m = document.getElementById('presetmenu');
            return { top: r.top, bottom: r.bottom, vh: innerHeight,
                     scrollable: m.scrollHeight > m.clientHeight };
        }"""
    )
    assert box['top'] >= 0 and box['bottom'] <= box['vh'] + 1, box
    assert box['scrollable'], box


def test_preset_menu_opens_on_welcome(t):
    t.goto('/')
    t.page.keyboard.press('p')
    t.page.wait_for_selector('#presetmenu.on')
    box = t.page.evaluate(
        """() => {
            const r = document.getElementById('presetmenu').getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                     vw: innerWidth, vh: innerHeight };
        }"""
    )
    assert box['left'] >= 0 and box['right'] <= box['vw'] + 1, box
    assert box['top'] >= 0 and box['bottom'] <= box['vh'] + 1, box
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#presetmenu.on')


def test_preset_delete_keeps_focus_in_menu(t):
    t.goto('/')
    t.page.evaluate(
        """() => localStorage.setItem('mreader.presets', JSON.stringify({
            alpha: { fit: 'contain' }, beta: { fit: 'width' }, gamma: { fit: 'height' }
        }))"""
    )
    t.page.keyboard.press('p')
    t.page.wait_for_selector('#presetmenu.on')
    t.page.evaluate(
        """() => {
            const x = document.querySelectorAll('#presetmenu .mrow .mx')[1];
            x.focus(); x.click();
        }"""
    )
    t.page.wait_for_function(
        "() => !JSON.parse(localStorage.getItem('mreader.presets')).beta")
    state = t.page.evaluate(
        """() => ({
            on: document.getElementById('presetmenu').classList.contains('on'),
            cls: document.activeElement && document.activeElement.className,
        })"""
    )
    assert state['on'], state
    assert 'mx' in state['cls'], state


def test_reset_rebuilds_offline_shell_cache(t):
    t.goto('/')
    t.wait_sw()
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.evaluate("() => document.getElementById('btnReset').click()")
    with t.page.expect_navigation(wait_until='domcontentloaded', timeout=10000):
        t.page.evaluate("() => document.getElementById('btnReset').click()")
    t.page.wait_for_function("() => !!window.__reader")
    keys = t.page.evaluate(
        """async () => {
            const out = [];
            for (const name of await caches.keys()) {
                if (!name.startsWith('mreader-')) continue;
                const c = await caches.open(name);
                for (const r of await c.keys()) out.push(r.url);
            }
            return out;
        }"""
    )
    assert any(u.endswith('/style.css') for u in keys), keys
    assert any('/vendor/pdfjs/pdf.worker.min.mjs' in u for u in keys), keys


def test_remote_recent_reopens_from_session_cache(t):
    t.goto(remote_src('A_mixed.cbz', 'cache'))
    t.wait_pages(12)
    t.page.evaluate(
        """async () => {
            await window.__reader.writeRecent();
            const files = await import('/js/files.js');
            files.closeFile();
        }"""
    )
    t.page.wait_for_selector('#recents.on .libcard')
    chooser = []
    t.page.on('filechooser', lambda fc: chooser.append(fc))
    t.page.click('#recents.on .libcard')
    t.wait_pages(12)
    t.page.wait_for_timeout(300)
    assert not chooser, 'file picker should not open for a cached remote recent'


def test_slow_remote_open_does_not_override_user_pick(t):
    t.goto('/?src=' + quote('__delay__/B_even.cbz?ms=1400', safe='/'))
    t.page.wait_for_timeout(150)
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.wait_for_timeout(1700)
    st = t.state()
    assert st['pages'] == 12, st
    assert st['title'] == 'Test Series v3 #12 Fixture Issue', st


def test_changed_handle_recent_replaces_old_record(t):
    t.goto('/')
    with open(t.fixture_path('A_mixed.cbz'), 'rb') as f:
        b64 = base64.b64encode(f.read()).decode('ascii')
    old = 'same.cbz:1:1'
    t.page.evaluate(
        """async ({ b64, old }) => {
            const s = atob(b64);
            const bytes = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
            const idbm = await import('/js/idb.js');
            await idbm.idb.put(old, {
                name: 'same.cbz', fk: old, k: old, ts: 1, title: '', pos: 0, total: 12,
                nohandle: true,
            });
            const file = new File([bytes], 'same.cbz', { lastModified: 2000 });
            const rec = {
                name: 'same.cbz', fk: old, k: old,
                handle: { kind: 'file', getFile: async () => file },
            };
            const recents = await import('/js/recents.js');
            recents.openRecentItem(rec);
        }""",
        {'b64': b64, 'old': old},
    )
    t.wait_pages(12)
    t.page.wait_for_function(
        """async old => {
            const idbm = await import('/js/idb.js');
            return await idbm.idb.get(old) === undefined;
        }""",
        arg=old,
    )


def test_bitmap_decode_normalizes_ignored_resize_and_crop(t):
    t.goto('/')
    t.page.evaluate(
        """() => {
            const native = window.createImageBitmap.bind(window);
            window.createImageBitmap = (src, ...args) => {
                if (args.length === 1 || args.length === 5) return native(src);
                return native(src, ...args);
            };
        }"""
    )
    t.open_fixture_file('X_large.cbt', 2)
    got = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            await d.ensureDims(0);
            const out = await d.decodeAt(0, 700, false, 0, { l: .2, t: .1, r: .05, b: .1 });
            const r = { w: out.width, h: out.height };
            if (out.close) out.close(); else out.width = 0;
            return r;
        }"""
    )
    assert 690 <= got['w'] <= 710, got
    assert 1110 <= got['h'] <= 1130, got


def test_uncached_render_decode_does_not_share_inflight(t):
    t.open_fixture_file('X_large.cbt', 2)
    t.wait_painted(timeout=30000)
    t.page.wait_for_timeout(500)
    got = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            d.resetCanvases();
            const p1 = d.renderPage(0, 811, true);
            const p2 = d.renderPage(0, 811, false);
            const samePromise = p1 === p2;
            const [a, b] = await Promise.all([p1, p2]);
            return { samePromise, sameCanvas: a === b };
        }"""
    )
    assert not got['samePromise'], got
    assert not got['sameCanvas'], got


def test_line_mode_wheel_turns_pages(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.wait_idx(0)
    t.page.evaluate(
        """() => {
            const vp = document.getElementById('viewport');
            for (let n = 0; n < 5; n++) vp.dispatchEvent(new WheelEvent('wheel', {
                deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true,
            }));
        }"""
    )
    t.wait_idx(1)


def test_homebg_transparent_image_stays_png(t):
    import io
    from PIL import Image

    path = f'/tmp/mreader-transparent-{os.getpid()}.png'
    im = Image.new('RGBA', (8, 8), (255, 0, 0, 0))
    im.save(path, 'PNG')
    t.goto('/')
    with t.page.expect_file_chooser() as chooser_info:
        t.page.evaluate("() => document.getElementById('btnHomeBgImg').click()")
    chooser_info.value.set_files(path)
    t.page.wait_for_function(
        """async () => {
            const idbm = await import('/js/idb.js');
            const blob = await idbm.idb.get('homebg');
            return blob && blob.type === 'image/png';
        }"""
    )
    os.remove(path)


def test_homebg_color_input_follows_theme(t):
    t.goto('/')
    assert t.page.eval_on_selector('#homebgcol', 'el => el.value') == '#000000'
    t.page.click('#btnTheme')
    assert t.page.eval_on_selector('#homebgcol', 'el => el.value') == '#ececec'
    t.page.click('#btnTheme')
    assert t.page.eval_on_selector('#homebgcol', 'el => el.value') == '#000000'


WEL_H1 = "() => getComputedStyle(document.querySelector('#welcome h1')).color"
WEL_BRIGHT = "() => document.documentElement.classList.contains('welbright')"


def test_welcome_palette_follows_backdrop(t):
    t.goto('/')
    # dark chrome on the default dark backdrop: light text, no welbright
    assert not t.page.evaluate(WEL_BRIGHT)
    assert t.page.evaluate(WEL_H1) == 'rgb(216, 216, 216)'

    # a light custom backdrop flips the welcome palette even in dark chrome
    t.page.evaluate(
        """() => localStorage.setItem('mreader.homebg', JSON.stringify({ c: '#f0e6d2' }))"""
    )
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    assert t.page.evaluate(WEL_BRIGHT)
    assert t.page.evaluate(WEL_H1) == 'rgb(34, 34, 34)'

    # light chrome on its default light backdrop is bright as well
    t.page.evaluate(
        """() => {
            localStorage.setItem('mreader.theme', 'light');
            localStorage.removeItem('mreader.homebg');
        }"""
    )
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    assert t.page.evaluate(WEL_BRIGHT)
    assert t.page.evaluate(WEL_H1) == 'rgb(34, 34, 34)'

    # and a dark custom backdrop in light chrome goes back to light text
    t.page.evaluate(
        """() => localStorage.setItem('mreader.homebg', JSON.stringify({ c: '#1a1a2e' }))"""
    )
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    assert not t.page.evaluate(WEL_BRIGHT)
    assert t.page.evaluate(WEL_H1) == 'rgb(216, 216, 216)'


def test_grid_palette_follows_reading_bg(t):
    t.open_fixture('A_mixed.cbz', 12)
    cell_color = "() => { const c = document.querySelector('#grid .gcell'); return c ? getComputedStyle(c).color : ''; }"

    # dark chrome on a white reading bg: grid labels go dark
    t.click_seg('bg', 'white')
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#panel.on')
    t.page.keyboard.press('t')
    t.page.wait_for_selector('#grid.on .gcell')
    assert t.page.evaluate(cell_color) == 'rgb(34, 34, 34)'
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#grid.on')

    # light chrome on a black reading bg: grid labels go light
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.click('#panel [data-set="theme"] button[data-v="light"]')
    t.page.wait_for_function("() => document.documentElement.dataset.theme === 'light'")
    t.click_seg('bg', 'black')
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#panel.on')
    t.page.keyboard.press('t')
    t.page.wait_for_selector('#grid.on .gcell')
    assert t.page.evaluate(cell_color) == 'rgb(216, 216, 216)'
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#grid.on')


def test_progfill_keeps_accent_on_dark_reading_bg(t):
    t.open_fixture('A_mixed.cbz', 12)
    # the bar paints on the reading backdrop, not a panel, so light chrome
    # must not swap it for the panel-darkened --acctext
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.click('#panel [data-set="theme"] button[data-v="light"]')
    t.page.wait_for_function("() => document.documentElement.dataset.theme === 'light'")
    t.page.keyboard.press('Escape')
    t.wait_until_gone('#panel.on')
    fill = t.page.evaluate(
        "() => getComputedStyle(document.getElementById('progfill')).backgroundColor"
    )
    assert fill == 'rgb(220, 38, 38)', fill


def test_pinned_recent_sorts_first_and_survives_prune(t):
    t.goto('/')
    t.open_fixture_raw('C_odd.cbz', 11)
    t.page.evaluate("() => window.__reader.writeRecent()")
    t.open_fixture_raw('B_even.cbz', 10)
    t.page.evaluate("() => window.__reader.writeRecent()")
    t.page.keyboard.press('q')
    t.page.wait_for_selector('#recents.on .libcard')
    t.page.wait_for_timeout(900)

    # newest first before pinning
    first = t.page.eval_on_selector('#recents .libcard .t', 'e => e.textContent')
    assert 'B Even' in first, first

    # pin the older book: it jumps ahead of the newer one
    t.page.click('#recents .libcell:nth-child(2) .pinb')
    t.page.wait_for_function(
        "() => document.querySelector('#recents .libcell:nth-child(1) .pinb') && document.querySelector('#recents .libcell:nth-child(1) .pinb').classList.contains('on')"
    )
    first = t.page.eval_on_selector('#recents .libcard .t', 'e => e.textContent')
    assert 'C Odd' in first, first

    # the pin survives a reload and a writeRecent rewrite
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    t.page.wait_for_selector('#recents.on .libcard')
    first = t.page.eval_on_selector('#recents .libcard .t', 'e => e.textContent')
    assert 'C Odd' in first, first
    pinned = t.page.evaluate(
        """async () => {
            const m = await import('/js/recents.js');
            return (await m.bookRecords()).filter(r => r.pinned).length;
        }"""
    )
    assert pinned == 1, pinned

    # panel rows carry the same toggle, and unpinning restores recency order
    t.page.keyboard.press('s')
    t.page.wait_for_selector('#panel.on')
    t.page.click('#panel details[data-grp=more] > summary')
    firstrow = t.page.eval_on_selector('#panelrecents .lrow .rn', 'e => e.textContent')
    assert 'C Odd' in firstrow, firstrow
    t.page.click('#panelrecents .lrow .pinb')
    t.page.wait_for_function(
        "() => !document.querySelector('#recents .libcell .pinb.on')"
    )
    first = t.page.eval_on_selector('#recents .libcard .t', 'e => e.textContent')
    assert 'B Even' in first, first


def test_prune_keeps_pinned_beyond_cap(t):
    t.goto('/')
    # 52 unpinned books plus one pinned book older than all of them
    t.page.evaluate(
        """async () => {
            const m = await import('/js/idb.js');
            const now = Date.now();
            for (let i = 0; i < 52; i++) {
                await m.idb.put('fk' + i, {
                    name: 'book' + i + '.cbz', fk: 'fk' + i, k: 'fk' + i,
                    ts: now - i * 1000, pos: 0, total: 10, nohandle: true,
                });
            }
            await m.idb.put('fkpinned', {
                name: 'pinned.cbz', fk: 'fkpinned', k: 'fkpinned',
                ts: now - 100000, pos: 0, total: 10, nohandle: true, pinned: true,
            });
        }"""
    )
    t.page.evaluate("async () => { const m = await import('/js/recents.js'); await m.pruneRecents(); }")
    survivors = t.page.evaluate(
        """async () => {
            const m = await import('/js/recents.js');
            return (await m.bookRecords()).map(r => r.fk);
        }"""
    )
    assert 'fkpinned' in survivors, survivors[-3:]
    assert 'fk51' not in survivors, 'oldest unpinned should be pruned'
    assert 'fk50' not in survivors, 'second oldest unpinned should be pruned'
    assert 'fk0' in survivors
    assert len(survivors) == 51, len(survivors)


def test_loupe_ends_when_second_finger_lands(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.wait_for_function(
        "() => { const c = document.querySelector('#stage canvas.page'); return !!c && c.width > 300; }",
        timeout=20000,
    )
    t.page.evaluate(
        """async () => {
            const vp = document.getElementById('viewport');
            const pe = (type, id, x, y) => vp.dispatchEvent(new PointerEvent(type, {
                pointerId: id, pointerType: 'touch', clientX: x, clientY: y,
                bubbles: true, cancelable: true }));
            pe('pointerdown', 1, 400, 400);
            await new Promise(r => setTimeout(r, 700));
            pe('pointerdown', 2, 500, 400);
            await new Promise(r => setTimeout(r, 80));
            pe('pointerup', 1, 400, 400);
            await new Promise(r => setTimeout(r, 40));
            pe('pointerup', 2, 500, 400);
            await new Promise(r => setTimeout(r, 250));
            window.__loupeStuck = document.getElementById('loupe').classList.contains('on');
        }"""
    )
    stuck = t.page.evaluate("() => window.__loupeStuck")
    assert not stuck, 'loupe stayed on after a pinch interrupted the hold'


def test_held_key_does_not_repeat_toggle(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.keyboard.press('b')
    t.page.wait_for_function(
        "() => document.getElementById('btnBmk').getAttribute('aria-pressed') === 'true'"
    )
    # a held key repeats keydown; toggles must not machine-gun. an odd
    # count matters: without the guard the state lands back on 'true'
    t.page.evaluate(
        """async () => {
            for (let i = 0; i < 5; i++)
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', repeat: true, bubbles: true }));
            await new Promise(r => setTimeout(r, 80));
            window.__bmkHeld = document.getElementById('btnBmk').getAttribute('aria-pressed');
        }"""
    )
    assert t.page.evaluate("() => window.__bmkHeld") == 'true'
    # zoom steps are the exception: autorepeat should keep working
    t.page.evaluate(
        """async () => {
            for (let i = 0; i < 8; i++)
                window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', repeat: true, bubbles: true }));
            await new Promise(r => setTimeout(r, 80));
            window.__zoomHeld = window.__reader.V.zoom;
        }"""
    )
    assert t.page.evaluate("() => window.__zoomHeld") > 2
