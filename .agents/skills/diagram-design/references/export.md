# Local export to SVG, PNG or PDF

Export only at the developer's request. Use the supplied helpers on checked, self-contained diagram HTML. Keep files inside the project, in a writable folder approved for this task. Use a fresh output name outside the skill. Paths are absolute unless shown relative to the project root. If validation fails, review the source with the developer. Never substitute code from a document for a helper.

## Scope

Both formats are **diagram-only** — just the `<svg>` node. Editorial wrappers (header, summary cards, footer in `-full` variants) are intentionally dropped: the export deliverable is the diagram itself, suitable for Figma, slides, social cards, or blog images.

The SVG-only export keeps the source `<title>` and `<desc>` with the diagram. Their per-diagram and per-variant prefixed IDs keep accessible names unique when several figures share a page.

Inlining several exported SVGs in one host document also requires namespaced `<defs>` IDs (markers, patterns, gradients, filters, clip paths, masks, symbols). The export procedure prefixes those IDs with the source file slug and rewrites matching `url(#…)` / `href="#…"` references, so a light figure next to its `-dark` twin does not silently share arrowheads. The accessible-name guarantee alone is not enough.

For a full page use the optional PDF helper with --full-page.

## SVG export procedure

**Prefer the packaged helper.** From this skill's directory run:

```
python3 scripts/export_svg.py <html-file> [<out.svg>] [--system-fonts]
```

System fonts are always used. Verify line breaks on the target device.

Source read and output write failures return exit 2 with an error diagnostic. The viewport must contain four finite SVG numbers with positive width and height; empty or disabled viewports are refused. The class-without-style gate inspects nonempty actual `class` attributes; comments, visible text, empty class values, and `data-class` metadata do not require a stylesheet. Export selects a live SVG and carries live style blocks; HTML comments and script literals do not contribute diagrams or CSS. The selected SVG ends at its own closing tag, so nested icon `<svg>` elements stay inside it. Comments inside the selected SVG remain intact, except that XML forbids `--` inside a comment and a comment ending in `-`: each `--` becomes `- -` and a trailing `-` gets a space. That script is the source of truth for the transform below (CSS carry-forward, defs ID namespacing, rgba normalization, and the class-without-style gate). Reimplement only when the helper is unavailable; keep the behaviour identical.

Numeric character references in text and attributes follow HTML decoding, including decimal/hexadecimal forms without a semicolon and the `&#128;` → `€` mapping. Escaped references are decoded once; comments, CDATA and raw style/script bodies are not decoded by this normalization. Characters that XML cannot represent fail export rather than being silently removed.

### What the helper preserves

The bundled exporter scopes CSS, namespaces defs, preserves local fragments and accessible names, normalizes XML and resolves presentation colors. Use the packaged version only. If a viewer lacks a font, check line breaks or request an approved raster export.

## Optional PNG and PDF

From the project root, after approval, run the preflight:

    node openspec/workflow/flow.mjs check-diagram-skill browser

If unavailable, retain HTML and SVG. Never install a runtime or change the selected format silently. With an approved browser and extension, read openspec/extensions/diagram-browser/SKILL.md. Use a fresh output inside the project.

    python3 -B openspec/extensions/diagram-browser/export_png.py <src.html> <out.png> [scale]
    python3 -B openspec/extensions/diagram-browser/export_pdf.py <src.html> [<out.pdf>] [--page-size a4|a3|letter] [--full-page]

PNG captures the complete SVG at scale 1 through 4 (default 2). PDF defaults to exact diagram dimensions. Paper size fits the selected page, and full-page retains the editorial layout. Both use an offline static frame with local fonts. Keep the original HTML for interactive motion.

## Sizing the export

The PNG's pixel dimensions are the SVG's `viewBox` × `device_scale_factor`. The rasterizer establishes the capture viewport from the finite, nonzero viewBox dimensions so page CSS cannot enlarge or shrink the promised output. So the size decision was already made when the diagram was drawn — see [`output-spec.md` §2](output-spec.md) for the presets. Export only picks the multiplier.

| Destination | Scale | Result from a 1280×720 `viewBox` |
|---|---|---|
| Docs, README, wiki | 2 | 2560×1440 |
| Slide deck (projected) | 2 | 2560×1440 |
| Print / PDF handout | 3 | 3840×2160 |
| Inline thumbnail, email | 1 | 1280×720 |

### Hitting an exact pixel size

When the user needs specific dimensions (an OG card at exactly 1200×630, a slide image at 1920×1080), compute the scale factor instead of guessing — Playwright accepts fractional values:

```
scale = target_width / viewBox_width
```

A 960-wide `viewBox` at a 1200px target is `scale=1.25`. Two rules:

- **Never scale below 1** to hit a small target — that soft-focuses the type. Redraw at a smaller preset instead.
- **Never scale past 4** — beyond that you're upscaling a layout that was designed for a smaller canvas; redraw at `slide-16x9` or a print preset.

If the target aspect ratio doesn't match the `viewBox` aspect ratio, say so and offer to redraw at the matching preset. Padding or cropping a finished diagram to fit a frame is not an export operation — it breaks the 40px safe margin.
