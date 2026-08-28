/**
 * Assemble the browser extension from the engine's own source.
 *
 * The extension has to load capture and emit from its own directory, so the
 * modules are copied rather than referenced. Copying beats duplicating: there
 * is still one source of truth, and a stale copy is a build away from being
 * correct instead of a silent divergence nobody notices.
 *
 * Usage: node tools/build-extension.mjs
 */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\//, '');
const lib = join(root, 'extension', 'lib');
mkdirSync(lib, { recursive: true });

const modules = [
	['capture/capture.js', 'capture.js'],
	['emit/emitter.mjs', 'emitter.mjs'],
	['emit/collapse.mjs', 'collapse.mjs'],
	['capture/breakpoints.mjs', 'breakpoints.mjs'],
];

const banner = '/* Copied by tools/build-extension.mjs. Edit the source, not this file. */\n';

for (const [from, to] of modules) {
	const text = readFileSync(join(root, from), 'utf8');
	writeFileSync(join(lib, to), banner + text);
	console.log(`lib/${to}  ${text.length} bytes`);
}

// The emitter imports './collapse.mjs', which resolves inside lib/ unchanged.
console.log('\nLoad extension/ as an unpacked extension in the browser.');
