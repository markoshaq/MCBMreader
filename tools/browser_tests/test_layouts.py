def test_single_layout_keyboard_navigation(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.click_seg('layout', 'single')
    t.wait_idx(0)

    t.page.keyboard.press('PageDown')
    t.wait_idx(1)
    t.page.keyboard.press('PageUp')
    t.wait_idx(0)

    assert t.state()['settings']['dir'] == 'ltr'
    t.page.keyboard.press('ArrowRight')
    t.wait_idx(1)
    t.page.keyboard.press('ArrowLeft')
    t.wait_idx(0)

    t.click_seg('dir', 'rtl')
    t.page.keyboard.press('ArrowLeft')
    t.wait_idx(1)
    t.page.keyboard.press('ArrowRight')
    t.wait_idx(0)


def test_double_layout_pairing(t):
    t.open_fixture('B_even.cbz', 10)
    t.click_seg('layout', 'double')
    t.ensure_all_dims()
    normal = [[0], [1, 2], [3, 4], [5, 6], [7, 8], [9]]
    shifted = [[0], [1], [2, 3], [4, 5], [6, 7], [8, 9]]

    def pairs():
        return t.layout_pairs()

    t.wait_for(lambda: pairs() == normal, message='normal pairing did not build')
    t.click_seg('pairshift', 'on')
    t.wait_for(lambda: pairs() == shifted, message='shifted pairing did not build')

    t.open_fixture_file('H_spreads.cbz', 8)
    t.ensure_all_dims()
    def wide_pairs_ready():
        got = pairs()
        return got if got and len(got) == 8 else None

    wide_pairs = t.wait_for(wide_pairs_ready, message='spread-book pairing did not build')
    assert all(len(g) == 1 for g in wide_pairs), wide_pairs


def test_scroll_layout_builds(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.click_seg('layout', 'flow')
    t.page.wait_for_function("() => document.querySelectorAll('.flowholder').length === 12")
    t.wait_painted()
    dims = t.page.evaluate(
        """() => {
            const f = document.getElementById('flow');
            return {scrollHeight: f.scrollHeight, clientHeight: f.clientHeight};
        }"""
    )
    assert dims['scrollHeight'] > dims['clientHeight']

    t.page.evaluate("() => { const f = document.getElementById('flow'); f.scrollTop = f.scrollHeight; }")
    t.wait_idx(11)
    t.wait_label('12/12')


def test_webtoon_tall_pages_slice(t):
    t.open_fixture('N_webtoon.cbz', 3)
    t.click_seg('layout', 'flow')
    t.page.wait_for_function("() => document.querySelectorAll('.flowholder').length === 3")
    t.click_seg('webtoon', 'on')
    t.page.wait_for_function(
        """() => {
            const h = document.querySelector('.flowholder[data-i="0"]');
            return h && h.clientHeight > innerHeight && h.querySelectorAll('canvas.flowpage').length >= 2;
        }"""
    )
    t.wait_painted(timeout=20000)
    overflow = t.page.evaluate(
        """() => {
            const f = document.getElementById('flow');
            const c = document.getElementById('flowcol');
            return {
                flow: f.scrollWidth - f.clientWidth,
                col: c.scrollWidth - c.clientWidth,
                doc: document.documentElement.scrollWidth - innerWidth,
            };
        }"""
    )
    assert overflow['flow'] <= 1, overflow
    assert overflow['col'] <= 1, overflow
    assert overflow['doc'] <= 1, overflow


def test_exif_orientation_uses_visual_dimensions(t):
    t.open_fixture('Z_exif.cbz', 1)
    t.ensure_dims(0)
    d = t.rotated_dims(0)
    assert d['w'] > d['h'], d
    assert abs(d['w'] / d['h'] - 1300 / 900) < .02, d
    t.wait_painted(timeout=15000)
    ratio = t.page.evaluate(
        "() => { const cv = document.querySelector('#stage canvas.page'); return cv.width / cv.height; }"
    )
    assert ratio > 1, ratio

    t.click_seg('crop', 'on')
    cropped = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            await d.ensureCrop(0);
            return { ...d.rotatedDims(0) };
        }"""
    )
    assert cropped['w'] / cropped['h'] > d['w'] / d['h'] + .04, (d, cropped)
    t.wait_painted(timeout=15000)


def test_trim_margins_reduces_page_dimensions(t):
    t.open_fixture('G_margins.cbz', 6)
    t.ensure_dims(0)
    before = t.rotated_dims(0)
    assert before['w'] == 1100 and before['h'] == 1500, before

    t.click_seg('crop', 'on')

    def cropped():
        d = t.rotated_dims(0)
        return d if d['w'] < before['w'] * 0.8 and d['h'] < before['h'] * 0.8 else None

    after = t.wait_for(cropped, timeout=15, message='crop did not reduce dimensions')
    assert after['w'] < before['w'] * 0.8
    assert after['h'] < before['h'] * 0.8
    t.wait_painted(timeout=15000)

    t.click_seg('crop', 'off')

    def restored():
        d = t.rotated_dims(0)
        return d if d['w'] >= before['w'] * 0.95 and d['h'] >= before['h'] * 0.95 else None

    final = t.wait_for(restored, message='dimensions did not return after crop off')
    assert final == before


def test_exif_orientation_after_frame_header(t):
    t.open_fixture('Z_exif_late.cbz', 1)
    t.ensure_dims(0)
    d = t.rotated_dims(0)
    assert d['w'] > d['h'], d
    assert abs(d['w'] / d['h'] - 1300 / 900) < .02, d


def test_exif_orientation_survives_xmp_segment(t):
    t.open_fixture('Z_exif_xmp.cbz', 1)
    t.ensure_dims(0)
    d = t.rotated_dims(0)
    assert d['w'] > d['h'], d
    assert abs(d['w'] / d['h'] - 1300 / 900) < .02, d


def test_pdf_flow_renders_above_point_size(t):
    t.open_fixture('O_basic.pdf', 3)
    t.page.evaluate("() => { window.__reader.S.floww = 100; window.__reader.setLayout('flow'); }")
    t.page.wait_for_selector('.flowholder canvas')
    t.page.wait_for_function(
        "() => document.querySelector('.flowholder canvas').width > 1000",
        timeout=10000,
    )


def test_rotated_thumbs_follow_page_rotation(t):
    t.open_fixture('A_mixed.cbz', 12)
    t.page.evaluate("() => document.getElementById('btnRot').click()")
    got = t.page.evaluate(
        """async () => {
            const th = await import('/js/thumbs.js');
            const cv = await th.thumbFor(0);
            return { w: cv.width, h: cv.height };
        }"""
    )
    assert got['w'] > got['h'], got


def test_pdf_decode_rotation_and_cache_cap(t):
    t.open_fixture('O_basic.pdf', 3)
    got = t.page.evaluate(
        """async () => {
            const d = await import('/js/decode.js');
            window.__reader.V.rot = 90;
            d.resetCanvases();
            const rotated = await d.renderPage(0, 700, true);
            const rotatedW = rotated.width;
            window.__reader.V.rot = 0;
            d.resetCanvases();
            const a = await d.renderPage(0, 5000, true);
            const b = await d.renderPage(0, 5000, true);
            return { rotatedW, cappedW: a.width, cacheHit: a === b };
        }"""
    )
    assert 690 <= got['rotatedW'] <= 710, got
    assert got['cappedW'] == 2800, got
    assert got['cacheHit'], got
