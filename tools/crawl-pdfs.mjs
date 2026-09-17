/**
 * Collect every PDF the investor pages link to today.
 *
 * The saved list was made at one moment; the source site has been edited
 * since. Its file names carry a timestamp, so the same document reappears
 * under a new name and the old one keeps working — which is how an
 * out-of-date file survives a migration unnoticed.
 *
 * Walks the seven investor sections, then every document page under them,
 * and reports what has changed against the saved list.
 */

import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';

const SECTIONS = [
	'https://rox-hitech.com/InvestorSub.aspx?Id=aaAp7sYjjVOtB%2bxDluqKgE1vkYgm4xCZyQUEw4G6XqM%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=8MC4qYpwtan9%2fccV9HVA8rUFGYGK2Y8onp4f1vhwWIc%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=O%2f8saiGS%2fVb2PlXOiyZmuR%2bp%2fOvup8sbvtm9hT8b0ds%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=kY9SBu4PP5Fz5Byhv5eytX%2fRVCLTdNMNEMLMWFY2nDk%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=skEGi0VrMyVfoQtppnuUGUxelJfTQT4QA0ivzrbzuBs%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=OC34HF9GVYE0qxUiHG1NVr%2bc9xdqWFbj2NiPrkf%2f94o%3d',
	'https://rox-hitech.com/InvestorSub.aspx?Id=b%2b1Myy%2bEjER3PMqQ8fEqd%2bZ7JAQDFGqvd%2feUAub%2bFyo%3d',
];

const SHEET = 'D:/Scarp/rox-hitech.com/PDF/Rox Hi-Tech Wordpress Migration - Sheet5.csv';
const OUT = 'D:/Scarp/rox-hitech.com/PDF/pdf-audit.txt';

/** The document behind a timestamped file name. */
function documentOf( file ) {
	return file.replace( /^\d{8}-[\d-]+_/, '' ).toLowerCase();
}

const browser = await chromium.launch();
const page = await browser.newPage( { viewport: { width: 1280, height: 900 } } );

const read = async ( url, pick ) => {
	await page.goto( url, { waitUntil: 'domcontentloaded', timeout: 90000 } );
	await page.waitForTimeout( 900 );
	return page.evaluate( pick );
};

/* ---- walk ------------------------------------------------------------- */

const docPages = new Map();

for ( const section of SECTIONS ) {
	const found = await read( section, () => {
		const title = document.querySelector( 'h2' )?.textContent.replace( /\s+/g, ' ' ).trim() || '';
		const links = [ ...document.querySelectorAll( 'a' ) ]
			.filter( ( a ) => /InvestorSubDocs\.aspx/i.test( a.getAttribute( 'href' ) || '' ) )
			.map( ( a ) => ( {
				text: a.textContent.replace( /\s+/g, ' ' ).trim(),
				href: new URL( a.getAttribute( 'href' ), location.href ).href,
			} ) );
		return { title, links };
	} );

	for ( const link of found.links ) {
		docPages.set( link.href, `${found.title} › ${link.text}` );
	}
	console.log( `${found.title}: ${found.links.length} document pages` );
}

console.log( `\n${docPages.size} document pages to read\n` );

const live = new Map();

for ( const [ url, where ] of docPages ) {
	try {
		const pdfs = await read( url, () =>
			[ ...document.querySelectorAll( 'a' ) ]
				.filter( ( a ) => /\.pdf(\?|$)/i.test( a.getAttribute( 'href' ) || '' ) )
				.map( ( a ) => new URL( a.getAttribute( 'href' ), location.href ).href )
		);

		for ( const pdf of pdfs ) {
			live.set( pdf, where );
		}
		console.log( `${where}: ${pdfs.length}` );
	} catch ( error ) {
		console.log( `${where}: FAILED ${error.message.slice( 0, 60 )}` );
	}
}

await browser.close();

/* ---- compare ---------------------------------------------------------- */

const saved = readFileSync( SHEET, 'utf8' )
	.split( /\r?\n/ )
	.map( ( l ) => l.trim() )
	.filter( ( l ) => /^https?:/.test( l ) );

const savedFiles = saved.map( ( u ) => decodeURIComponent( u.split( '/' ).pop() ) );
const liveFiles = [ ...live.keys() ].map( ( u ) => decodeURIComponent( u.split( '/' ).pop() ) );

const savedByDoc = new Map();
for ( const f of savedFiles ) {
	savedByDoc.set( documentOf( f ), f );
}

const newer = [];
const added = [];

for ( const f of liveFiles ) {
	if ( savedFiles.includes( f ) ) {
		continue;
	}
	const doc = documentOf( f );
	if ( savedByDoc.has( doc ) ) {
		newer.push( { was: savedByDoc.get( doc ), now: f } );
	} else {
		added.push( f );
	}
}

const gone = savedFiles.filter( ( f ) => ! liveFiles.includes( f ) && ! newer.some( ( n ) => n.was === f ) );

const lines = [
	`Saved list: ${savedFiles.length} PDFs`,
	`Live now:   ${liveFiles.length} PDFs`,
	'',
	`REPLACED BY A NEWER FILE (${newer.length})`,
	...newer.flatMap( ( n ) => [ `  was: ${n.was}`, `  now: ${n.now}`, '' ] ),
	`NEW, NOT IN THE SAVED LIST (${added.length})`,
	...added.map( ( f ) => `  ${f}` ),
	'',
	`IN THE SAVED LIST BUT NOT LINKED ANYWHERE NOW (${gone.length})`,
	...gone.map( ( f ) => `  ${f}` ),
	'',
	'EVERY PDF LINKED TODAY',
	...[ ...live.entries() ].map( ( [ url, where ] ) => `  ${where}\n    ${url}` ),
];

writeFileSync( OUT, lines.join( '\r\n' ) + '\r\n' );

console.log( `\n${newer.length} replaced by a newer file, ${added.length} new, ${gone.length} no longer linked.` );
console.log( `Written to ${OUT}` );
