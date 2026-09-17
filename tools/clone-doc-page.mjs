/**
 * Clone a published Elementor page, swap its title and PDF list, publish it.
 *
 * The pattern these pages share is a heading followed by one numbered row per
 * document, so a new page is the same tree with the rows replaced. Cloning the
 * live page rather than a saved export means it carries whatever has been
 * adjusted in the editor since.
 *
 * Usage: node tools/clone-doc-page.mjs <spec.json>
 *
 *   {
 *     "from": 1873,
 *     "title": "Statement of investor compliant",
 *     "slug": "statement-of-investor-compliant",
 *     "parent": 701,
 *     "rows": [ [ "label", "uploaded-file.pdf" ], ... ]
 *   }
 */

import { readFileSync } from 'node:fs';

const SITE = 'https://www.smartappcoder.com/roxhitech';
const AUTH = 'Basic ' + Buffer.from( 'admin:zwty mZTC G3lB mKe3 jCqn 1qCH' ).toString( 'base64' );
const UPLOADS = `${SITE}/wp-content/uploads/2026/09/`;

const spec = JSON.parse( readFileSync( process.argv[ 2 ], 'utf8' ) );

async function call( path, init = {} ) {
	const response = await fetch( `${SITE}/wp-json${path}`, {
		...init,
		headers: { Authorization: AUTH, 'Content-Type': 'application/json', ...( init.headers || {} ) },
	} );
	const text = await response.text();
	let body;
	try {
		body = JSON.parse( text );
	} catch {
		throw new Error( `${path}: ${response.status} ${text.slice( 0, 200 )}` );
	}
	if ( ! response.ok ) {
		throw new Error( `${path}: ${response.status} ${body.message || text.slice( 0, 200 )}` );
	}
	return body;
}

const clone = ( o ) => JSON.parse( JSON.stringify( o ) );
const id = () => Math.random().toString( 16 ).slice( 2, 10 );

/* ---- read the page being copied --------------------------------------- */

const source = await call( `/design-bridge/v1/doc/${spec.from}` );

// These pages open with a hero image in a container of its own, so the list is
// not always the first thing on the page. The one to rebuild is the container
// holding rows — a nested container whose own children carry a link.
const isRow = ( el ) =>
	el.elType === 'container' &&
	( el.elements || [] ).some( ( kid ) => kid.settings?.link?.url && kid.settings.link.url !== '#' );

const listAt = source.data.findIndex( ( el ) => ( el.elements || [] ).some( isRow ) );
if ( listAt < 0 ) {
	throw new Error( 'no document list found on the page being cloned' );
}

const container = source.data[ listAt ];
const heading = container.elements.find( ( el ) => el.widgetType === 'heading' );
const template = container.elements.find( isRow );
const tail = container.elements[ container.elements.length - 1 ];

console.log( `cloning #${spec.from} "${source.title}" — list is container ${listAt + 1} of ${source.data.length}` );

/* ---- rebuild ----------------------------------------------------------- */

const head = clone( heading );
head.id = id();
head.settings.title = spec.title + '\n';

const rows = spec.rows.map( ( [ label, file ], i ) => {
	const row = clone( template );
	row.id = id();
	row.elements[ 0 ] = clone( template.elements[ 0 ] );
	row.elements[ 0 ].id = id();
	row.elements[ 0 ].settings.title = `${i + 1}.`;
	row.elements[ 1 ] = clone( template.elements[ 1 ] );
	row.elements[ 1 ].id = id();
	row.elements[ 1 ].settings.title = label;
	row.elements[ 1 ].settings.link.url = UPLOADS + file;
	return row;
} );

const built = clone( container );
built.id = id();
built.elements = [ head, ...rows ];

// The source page ends with an empty container; keep it if it is there.
if ( tail && ! tail.elements?.length && tail.elType === 'container' && tail !== template ) {
	built.elements.push( Object.assign( clone( tail ), { id: id() } ) );
}

/* ---- create and fill --------------------------------------------------- */

const existing = await call( `/wp/v2/pages?slug=${encodeURIComponent( spec.slug )}&status=any&_fields=id` );

let pageId;
if ( existing.length ) {
	pageId = existing[ 0 ].id;
	console.log( `page "${spec.slug}" already exists as #${pageId}; updating it` );
} else {
	const created = await call( '/wp/v2/pages', {
		method: 'POST',
		body: JSON.stringify( {
			title: spec.title,
			slug: spec.slug,
			parent: spec.parent ?? 0,
			status: 'publish',
		} ),
	} );
	pageId = created.id;
	console.log( `created #${pageId}` );
}

// Everything else on the page — the hero above it — travels unchanged.
const tree = source.data.map( ( el, i ) => ( i === listAt ? built : Object.assign( clone( el ), { id: id() } ) ) );

const saved = await call( `/design-bridge/v1/doc/${pageId}/save`, {
	method: 'POST',
	// Elementor prints a page's title above the design unless told not to, and
	// these pages open with a hero image.
	body: JSON.stringify( { data: tree, page_settings: { hide_title: 'yes' } } ),
} );

console.log( JSON.stringify( saved ).slice( 0, 300 ) );

const page = await call( `/wp/v2/pages/${pageId}?_fields=id,link,status,title` );
console.log( `\n${page.status}: ${page.link}` );
