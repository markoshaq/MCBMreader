#!/usr/bin/env python3
import argparse
import importlib
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from harness import ROOT, ReaderTest, StaticServer

try:
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import sync_playwright
except ImportError:
    print('Playwright is not installed. Set it up with:')
    print('  python3 -m venv .venv')
    print('  .venv/bin/pip install -r tools/browser_tests/requirements.txt')
    print('  .venv/bin/python -m playwright install chromium')
    print('Then run:')
    print('  .venv/bin/python tools/browser_tests/run.py')
    raise SystemExit(2)

MODULES = ['test_open', 'test_layouts', 'test_state', 'test_features', 'test_mobile']
SHOTS = os.path.join(ROOT, '.shots', 'browser-tests')


def discover():
    tests = []
    for modname in MODULES:
        mod = importlib.import_module(modname)
        for name in sorted(dir(mod)):
            if not name.startswith('test_'):
                continue
            fn = getattr(mod, name)
            if callable(fn):
                tests.append((modname, name, fn))
    return tests


def artifact_paths(test_id):
    safe = ''.join(c if c.isalnum() or c in '._-' else '_' for c in test_id)
    return (
        os.path.join(SHOTS, safe + '.png'),
        os.path.join(SHOTS, safe + '.console.txt'),
        os.path.join(SHOTS, safe + '.error.txt'),
    )


def save_failure(t, test_id, exc):
    os.makedirs(SHOTS, exist_ok=True)
    png, console_path, error_path = artifact_paths(test_id)
    try:
        t.page.screenshot(path=png, full_page=True)
    except Exception:
        pass
    with open(console_path, 'w', encoding='utf-8') as f:
        f.write(t.console_text())
        if t.console_text():
            f.write('\n')
    with open(error_path, 'w', encoding='utf-8') as f:
        traceback.print_exception(type(exc), exc, exc.__traceback__, file=f)
    return png, console_path, error_path


def main():
    ap = argparse.ArgumentParser(description='Run browser tests for the comic reader')
    ap.add_argument('--headed', action='store_true', help='show the browser')
    ap.add_argument('--filter', metavar='TEXT', default='', help='run tests whose name contains TEXT')
    args = ap.parse_args()

    tests = discover()
    needle = args.filter.lower()
    if needle:
        tests = [x for x in tests if needle in x[1].lower() or needle in x[0].lower()]
    if not tests:
        print('no tests matched')
        return 1

    server = StaticServer(ROOT)
    passed = failed = skipped = 0
    try:
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=not args.headed)
            except PlaywrightError as e:
                print('Chromium is not installed for Playwright. Run:')
                print('  .venv/bin/python -m playwright install chromium')
                print(str(e).splitlines()[0] if str(e) else '')
                return 2
            for modname, name, fn in tests:
                test_id = f'{modname}.{name}'
                mobile = bool(getattr(fn, 'requires_mobile', False))
                t = ReaderTest(browser, server.base_url, test_id, mobile=mobile)
                try:
                    fn(t)
                    t.assert_console_clean()
                    for path in artifact_paths(test_id):
                        try:
                            os.remove(path)
                        except FileNotFoundError:
                            pass
                    print(f'pass {test_id}')
                    passed += 1
                except Exception as e:
                    failed += 1
                    png, console_path, error_path = save_failure(t, test_id, e)
                    first = str(e).splitlines()[0] if str(e) else type(e).__name__
                    print(f'fail {test_id}: {first}')
                    print(f'  artifacts: {png} {console_path} {error_path}')
                finally:
                    try:
                        t.close()
                    except Exception:
                        pass
    finally:
        server.close()

    print(f'{passed} passed, {failed} failed, {skipped} skipped')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
