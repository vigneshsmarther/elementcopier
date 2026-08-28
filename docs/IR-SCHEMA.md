# Capture IR — schema v1

The intermediate representation between the Chrome extension (capture) and the
Elementor emitter. Both sides target this; neither talks to the other directly.

Design rules:

1. **Lossless before opinionated.** The IR records what the page *is*, in CSS
   terms. Normalising values into Elementor control shapes is the emitter's job,
   not the capturer's. If the IR starts making layout decisions, the two halves
   become impossible to test separately.
2. **Every style is a layer, keyed by when it applies.** There is no "the style"
   of a node — there is a base layer plus zero or more conditional layers.
3. **Provenance is kept.** Every layer records the selector it came from, so a
   wrong output can be traced to a source rule without re-running capture.

---

## Top level

```json
{
  "ir_version": "1.0",
  "meta": {
    "source_url": "https://example.com/page",
    "captured_at": "2026-08-27T10:04:00Z",
    "viewport": { "width": 1440, "height": 900, "dpr": 2 },
    "selection": "section.hero > div.container",
    "user_agent": "..."
  },
  "tokens": { "--brand": "#C4185C", "--gap": "30px" },
  "assets": { "img_01": { ... }, "font_01": { ... } },
  "animations": { "fadeUp": { ...Keyframes } },
  "root": { ...Node }
}
```

`tokens` holds custom properties resolved from `:root` / `html` / `body`. The
emitter may inline them or re-declare them on the output container; keeping them
separate makes that a choice rather than a loss.

---

## Node

```json
{
  "id": "n_014",
  "tag": "div",
  "role": "box",
  "component": null,
  "content": null,
  "asset": null,
  "geometry": { "x": 120, "y": 840, "w": 300, "h": 386 },
  "layers": [ ...StyleLayer ],
  "children": [ ...Node ]
}
```

| Field | Notes |
|---|---|
| `id` | Stable within one capture. Referenced by `StyleLayer.trigger`. |
| `role` | `box`, `text`, `media`, `link`, `list`, `icon`, `component`. Drives widget choice. |
| `component` | Set only when `role: "component"` — `carousel`, `tabs`, `accordion`, `modal`. |
| `content` | Shape depends on role, see below. |
| `asset` | Asset id for `media` / background images. |
| `geometry` | Rendered box at capture viewport. **Validation and debugging only** — never emitted as layout. A converter that positions from geometry produces brittle absolute layouts. |

### content by role

```json
"text":  { "text": "Thinks, Learns, and Scales", "html": "Thinks, Learns, and<br> Scales" }
"media": { "alt": "...", "asset": "img_01" }
"link":  { "href": "https://...", "target": "_blank", "text": "Read More" }
"list":  { "ordered": false, "items": ["...", "..."] }
```

Keep both `text` and `html`. The `<br>` in ROX titles is a real authoring
decision the emitter may want to preserve or strip.

---

## StyleLayer

The core of the schema. A layer is a set of CSS declarations plus the conditions
under which they apply.

```json
{
  "state":   "base",
  "trigger": null,
  "target":  "self",
  "media":   null,
  "props":   { "background": "#fff", "border-radius": "8px" },
  "origin":  { "selector": ".vertical-card", "specificity": [0,1,0], "sheet": "inline" }
}
```

| Field | Values | Meaning |
|---|---|---|
| `state` | `base` \| `hover` \| `focus` \| `active` \| `focus-visible` | Interaction state that activates the layer. |
| `trigger` | `null` \| `"self"` \| node id | **Which node's state activates it.** `null` for base. |
| `target` | `self` \| `::before` \| `::after` \| `marker` \| `placeholder` | What the declarations paint. |
| `media` | `null` \| `{ "min_width": 768, "max_width": 1024 }` | Breakpoint condition. |
| `props` | `{ css-property: value }` | Flat CSS, **longhand only** (see below). |
| `important` | `["bottom"]` | Properties in `props` declared `!important`. |
| `origin` | selector, specificity, sheet, `order` | Provenance and cascade position. |

`state`, `trigger`, `target` and `media` together form the layer's key. Two
layers with the same key must be merged at capture time, in cascade order.

### Why `trigger` exists

This rule from the ROX cards is the case that motivates the whole design:

```css
.vertical-card:hover .card-overlay { bottom: 0; }
```

The styled node is the overlay; the node whose hover activates it is the card.
Modelling hover as a boolean on the element loses that relationship entirely,
and the overlay ends up either always-open or never-open. As a layer:

```json
{ "state": "hover", "trigger": "n_014", "target": "self",
  "props": { "bottom": "0" },
  "origin": { "selector": ".vertical-card:hover .card-overlay" } }
```

The emitter now knows it must scope the generated rule to the *card's* hover, not
the overlay's — the difference between a working card and a dead one.

---

## Where each layer's values come from

Capture uses two sources, and the choice per layer is not arbitrary:

| Layer | Source | Why |
|---|---|---|
| `base` / `self` | `getComputedStyle(el)` | Fully resolved: cascade applied, `var()` substituted, relative units in px. |
| `base` / `::before`, `::after` | `getComputedStyle(el, '::after')` | Pseudo-elements *are* computable — this is why they need not be a blind spot. |
| `hover`, `focus`, `active` | CSSOM rule scan | Not reachable from computed style at rest. Read `document.styleSheets` → `cssRules`, keep `CSSStyleRule`s whose `selectorText` contains the state, and test the base selector with `element.matches()`. |
| `media` | `CSSMediaRule` | Same scan, bucketed by media condition. |

Record only the **declarations authored in the rule** for conditional layers, not
a full computed dump — a hover rule that sets one property should produce a
one-property layer, so the emitter can tell "changes on hover" from "happens to
have this value".

### Inherited properties

A lifted section loses ancestors it never captured. At capture time, walk from
the selection root to `<html>` and bake inheritable resolved properties
(`color`, `font-family`, `font-size`, `line-height`, `letter-spacing`,
`text-align`, `text-transform`, `visibility`) onto the root node's base layer.
Skipping this is the classic cause of "it looked right on the source site".

---

## Assets

```json
"assets": {
  "img_01": {
    "type": "image",
    "src": "https://example.com/assets/img/Think.jpg",
    "srcset": null,
    "natural": { "w": 800, "h": 600 },
    "bytes": 36311,
    "local_id": null
  },
  "font_01": {
    "type": "font",
    "family": "Roboto",
    "weights": [400, 500, 700],
    "source": "google"
  }
}
```

`local_id` is filled by the WordPress side once the asset is sideloaded into the
media library. Assets are **never** inlined as base64 — a section with a few
photographs would exceed practical clipboard limits.

---

## Components

When capture recognises an interactive component, it records the semantics
rather than the frozen DOM:

```json
{
  "id": "n_040",
  "role": "component",
  "component": "carousel",
  "detection": {
    "library": "swiper",
    "confidence": "high",
    "evidence": ["class:swiper", "class:swiper-wrapper", "data-slider-options"]
  },
  "params": { "slides_per_view": { "0": 1, "768": 2, "1200": 4 }, "loop": true },
  "children": [ ...slide Nodes ]
}
```

Critical: **drop Swiper's duplicated loop slides and inline `transform`
positioning.** The live DOM is one frozen frame of a running animation; capturing
it literally produces a broken static row. Slides must be the real, deduplicated
set, and any node carrying `swiper-slide-duplicate` is discarded.

If detection confidence is low, emit `role: "box"` and let it convert as a plain
container rather than guessing at a component contract.

---

## Emitter contract

The emitter walks nodes and resolves each to an output, applying a fixed ladder
per layer:

1. **Native Elementor control** where `hover-controls.json` has a match at
   `high` confidence.
2. **Bridge widget control** where the bridge plugin defines one — this is where
   `transform`, `transition` and pseudo-element layers land, since Elementor
   ships no control for them.
3. **Per-element custom CSS**, scoped to a generated class, for anything the
   first two cannot express.

A layer that reaches step 3 should be **logged, not silently dropped**. Silent
truncation is what makes a converter feel like it "mostly works" while quietly
losing the details that matter.

---

## Worked example — one ROX hover card

Source:

```css
.vertical-card          { position: relative; width: 300px; background: #fff;
                          border-radius: 8px; overflow: hidden;
                          transition: transform .3s ease; }
.vertical-card:hover    { transform: translateY(-5px); }
.card-overlay           { position: absolute; bottom: -100%; height: 100%;
                          background: rgba(0,0,0,.8); transition: bottom .4s ease; }
.vertical-card:hover
  .card-overlay         { bottom: 0; }
```

IR (abridged):

```json
{
  "id": "n_014", "tag": "div", "role": "box",
  "layers": [
    { "state": "base", "trigger": null, "target": "self",
      "props": { "position": "relative", "width": "300px", "background": "#fff",
                 "border-radius": "8px", "overflow": "hidden",
                 "transition": "transform .3s ease" },
      "origin": { "selector": ".vertical-card" } },

    { "state": "hover", "trigger": "self", "target": "self",
      "props": { "transform": "translateY(-5px)" },
      "origin": { "selector": ".vertical-card:hover" } }
  ],
  "children": [
    { "id": "n_015", "tag": "h3", "role": "text",
      "content": { "text": "Thinks, Learns, and Scales",
                   "html": "Thinks, Learns, and<br> Scales" },
      "layers": [ { "state": "base", "trigger": null, "target": "self",
                    "props": { "background-color": "#000", "color": "#fff",
                               "padding": "15px 10px", "text-align": "center" } } ] },

    { "id": "n_016", "tag": "img", "role": "media", "asset": "img_01",
      "layers": [ { "state": "base", "trigger": null, "target": "self",
                    "props": { "width": "100%", "height": "auto", "display": "block" } } ] },

    { "id": "n_017", "tag": "a", "role": "box",
      "layers": [
        { "state": "base", "trigger": null, "target": "self",
          "props": { "position": "absolute", "bottom": "-100%", "height": "100%",
                     "background": "rgba(0,0,0,.8)", "transition": "bottom .4s ease" },
          "origin": { "selector": ".card-overlay" } },

        { "state": "hover", "trigger": "n_014", "target": "self",
          "props": { "bottom": "0" },
          "origin": { "selector": ".vertical-card:hover .card-overlay" } }
      ]
    }
  ]
}
```

The two hover layers are what every surveyed tool drops. One is a `transform`,
which no Elementor control can express and which therefore routes to the bridge
widget. The other is ancestor-triggered, which is unrepresentable unless the
schema carries `trigger`.

---

## Resolved decisions

### 1 · Longhand only — expanded by the browser, not by us

`props` contains longhand properties exclusively. Authored shorthand is expanded
at capture time; the original string survives in `origin.shorthand` for
debugging.

The reason this is cheap rather than a project of its own: **do not implement
shorthand expansion.** Hand the shorthand to a detached element and read back
what the browser produces.

```js
function expand(shorthandCss) {
  const el = document.createElement('div');
  el.style.cssText = shorthandCss;          // "padding: 15px 10px"
  const out = {};
  for (const prop of el.style) out[prop] = el.style.getPropertyValue(prop);
  return out;                                // padding-top: 15px, padding-right: 10px, ...
}
```

The engine's own expansion is correct by definition, covers every shorthand
including ones we have not thought about, and stays correct as CSS evolves. It
also handles comma-separated `transition` and `animation` lists, which expand
into matching comma lists per longhand and round-trip cleanly.

Longhand is what makes the rest of the schema work:

- **Merging is key-by-key.** A base layer setting `padding` and a hover layer
  setting `padding-top` cannot be reconciled as shorthand; as longhands it is a
  plain dict override.
- **Diffing is exact.** `transition: transform .3s` versus `transition: bottom .4s`
  tells you nothing as shorthand. As `transition-property` it is one changed key.
- **Lookup matches the registry.** `hover-controls.json` is keyed by longhand
  properties, because that is what Elementor's own selector templates emit.

### 2 · `@keyframes` needs no new layer type

Keyframes are page-global named rules that several nodes may share, so they do
not belong inside a node. And the layer key — `(state, trigger, target, media)` —
has no way to express "at 50%, do this".

They fall out of decision 1 instead. Once everything is longhand, a node's
`animation-name`, `animation-duration`, `animation-timing-function` and the rest
are captured as ordinary props with no special handling. The definitions live in
a top-level registry alongside `assets` and `tokens`:

```json
"animations": {
  "fadeUp": {
    "stops": [
      { "offset": 0,   "props": { "opacity": "0", "transform": "translateY(20px)" } },
      { "offset": 100, "props": { "opacity": "1", "transform": "translateY(0)" } }
    ]
  }
}
```

Collect these by scanning the CSSOM for `CSSKeyframesRule`, keeping only names
actually referenced by a captured node. No change to `Node` or `StyleLayer`.

Out of scope for v1: scroll-triggered libraries (AOS, WOW.js) toggle classes at
runtime rather than animating in pure CSS. Record them as a detection hint on the
node and let the emitter decide; do not try to reconstruct the trigger.

### 3 · Cascade order is recorded, not inferred

The cascade resolves ties by importance, then specificity, then **source order**.
Capture must therefore carry source order, or replay is non-deterministic.

Assign every rule a monotonically increasing `origin.order` during the sheet
walk. `document.styleSheets` is already in document order and `cssRules` is in
source order within a sheet, so a single global counter is sufficient — provided
`@import` recurses in place via `CSSImportRule.styleSheet`, since imported rules
sit at the position of the `@import`.

Merging layers that share a key then sorts by:

```
(important, specificity, order)
```

Two further cases the counter alone does not cover:

- **`!important`** inverts the comparison, so it is tracked per property in the
  layer's `important` array rather than baked into the value string.
- **Inline `style=""`** outranks every selector. Record it as its own layer with
  sentinel specificity `[1,0,0,0]` and an `order` above all stylesheet rules.

Cross-origin stylesheets throw on `cssRules` access. Catch per sheet, and record
the failure in `meta.inaccessible_sheets` — a capture that silently skipped a
stylesheet must not look like a complete one.
