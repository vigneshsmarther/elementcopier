/**
 * Draw the extension's icons.
 *
 * Chrome wants raster icons at three sizes. Generating them keeps the mark in
 * the repository as code rather than as three binaries nobody can edit.
 *
 * The mark: a bracket around a filled block — a section being taken from a
 * page. Usage: node tools/make-icons.mjs
 */

import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const DIR = new URL('../extension/icons/', import.meta.url).pathname.replace(/^\//, '');
mkdirSync(DIR, { recursive: true });

const INK = [37, 99, 235];      // the picker's highlight blue
const PAPER = [255, 255, 255];

for (const size of [16, 48, 128]) {
	const png = new PNG({ width: size, height: size });
	const u = size / 16;                     // one unit of the 16-grid
	const round = Math.max(1, Math.round(u * 1.5));

	const put = (x, y, [r, g, b], a = 255) => {
		const i = (size * y + x) << 2;
		png.data[i] = r;
		png.data[i + 1] = g;
		png.data[i + 2] = b;
		png.data[i + 3] = a;
	};

	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			// Rounded square field.
			const inset = u * 0.5;
			const nearCorner =
				(x < inset + round && y < inset + round && (x - inset - round) ** 2 + (y - inset - round) ** 2 > round ** 2) ||
				(x > size - inset - round && y < inset + round && (x - (size - inset - round)) ** 2 + (y - inset - round) ** 2 > round ** 2) ||
				(x < inset + round && y > size - inset - round && (x - inset - round) ** 2 + (y - (size - inset - round)) ** 2 > round ** 2) ||
				(x > size - inset - round && y > size - inset - round && (x - (size - inset - round)) ** 2 + (y - (size - inset - round)) ** 2 > round ** 2);

			if (x < inset || y < inset || x >= size - inset || y >= size - inset || nearCorner) {
				put(x, y, PAPER, 0);
				continue;
			}
			put(x, y, INK);
		}
	}

	// The block being lifted out: a paper rectangle, open on the right, so the
	// mark reads as a section taken from a page rather than a plain square.
	const bx = Math.round(u * 3.5);
	const by = Math.round(u * 4);
	const bw = Math.round(u * 9);
	const bh = Math.round(u * 8);
	const bar = Math.max(1, Math.round(u * 1.5));

	for (let y = by; y < by + bh; y++) {
		for (let x = bx; x < bx + bw; x++) {
			const onLeft = x < bx + bar;
			const onTop = y < by + bar;
			const onBottom = y >= by + bh - bar;
			if (onLeft || onTop || onBottom) put(x, y, PAPER);
		}
	}

	writeFileSync(`${DIR}icon${size}.png`, PNG.sync.write(png));
	console.log(`icons/icon${size}.png`);
}
