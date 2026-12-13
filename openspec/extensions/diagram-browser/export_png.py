#!/usr/bin/env python3
"""Rasterize the first SVG in a diagram HTML file with Playwright."""

from __future__ import annotations

import argparse
import math
import pathlib
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from offline_page import offline_page, save, diagram_io


def exact_size_scale(value: str) -> float:
    try:
        scale = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("scale must be a number") from exc
    if not math.isfinite(scale) or not 1 <= scale <= 4:
        raise argparse.ArgumentTypeError("scale must be between 1 and 4")
    return scale


def screenshot(src: pathlib.Path, scale: float = 2) -> bytes:
    if not math.isfinite(scale) or not 1 <= scale <= 4:
        raise ValueError("Expected scale from 1 to 4")
    with offline_page(src, scale) as page:
        svg = page.locator("svg").first
        # Capture at one CSS pixel per viewBox unit before applying the multiplier.
        svg.evaluate(
            """el => {
                const box = el.viewBox.baseVal;
                if (![box.width, box.height].every(n => Number.isFinite(n) && n > 0))
                    throw new Error('PNG export requires a nonzero finite viewBox');
                for (const [axis, size] of [['width', box.width], ['height', box.height]])
                    for (const prefix of ['', 'min-', 'max-'])
                        el.style.setProperty(prefix + axis, size + 'px', 'important');
            }"""
        )
        # Release every clipping ancestor so a wide SVG is captured whole.
        svg.evaluate(
            "el => { for (let a = el.parentElement; a; a = a.parentElement) "
            "a.style.setProperty('overflow', 'visible', 'important'); }"
        )
        return svg.screenshot(omit_background=True, animations="disabled")


def rasterize(src: pathlib.Path, out: pathlib.Path, scale: float = 2) -> None:
    diagram_io.new_output(out, (".png",))
    save(out, screenshot(src, scale), ".png")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src", type=pathlib.Path, help="diagram HTML input")
    parser.add_argument("out", type=pathlib.Path, help="PNG output")
    parser.add_argument("scale", nargs="?", type=exact_size_scale, default=2)
    args = parser.parse_args()
    rasterize(args.src, args.out, args.scale)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
