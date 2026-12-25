import base64
import json
import os
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
FIXTURES = os.path.join(ROOT, 'test-fixtures')
MTIME = 1700000000000

CONSOLE_ALLOWLIST = {
    '[Memory read error -30]',
    '[Unrecognized archive format]',
}


def mobile_test(fn):
    fn.requires_mobile = True
    return fn


class StaticServer:
    def __init__(self, root):
        class Handler(SimpleHTTPRequestHandler):
            def do_GET(self):
                parts = urlsplit(self.path)
                prefix = '/__delay__/'
                if parts.path.startswith(prefix):
                    tail = parts.path[len(prefix):]
                    if '..' in tail.split('/'):
                        self.send_error(404)
                        return
                    try:
                        ms = float(parse_qs(parts.query).get('ms', ['0'])[0])
                    except ValueError:
                        ms = 0
                    time.sleep(max(0, min(ms, 10000)) / 1000)
                    self.path = '/test-fixtures/' + tail
                super().do_GET()

            def end_headers(self):
                self.send_header('Cache-Control', 'no-store')
                super().end_headers()

            def log_message(self, fmt, *args):
                pass

        class QuietServer(ThreadingHTTPServer):
            def handle_error(self, request, client_address):
                if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
                    return
                super().handle_error(request, client_address)

        self.httpd = QuietServer(('127.0.0.1', 0), partial(Handler, directory=root))
        self.httpd.daemon_threads = True
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.httpd.server_address[1]
        self.base_url = f'http://127.0.0.1:{self.port}'

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)


class ReaderTest:
    def __init__(self, browser, base_url, name, mobile=False):
        self.browser = browser
        self.base_url = base_url
        self.name = name
        self.console = []
        opts = {
            'viewport': {'width': 390, 'height': 844},
            'is_mobile': True,
            'has_touch': True,
            'device_scale_factor': 2,
        } if mobile else {
            'viewport': {'width': 1280, 'height': 850},
        }
        self.context = browser.new_context(**opts)
        self.context.set_default_timeout(20000)
        self.page = self.context.new_page()
        self.page.on('console', self._console)
        self.page.on('pageerror', self._pageerror)

    def close(self):
        self.context.close()

    def _console(self, msg):
        self.console.append({
            'source': 'console', 'type': msg.type, 'text': msg.text,
            'location': str(msg.location) if msg.location else '',
        })

    def _pageerror(self, err):
        self.console.append({'source': 'pageerror', 'type': 'error', 'text': str(err), 'location': ''})

    def console_bad(self):
        return [x for x in self.console if x['type'] in ('error', 'warning') and x['text'] not in CONSOLE_ALLOWLIST]

    def assert_console_clean(self):
        bad = self.console_bad()
        if bad:
            lines = [f"{x['type']}: {x['text']}" for x in bad]
            raise AssertionError('console errors or warnings:\n' + '\n'.join(lines))

    def console_text(self):
        return '\n'.join(f"[{x['source']}:{x['type']}] {x['text']} {x['location']}".rstrip() for x in self.console)

    def goto(self, path='/'):
        self.page.goto(self.base_url + path, wait_until='domcontentloaded')
        self.page.wait_for_function("() => !!window.__reader")
        return self.page

    def open_fixture(self, name, expected=None, page_no=None):
        q = quote('test-fixtures/' + name)
        extra = f'&page={page_no}' if page_no is not None else ''
        self.goto(f'/?src={q}{extra}')
        if expected is not None:
            self.wait_pages(expected)
        return self.page

    def open_fixture_file(self, name, expected=None, last_modified=MTIME, await_open=True):
        if not self.page.evaluate('() => !!window.__reader'):
            self.goto('/')
        with open(os.path.join(FIXTURES, name), 'rb') as f:
            data = base64.b64encode(f.read()).decode('ascii')
        self.page.evaluate(
            """async ({b64, name, mtime, wait}) => {
                const s = atob(b64);
                const bytes = new Uint8Array(s.length);
                for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
                const file = new File([bytes], name, { type: 'application/octet-stream', lastModified: mtime });
                const files = await import('/js/files.js');
                const p = files.openFile(file, {
                    kind: 'file',
                    name: file.name,
                    getFile: async () => file,
                });
                if (wait) await p;
            }""",
            {'b64': data, 'name': name, 'mtime': last_modified, 'wait': await_open},
        )
        if expected is not None:
            self.wait_pages(expected)
        return self.page

    def open_fixture_raw(self, name, expected=None, await_open=True):
        if not self.page.evaluate('() => !!window.__reader'):
            self.goto('/')
        with open(os.path.join(FIXTURES, name), 'rb') as f:
            data = base64.b64encode(f.read()).decode('ascii')
        mtime = int(os.path.getmtime(os.path.join(FIXTURES, name)) * 1000)
        self.page.evaluate(
            """async ({b64, name, mtime, wait}) => {
                const s = atob(b64);
                const bytes = new Uint8Array(s.length);
                for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
                const file = new File([bytes], name, { type: 'application/octet-stream', lastModified: mtime });
                const files = await import('/js/files.js');
                const p = files.openFile(file, null);
                if (wait) await p;
            }""",
            {'b64': data, 'name': name, 'mtime': mtime, 'wait': await_open},
        )
        if expected is not None:
            self.wait_pages(expected)
        return self.page

    def fixture_path(self, name):
        return os.path.join(FIXTURES, name)

    def wait_sw(self):
        self.page.evaluate("() => navigator.serviceWorker.ready")
        self.page.wait_for_function("() => !!navigator.serviceWorker.controller")

    def fixture_key(self, name, last_modified=MTIME):
        size = os.path.getsize(os.path.join(FIXTURES, name))
        return f'{name}:{size}:{last_modified}'

    def wait_pages(self, count, timeout=20000):
        self.page.wait_for_function(
            "n => window.__reader && window.__reader.pages && window.__reader.pages.length === n",
            arg=count, timeout=timeout,
        )

    def wait_no_book(self):
        self.page.wait_for_function(
            "() => window.__reader && window.__reader.pages.length === 0 && document.body.classList.contains('nofile')"
        )

    def state(self):
        return self.page.evaluate(
            """() => {
                const r = window.__reader;
                return {
                    idx: r.V.idx, zoom: r.V.zoom, rot: r.V.rot,
                    pages: r.pages.length,
                    settings: { ...r.S },
                    label: document.getElementById('pglabel').textContent,
                    title: document.getElementById('title').textContent,
                    bodyClass: document.body.className,
                    bookmarksPressed: document.getElementById('btnBmk').getAttribute('aria-pressed'),
                };
            }"""
        )

    def wait_idx(self, idx, timeout=20000):
        self.page.wait_for_function("n => window.__reader && window.__reader.V.idx === n", arg=idx, timeout=timeout)

    def wait_label(self, text, timeout=20000):
        self.page.wait_for_function(
            "t => document.getElementById('pglabel').textContent === t", arg=text, timeout=timeout
        )

    def wait_painted(self, min_count=1, timeout=20000):
        self.page.wait_for_function(PAINTED_JS, arg=min_count, timeout=timeout)

    def toast_text(self):
        return self.page.locator('#toast').inner_text()

    def wait_toast(self, text, timeout=20000):
        self.page.wait_for_function(
            "t => document.getElementById('toast').classList.contains('on') && document.getElementById('toast').textContent === t",
            arg=text, timeout=timeout,
        )

    def wait_for(self, check, timeout=20, message='condition not met'):
        end = time.monotonic() + timeout
        last = None
        while time.monotonic() < end:
            try:
                last = check()
                if last:
                    return last
            except Exception as e:
                last = e
            time.sleep(0.05)
        raise AssertionError(f'{message}; last value: {last}')

    def ensure_all_dims(self):
        return self.page.evaluate(
            "async () => { const m = await import('/js/decode.js'); await m.ensureAllDims(); return true; }"
        )

    def ensure_dims(self, idx):
        return self.page.evaluate(
            "async i => { const m = await import('/js/decode.js'); await m.ensureDims(i); return true; }",
            arg=idx,
        )

    def layout_pairs(self):
        return self.page.evaluate(
            "async () => { const m = await import('/js/layout.js'); return m.pairs && m.pairs.map(g => [...g]); }"
        )

    def rotated_dims(self, idx):
        return self.page.evaluate(
            "async i => { const m = await import('/js/decode.js'); return { ...m.rotatedDims(i) }; }",
            arg=idx,
        )

    def click_seg(self, key, value):
        if not self.page.locator('#panel.on').count():
            self.page.keyboard.press('s')
            self.page.wait_for_selector('#panel.on')
        self.page.click(f'#panel [data-set="{key}"] button[data-v="{value}"]')
        self.page.wait_for_function(
            "({k, v}) => String(window.__reader.S[k]) === v",
            arg={'k': key, 'v': value},
        )

    def wait_setting(self, key, value):
        self.page.wait_for_function(
            "({k, v}) => String(window.__reader.S[k]) === v", arg={'k': key, 'v': value}
        )

    def wait_until_gone(self, selector):
        self.page.wait_for_function(
            "s => !document.querySelector(s) || getComputedStyle(document.querySelector(s)).display === 'none'",
            arg=selector,
        )


PAINTED_JS = """
(minCount) => {
    const painted = c => {
        if (!c.width || !c.height) return false;
        const r = c.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
        const cs = getComputedStyle(c);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        try {
            const probe = painted.probe || (painted.probe = document.createElement('canvas'));
            probe.width = probe.height = 1;
            const g = probe.getContext('2d', { willReadFrequently: true });
            if (!g) return false;
            g.clearRect(0, 0, 1, 1);
            g.drawImage(c, c.width >> 1, c.height >> 1, 1, 1, 0, 0, 1, 1);
            if (g.getImageData(0, 0, 1, 1).data[3]) return true;
        } catch { }
        return false;
    };
    return [...document.querySelectorAll('#stage canvas.page, #flowcol canvas.flowpage')].filter(painted).length >= minCount;
}
"""
