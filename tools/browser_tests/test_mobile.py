from harness import mobile_test


@mobile_test
def test_mobile_viewport_smoke(t):
    t.goto('/')
    welcome_overflow = t.page.evaluate(
        """() => ({
            doc: document.documentElement.scrollWidth - innerWidth,
            welcome: document.getElementById('welcome').scrollWidth - innerWidth,
        })"""
    )
    assert welcome_overflow['doc'] <= 1, welcome_overflow
    assert welcome_overflow['welcome'] <= 1, welcome_overflow

    t.open_fixture_file('A_mixed.cbz', 12)
    t.wait_painted()
    t.page.wait_for_selector('#hudtop.show')
    hud = t.page.evaluate(
        """() => [...document.querySelectorAll('#hudtop button, #hudbot button, #hudbot input')]
            .filter(el => getComputedStyle(el).display !== 'none')
            .map(el => el.getBoundingClientRect())
            .map(r => ({left: r.left, right: r.right, width: r.width}))"""
    )
    assert hud
    assert all(r['left'] >= -1 and r['right'] <= 391 for r in hud), hud

    assert t.state()['settings']['dir'] == 'ltr'
    t.page.touchscreen.tap(372, 430)
    t.wait_idx(1, timeout=4000)

    t.click_seg('layout', 'flow')
    t.page.wait_for_function("() => document.querySelectorAll('.flowholder').length === 12")
    overflow = t.page.evaluate(
        """() => {
            const f = document.getElementById('flow');
            const c = document.getElementById('flowcol');
            return {
                doc: document.documentElement.scrollWidth - innerWidth,
                flow: f.scrollWidth - f.clientWidth,
                col: c.scrollWidth - c.clientWidth,
            };
        }"""
    )
    assert overflow['doc'] <= 1, overflow
    assert overflow['flow'] <= 1, overflow
    assert overflow['col'] <= 1, overflow
    inline_sizes = t.page.evaluate(
        """() => [...document.querySelectorAll('.flowpage')]
            .filter(c => c.style.width || c.style.height).length"""
    )
    assert inline_sizes == 0, inline_sizes


@mobile_test
def test_landscape_compact_chrome(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.set_viewport_size({'width': 844, 'height': 390})
    t.page.wait_for_function("() => document.getElementById('pagenav').parentElement.id === 'hudbot'")
    t.wait_painted(1)
    hud = t.page.evaluate(
        """() => {
            const h = id => document.getElementById(id).getBoundingClientRect().height;
            return {
                top: h('hudtop'), bot: h('hudbot'),
                gridPos: getComputedStyle(document.getElementById('btnGrid')).position,
                slidebox: getComputedStyle(document.getElementById('slidebox')).display,
                overflow: document.documentElement.scrollWidth - innerWidth,
            };
        }"""
    )
    assert hud['top'] <= 70 and hud['bot'] <= 70, hud
    assert hud['gridPos'] == 'absolute', hud
    assert hud['slidebox'] == 'none', hud
    assert hud['overflow'] <= 1, hud


@mobile_test
def test_rotation_preserves_reading_position(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.evaluate("() => window.__reader.show(5)")
    t.wait_idx(5)
    for w, h in ((844, 390), (390, 844), (844, 390)):
        t.page.set_viewport_size({'width': w, 'height': h})
        t.page.wait_for_timeout(300)
        st = t.state()
        assert st['idx'] == 5, (w, h, st)
        assert st['pages'] == 12, (w, h, st)
        overflow = t.page.evaluate('() => document.documentElement.scrollWidth - innerWidth')
        assert overflow <= 1, (w, h, overflow)
    assert t.page.evaluate("() => document.getElementById('pagenav').parentElement.id") == 'hudbot'


@mobile_test
def test_mobile_bottom_bar_controls(t):
    t.open_fixture_file('A_mixed.cbz', 12)
    t.page.evaluate("() => document.getElementById('pglabel').click()")
    t.page.wait_for_selector('#ask.on')
    t.page.click('#askcancel')
    t.wait_until_gone('#ask.on')
    t.page.evaluate("() => document.getElementById('btnGrid').click()")
    t.page.wait_for_selector('#grid.on')
    t.page.click('#btnGridX')
    t.wait_until_gone('#grid.on')


@mobile_test
def test_landscape_welcome_fits(t):
    t.goto('/')
    t.page.set_viewport_size({'width': 844, 'height': 390})
    t.page.wait_for_timeout(300)
    ov = t.page.evaluate(
        """() => ({
            doc: document.documentElement.scrollWidth - innerWidth,
            welcome: document.getElementById('welcome').scrollWidth - innerWidth,
        })"""
    )
    assert ov['doc'] <= 1, ov
    assert ov['welcome'] <= 1, ov
