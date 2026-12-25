import json
import os

def test_reject_empty_archive(t):
    t.goto('/')
    t.open_fixture_file('A_mixed.cbz', 12)
    before = t.state()
    assert before['pages'] == 12

    t.open_fixture_file('J_empty.cbz', await_open=True)
    t.wait_toast('Not a supported comic archive')
    after = t.state()
    assert after['pages'] == before['pages']
    assert after['title'] == before['title']
    assert after['bodyClass'] == before['bodyClass']
    assert after['idx'] == before['idx']


def test_reject_not_an_archive(t):
    t.goto('/')
    t.open_fixture_file('K_notazip.cbz', await_open=True)
    t.wait_toast('Not a supported comic archive')
    t.wait_no_book()


def test_reject_zip_without_images(t):
    t.goto('/')
    t.open_fixture_file('L_zip_noimages.zip', await_open=True)
    t.wait_toast('No images found in archive')
    t.wait_no_book()


def test_reject_multidisk_zip(t):
    t.goto('/')
    t.open_fixture_file('M_multidisk.zip', await_open=True)
    t.wait_toast('Multi-disk archives not supported')
    t.wait_no_book()


def test_reject_unsupported_zip_compression(t):
    t.goto('/')
    t.open_fixture_file('W_bzip2.zip', await_open=True)
    t.wait_toast('Unsupported compression method 12')
    t.wait_no_book()


def test_reject_encrypted_7z(t):
    if not os.path.exists(t.fixture_path('V_encrypted.cb7')):
        return
    t.goto('/')
    t.open_fixture_file('V_encrypted.cb7', await_open=True)
    t.wait_toast('Encrypted rar and 7z archives are not supported')
    t.wait_no_book()


def test_encrypted_zip_password_flow(t):
    t.goto('/')

    t.open_fixture_file('I_encrypted.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    assert t.page.locator('#askinput').is_visible()
    t.page.click('#askcancel')
    t.wait_until_gone('#ask.on')
    t.wait_toast('Password required')
    t.wait_no_book()

    t.open_fixture_file('I_encrypted.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', 'wrong-pass')
    t.page.click('#askok')
    t.page.wait_for_function(
        "() => document.getElementById('ask').classList.contains('on') && document.getElementById('askhint').textContent.includes('Wrong password')"
    )
    t.page.fill('#askinput', 'test1234')
    t.page.click('#askok')
    t.wait_pages(4)
    t.wait_painted()


def test_aes_zip_password_flow(t):
    if not os.path.exists(t.fixture_path('Z_aes256.cbz')):
        return
    t.goto('/')

    t.open_fixture_file('Z_aes256.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    assert t.page.locator('#askinput').is_visible()
    t.page.click('#askcancel')
    t.wait_until_gone('#ask.on')
    t.wait_toast('Password required')
    t.wait_no_book()

    t.open_fixture_file('Z_aes256.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', 'wrong-pass')
    t.page.click('#askok')
    t.page.wait_for_function(
        "() => document.getElementById('ask').classList.contains('on') && document.getElementById('askhint').textContent.includes('Wrong password')"
    )
    t.page.fill('#askinput', 'test1234')
    t.page.click('#askok')
    t.wait_pages(4)
    t.wait_painted()


def test_aes128_zip_opens(t):
    if not os.path.exists(t.fixture_path('Z_aes128.cbz')):
        return
    t.goto('/')
    t.open_fixture_file('Z_aes128.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', 'test1234')
    t.page.click('#askok')
    t.wait_pages(2)
    t.wait_painted()


def test_aes_zip_comicinfo_loads(t):
    if not os.path.exists(t.fixture_path('Z_aes256.cbz')):
        return
    t.goto('/')
    t.open_fixture_file('Z_aes256.cbz', await_open=False)
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', 'test1234')
    t.page.click('#askok')
    t.wait_pages(4)
    t.page.click('#btnInfo')
    t.page.wait_for_selector('#info.on')
    rows = t.page.evaluate(
        """() => Object.fromEntries([...document.querySelectorAll('#infotable tr')]
            .map(tr => [...tr.children].map(td => td.textContent)))"""
    )
    assert rows.get('Series') == 'Test Series'
    assert rows.get('Title') == 'Fixture Issue'


def test_bookmarks_position_layout_restore(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)

    t.page.click('#btnBmk')
    t.page.wait_for_function("() => document.getElementById('btnBmk').getAttribute('aria-pressed') === 'true'")
    t.click_seg('layout', 'double')
    t.click_seg('fit', 'width')

    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    t.open_fixture_file('A_mixed.cbz', 12)
    t.wait_label('4-5/12')
    t.page.wait_for_function("() => document.getElementById('btnBmk').getAttribute('aria-pressed') === 'true'")
    st = t.state()
    assert st['idx'] == 3, st
    assert st['settings']['layout'] == 'double', st
    assert st['settings']['fit'] == 'width', st
    assert st['bookmarksPressed'] == 'true', st
    assert st['label'] == '4-5/12', st

    fk = t.fixture_key('A_mixed.cbz')
    stored = t.page.evaluate("k => localStorage.getItem(k)", 'mreader.bmk.' + fk)
    assert json.loads(stored) == [3]
    t.page.click('#btnBmk')
    t.page.wait_for_function("() => document.getElementById('btnBmk').getAttribute('aria-pressed') === 'false'")
    stored = t.page.evaluate("k => localStorage.getItem(k)", 'mreader.bmk.' + fk)
    assert json.loads(stored) == []


def test_jump_and_back_stack(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '8')
    t.page.click('#askok')
    t.wait_idx(7)
    assert t.page.evaluate("() => document.getElementById('btnBack').hidden") is False

    t.page.keyboard.press('Backspace')
    t.wait_idx(0)
    assert t.page.evaluate("() => document.getElementById('btnBack').hidden") is True

    t.page.keyboard.press('PageDown')
    t.wait_idx(1)
    t.page.keyboard.press('PageUp')
    t.wait_idx(0)
    assert t.page.evaluate("() => document.getElementById('btnBack').hidden") is True


def test_remote_src_page_parameter(t):
    t.open_fixture('A_mixed.cbz', 12, page_no=3)
    t.wait_idx(2)
    t.wait_painted()


def test_reset_book_state(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.click('#pglabel')
    t.page.wait_for_selector('#ask.on')
    t.page.fill('#askinput', '4')
    t.page.click('#askok')
    t.wait_idx(3)
    t.page.evaluate("() => window.__reader.rotateBy(90)")
    t.page.evaluate("() => window.__reader.toggleBookmark()")
    t.click_seg('fit', 'width')

    fk = t.fixture_key('A_mixed.cbz')
    t.page.wait_for_function(
        "k => localStorage.getItem('mreader.pos.' + k) === '3'", arg=fk)
    assert t.page.evaluate("k => localStorage.getItem('mreader.rot.' + k)", arg=fk) == '90'
    assert json.loads(t.page.evaluate("k => localStorage.getItem('mreader.bmk.' + k)", arg=fk)) == [3]
    assert t.page.evaluate("k => localStorage.getItem('mreader.fit.' + k)", arg=fk) == 'width'

    # the first click only arms the button
    t.page.evaluate("() => document.getElementById('btnResetBook').click()")
    t.page.wait_for_timeout(200)
    assert t.page.evaluate("k => localStorage.getItem('mreader.pos.' + k)", arg=fk) == '3'
    assert t.state()['idx'] == 3

    t.page.evaluate("() => document.getElementById('btnResetBook').click()")
    t.page.wait_for_function("() => window.__reader.V.idx === 0 && window.__reader.V.rot === 0")
    st = t.state()
    assert st['idx'] == 0, st
    assert st['zoom'] == 1, st
    assert t.page.evaluate("k => localStorage.getItem('mreader.rot.' + k)", arg=fk) is None
    assert t.page.evaluate("k => localStorage.getItem('mreader.bmk.' + k)", arg=fk) is None
    assert t.page.evaluate("k => localStorage.getItem('mreader.fit.' + k)", arg=fk) is None
    assert t.page.evaluate("k => localStorage.getItem('mreader.layout.' + k)", arg=fk) is None
    # measured caches drop too, so trimming re-detects on the next open
    t.page.wait_for_function(
        """async k => {
            const m = await import('/js/idb.js');
            return (await m.idb.get('dim:' + k)) === undefined
                && (await m.idb.get('crop:' + k)) === undefined;
        }""", arg=fk)
    bmcount = t.page.evaluate("() => document.querySelectorAll('#bookmarks .lrow').length")
    assert bmcount == 0, bmcount

    # the book itself and its recent record survive the reset
    assert st['pages'] == 12, st
    t.page.reload(wait_until='domcontentloaded')
    t.page.wait_for_function("() => !!window.__reader")
    t.open_fixture_file('A_mixed.cbz', 12)
    st = t.state()
    assert st['idx'] == 0, st
    assert st['rot'] == 0, st
    assert t.page.evaluate("() => document.getElementById('btnBmk').getAttribute('aria-pressed')") == 'false'
