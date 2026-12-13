"""Shared browser isolation for the optional, locally approved exporters."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / ".agents/skills/diagram-design/scripts"))
import diagram_io
import self_check


def save(path, data, suffix):
    with diagram_io.new_output(path, (suffix,)).open("xb") as target:
        target.write(data)


@contextmanager
def offline_page(src, scale=1):
    # Check and render the same bytes. Never navigate to an input URL.
    html = self_check.checked_html(src)
    channel = os.environ.get("DIAGRAM_BROWSER_CHANNEL") or None
    if channel not in {None, "chrome", "msedge"}:
        raise ValueError("Unsupported browser channel")
    from playwright.sync_api import sync_playwright

    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel=channel, chromium_sandbox=True)
        try:
            page = browser.new_page(
                device_scale_factor=scale, offline=True, java_script_enabled=False,
                service_workers="block", accept_downloads=False,
            )
            page.route("**/*", lambda route: route.abort())
            page.set_default_timeout(10000)
            # Retain standards mode and disable document scripts independently of validation.
            policy = ("default-src 'none'; style-src 'unsafe-inline'; img-src data:; "
                      "form-action 'none'; base-uri 'none'")
            prefix = f'<!doctype html><meta http-equiv="Content-Security-Policy" content="{policy}">'
            page.set_content(prefix + re.sub(r"(?i)^\s*<!doctype html\s*>", "", html))
            page.evaluate("document.fonts.ready")
            if not page.locator("[data-motion-root]").evaluate_all(
                "roots => roots.every(root => root.dataset.frame === 'static')"
            ):
                raise ValueError("Motion export requires the complete static frame")
            if not page.locator("svg").first.evaluate("""el => {
                const b = el.viewBox.baseVal;
                return b.width > 0 && b.height > 0 && b.width <= 16384 && b.height <= 16384 &&
                       b.width * b.height * devicePixelRatio ** 2 <= 64000000;
            }"""):
                raise ValueError("Unsupported export dimensions")
            yield page
        finally:
            browser.close()
