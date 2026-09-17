/**
 * Fill the case study export CSV from the live pages.
 *
 * Each page names its own sections: an H1 for the title, then headings reading
 * "Business Challenge", "Transformation", "The Results" and "Technology
 * Utilized", each followed by the paragraphs or list that belong to it. So the
 * split is read from the page rather than guessed from position — the sections
 * are not always at the same depth, and Technology Utilized sits inside the
 * Business Challenge block on some pages.
 *
 * The four content fields go into ACF WYSIWYG editors, so they are kept as
 * HTML: paragraphs stay paragraphs and lists stay lists. Everything else is
 * stripped — classes, inline styles, and links, which were asked for
 * explicitly.
 *
 * Usage: node tools/grab-case-content.mjs [--one]
 */

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';

const CSV = 'D:/Scarp/rox-hitech.com/Case Study/Rox Hi-Tech Wordpress Migration - Case Study Export.csv';

const FIELDS = {
	'business challenge': 'Business Challenge',
	'transformation': 'Transformation',
	'the results': 'The Results',
	'results': 'The Results',
	'technology utilized': 'Technology Utilized',
	'technology utilised': 'Technology Utilized',
};

/* ---- CSV -------------------------------------------------------------- */

function parseCsv( text ) {
	const rows = [];
	let row = [];
	let cell = '';
	let quoted = false;

	for ( let i = 0; i < text.length; i++ ) {
		const ch = text[ i ];

		if ( quoted ) {
			if ( ch === '"' ) {
				if ( text[ i + 1 ] === '"' ) {
					cell += '"';
					i++;
				} else {
					quoted = false;
				}
			} else {
				cell += ch;
			}
			continue;
		}

		if ( ch === '"' ) {
			quoted = true;
		} else if ( ch === ',' ) {
			row.push( cell );
			cell = '';
		} else if ( ch === '\n' ) {
			row.push( cell );
			rows.push( row );
			row = [];
			cell = '';
		} else if ( ch !== '\r' ) {
			cell += ch;
		}
	}

	if ( cell !== '' || row.length ) {
		row.push( cell );
		rows.push( row );
	}

	return rows;
}

const quote = ( value ) => `"${String( value ?? '' ).replace( /"/g, '""' )}"`;

/* ---- run -------------------------------------------------------------- */

const rows = parseCsv( readFileSync( CSV, 'utf8' ) ).filter( ( r ) => r.some( ( c ) => c.trim() ) );
const header = rows[ 0 ];
const body = rows.slice( 1 );
const col = ( name ) => header.findIndex( ( h ) => h.trim().toLowerCase() === name.toLowerCase() );

const urlAt = col( 'Original URL' );
const only = process.argv.includes( '--one' );
const work = only ? body.slice( 0, 1 ) : body;

console.log( `${work.length} case ${work.length === 1 ? 'study' : 'studies'}` );

const browser = await chromium.launch();
const page = await browser.newPage( { viewport: { width: 1280, height: 900 } } );

for ( let i = 0; i < work.length; i++ ) {
	const row = work[ i ];
	const url = row[ urlAt ];
	const n = i + 1;

	try {
		await page.goto( url, { waitUntil: 'domcontentloaded', timeout: 90000 } );
		await page.waitForTimeout( 1000 );

		const found = await page.evaluate( ( labels ) => {
			/**
			 * Markup an editor can hold.
			 *
			 * This content was pasted out of Word, so it arrives wrapped in
			 * `<font>`, bare `<span>` and `<o:p>` — and its lists are `<div>`s
			 * inside a `<ul>`, which is a list to look at and not one to a
			 * screen reader or an importer. Only the tags that carry meaning
			 * survive; everything else is unwrapped, and a list's children are
			 * made into real `<li>`s.
			 */
			const KEEP = new Set( [ 'P', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'BR', 'H4', 'H5', 'H6' ] );
			const AS = { B: 'STRONG', I: 'EM' };

			const clean = ( node ) => {
				let copy = node.cloneNode( true );

				// A paragraph written as a `<div>` is still a paragraph, and an
				// editor should be given it as one.
				if ( copy.tagName === 'DIV' ) {
					const para = document.createElement( 'p' );
					para.append( ...copy.childNodes );
					copy = para;
				}

				for ( const link of [ ...copy.querySelectorAll( 'a' ) ] ) {
					link.replaceWith( ...link.childNodes );
				}
				for ( const junk of [ ...copy.querySelectorAll( 'script, style, img, svg, button, input' ) ] ) {
					junk.remove();
				}

				// A list's children are its items, whatever the source wrote.
				for ( const list of [ copy, ...copy.querySelectorAll( 'ul, ol' ) ] ) {
					if ( ! /^(UL|OL)$/.test( list.tagName ) ) {
						continue;
					}
					for ( const child of [ ...list.children ] ) {
						if ( child.tagName === 'LI' ) {
							continue;
						}
						const item = document.createElement( 'li' );
						item.append( ...child.childNodes );
						child.replaceWith( item );
					}
				}

				// Bottom up, so unwrapping a parent cannot orphan a child.
				for ( const el of [ ...copy.querySelectorAll( '*' ) ].reverse() ) {
					const as = AS[ el.tagName ];
					if ( as ) {
						const swap = document.createElement( as );
						swap.append( ...el.childNodes );
						el.replaceWith( swap );
						continue;
					}
					if ( ! KEEP.has( el.tagName ) ) {
						el.replaceWith( ...el.childNodes );
						continue;
					}
					for ( const attr of [ ...el.attributes ] ) {
						el.removeAttribute( attr.name );
					}
				}

				for ( const attr of [ ...copy.attributes ] ) {
					copy.removeAttribute( attr.name );
				}

				// A tag holding nothing is noise in an editor.
				for ( const el of [ ...copy.querySelectorAll( 'p, li, strong, em' ) ] ) {
					if ( ! el.textContent.trim() && ! el.querySelector( 'br' ) ) {
						el.remove();
					}
				}

				copy.innerHTML = copy.innerHTML
					.replace( / /g, ' ' )
					.replace( /\s+/g, ' ' )
					.replace( />\s+</g, '><' )
					.trim();

				return copy.textContent.trim() ? copy.outerHTML : '';
			};

			// Some of these pages write their prose in a bare `<div>` rather
			// than a `<p>`, so a div counts as a block — but only one that
			// holds text and no blocks of its own, or every wrapper on the way
			// down would be collected with it.
			const isLeafDiv = ( el ) =>
				el.tagName === 'DIV' &&
				! el.querySelector( 'div, p, ul, ol, h1, h2, h3, h4, h5, h6' ) &&
				el.textContent.trim().length > 0;

			const blocks = [ ...document.querySelectorAll( 'h1, h2, h3, h4, h5, h6, p, ul, ol, div' ) ]
				.filter( ( el ) => el.tagName !== 'DIV' || isLeafDiv( el ) )
				// A list's own items also match, and a heading inside a list
				// would be counted twice. Only the outermost block counts.
				.filter( ( el ) => ! el.closest( 'ul, ol' ) || /^(ul|ol)$/i.test( el.tagName ) )
				.filter( ( el ) => ! el.parentElement.closest( 'ul, ol' ) );

			const out = { title: '', sections: {} };
			let current = null;

			for ( const el of blocks ) {
				const tag = el.tagName.toLowerCase();
				const text = el.textContent.replace( /\s+/g, ' ' ).trim();

				if ( tag === 'h1' && ! out.title ) {
					out.title = text;
					continue;
				}

				const label = labels[ text.toLowerCase().replace( /[:\s]+$/, '' ) ];
				if ( label ) {
					current = label;
					out.sections[ current ] = out.sections[ current ] || '';
					continue;
				}

				// A heading that names nothing we want ends the section rather
				// than joining it.
				if ( /^h[1-6]$/.test( tag ) ) {
					current = null;
					continue;
				}

				if ( ! current ) {
					continue;
				}

				const html = clean( el );
				if ( html ) {
					out.sections[ current ] += html;
				}
			}

			return out;
		}, FIELDS );

		if ( found.title ) {
			row[ col( 'Title' ) ] = found.title;
		}
		for ( const [ label, html ] of Object.entries( found.sections ) ) {
			const at = col( label );
			if ( at >= 0 && html ) {
				row[ at ] = html;
			}
		}

		const filled = Object.values( found.sections ).filter( Boolean ).length;
		console.log( `${n}. ${found.title || '(no title)'} — ${filled}/4 sections` );

		if ( only ) {
			console.log( JSON.stringify( found, null, 1 ).slice( 0, 2400 ) );
		}
	} catch ( error ) {
		console.log( `${n}. FAILED — ${error.message.slice( 0, 100 )}` );
	}
}

await browser.close();

if ( ! only ) {
	const backup = CSV.replace( '.csv', ' (before content).csv' );
	if ( ! existsSync( backup ) ) {
		copyFileSync( CSV, backup );
	}

	writeFileSync(
		CSV,
		[ header, ...body ].map( ( r ) => header.map( ( _, c ) => quote( r[ c ] ) ).join( ',' ) ).join( '\r\n' ) + '\r\n'
	);
	console.log( `\nWritten. Original kept as "${backup.split( '/' ).pop()}"` );
}
