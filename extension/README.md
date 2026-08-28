# ElementCopier

Pick a section on any page and convert it to Elementor, with its hover states
and effects intact.

## Install

```sh
npm run build:extension
```

That copies the capture and emit modules into `extension/lib/`. They are copied
rather than referenced because an extension can only load files from its own
directory; `extension/lib/` is generated and is not in the repository, so the
build has to run once before the extension will load.

Then in Chrome: **Extensions → Developer mode → Load unpacked → `extension/`**.

## Use

1. Open the page you want to take a section from.
2. Click the extension, then **Pick an element**.
3. Point at the section. `↑` widens the selection, `↓` narrows it, `Enter` or a
   click takes it, `Escape` stops. The element under the pointer is rarely the
   one worth taking — a card is usually two or three levels up.
4. Then either:
   - **Copy for Elementor** and paste into a container, or
   - **Push to page**, which needs the settings below.

## Copy or push

A conversion has two halves: the Elementor tree, and a stylesheet for
everything Elementor has no control for. The clipboard carries the tree only,
because that is all Elementor's paste format holds — an absolutely positioned
overlay flows back into the document while the JSON itself looks correct.

Push carries both, and pulls the images into the media library on the way. It
needs the **Design Bridge** plugin active on the target site, and a site URL,
username and WordPress application password in the extension's settings.

An image the site cannot fetch does not stop a push. That element keeps the
remote URL and still renders, and the push reports which images stayed remote —
the page then depends on the source site staying up.

## Test

```sh
npm run test:extension
```

Loads the extension in a real browser and converts a real page with it. Add
`WP_SITE`, `WP_USER`, `WP_PASS` and `WP_PAGE` to test the push as well; that
replaces the content of the page you name.
