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
