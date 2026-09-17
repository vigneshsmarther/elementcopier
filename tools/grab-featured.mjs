/**
 * Save the hero image from every case study listed in the CSV.
 *
 * The hero is the banner at the top of the page: an image served from
 * websitecms/BannerUpload/, above everything else. Every other image on these
 * pages is site furniture shared across all of them, so taking "the first big
 * image" alone would collect the same call-to-action photo fifty times.
 */

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'D:/Scarp/rox-hitech.com/Case Study';
const CSV = join( ROOT, 'Rox Hi-Tech Wordpress Migration - Case Study.csv' );
const OUT = join( ROOT, 'Featured Image' );

mkdirSync( OUT, { recursive: true } );

const urls = readFileSync( CSV, 'utf8' )
	.split( /\r?\n/ )
	.map( ( line ) => line.trim() )
	.filter( ( line ) => /^https?:/.test( line ) );

console.log( `${urls.length} case studies` );

/** The name the file already has on the server, kept as it is. */
function sourceName( src ) {
	const last = src.split( '?' )[ 0 ].split( '#' )[ 0 ].split( '/' ).pop();
	return decodeURIComponent( last || '' ).replace( /[\\/:*?"<>|]/g, '' );
}

const browser = await chromium.launch();
const page = await browser.newPage( { viewport: { width: 1280, height: 900 } } );

const report = [];
const already = new Map();

for ( let i = 0; i < urls.length; i++ ) {
	const url = urls[ i ];
	const n = i + 1;

	try {
		await page.goto( url, { waitUntil: 'domcontentloaded', timeout: 90000 } );
		await page.waitForTimeout( 1200 );

		const found = await page.evaluate( () => {
			const shots = [ ...document.querySelectorAll( 'img' ) ].map( ( img ) => {
				const box = img.getBoundingClientRect();
				return {
					src: img.currentSrc || img.src,
					width: box.width,
					top: box.y + window.scrollY,
				};
			} );

			// The banner, by where it is served from.
			const banner = shots.find( ( s ) => /websitecms\/BannerUpload\//i.test( s.src ) );
			if ( banner ) {
				return { src: banner.src, how: 'BannerUpload' };
			}

			// Failing that, the widest image at the top of the page that is not
			// part of the theme's own furniture.
			const candidates = shots
				.filter( ( s ) => s.width > 400 && s.top < 900 && ! /assets\/img\//i.test( s.src ) )
				.sort( ( a, b ) => a.top - b.top );

			return candidates.length ? { src: candidates[ 0 ].src, how: 'topmost' } : null;
		} );

		const title = ( await page.title() ).trim();

		if ( ! found ) {
			report.push( { n, url, title, status: 'no image found' } );
			console.log( `${n}. ${title} — NO IMAGE` );
			continue;
		}

		const src = new URL( found.src, url ).href;

		// Several case studies share a banner. Save it once: a second copy
		// under another name is the same bytes twice over, and the index
		// already records every page that uses it.
		if ( already.has( src ) ) {
			const name = already.get( src );
			report.push( { n, url, title, src, file: name, shared: true, how: found.how } );
			console.log( `${n}. ${title} → ${name} (already saved)` );
			continue;
		}

		let name = sourceName( src ) || `case-study-${n}.jpg`;

		// A different image that happens to share a file name still needs one
		// of its own.
		if ( existsSync( join( OUT, name ) ) ) {
			const dot = name.lastIndexOf( '.' );
			const stem = dot > 0 ? name.slice( 0, dot ) : name;
			const ext = dot > 0 ? name.slice( dot ) : '';
			let attempt = 2;
			while ( existsSync( join( OUT, `${stem}-${attempt}${ext}` ) ) ) {
				attempt++;
			}
			name = `${stem}-${attempt}${ext}`;
		}

		const response = await page.request.get( src );
		if ( ! response.ok() ) {
			report.push( { n, url, title, src, status: `HTTP ${response.status()}` } );
			console.log( `${n}. ${title} — HTTP ${response.status()}` );
			continue;
		}

		const body = await response.body();
		writeFileSync( join( OUT, name ), body );
		already.set( src, name );

		report.push( { n, url, title, src, file: name, bytes: body.length, how: found.how } );
		console.log( `${n}. ${title} → ${name} (${Math.round( body.length / 1024 )}KB, ${found.how})` );
	} catch ( error ) {
		report.push( { n, url, status: error.message.slice( 0, 120 ) } );
		console.log( `${n}. FAILED — ${error.message.slice( 0, 100 )}` );
	}
}

await browser.close();

writeFileSync(
	join( OUT, '_index.csv' ),
	'No,Title,File,Shared,Source Image,Page URL,Status\n' +
		report
			.map( ( r ) =>
				[ r.n, r.title || '', r.file || '', r.shared ? 'shared' : '', r.src || '', r.url, r.status || 'ok' ]
					.map( ( v ) => `"${String( v ).replace( /"/g, '""' )}"` )
					.join( ',' )
			)
			.join( '\n' )
);

const files = report.filter( ( r ) => r.file && ! r.shared ).length;
const matched = report.filter( ( r ) => r.file ).length;
console.log( `\n${matched} of ${urls.length} pages matched an image; ${files} distinct files saved.` );
console.log( 'Index written to Featured Image/_index.csv' );
