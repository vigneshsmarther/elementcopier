/**
 * Download every PDF the investor pages link to that is not already saved.
 *
 * The audit found the site links 100 files where the sheet lists 52. These go
 * into a folder of their own so the earlier batch — already uploaded — stays
 * as it is, and only the difference needs uploading.
 */

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'D:/Scarp/rox-hitech.com/PDF';
const AUDIT = join( ROOT, 'pdf-audit.txt' );
const HAVE = join( ROOT, 'Imported PDF' );
const OUT = join( ROOT, 'New PDF' );

mkdirSync( OUT, { recursive: true } );

// Every URL the audit recorded as linked today.
const live = [ ...new Set(
	readFileSync( AUDIT, 'utf8' )
		.split( /\r?\n/ )
		.map( ( l ) => l.trim() )
		.filter( ( l ) => /^https?:\/\/.*\.pdf$/i.test( l ) )
) ];

const already = new Set( readdirSync( HAVE ).map( ( f ) => f.toLowerCase() ) );
const wanted = live.filter( ( url ) => ! already.has( decodeURIComponent( url.split( '/' ).pop() ).toLowerCase() ) );

console.log( `${live.length} linked today, ${already.size} already saved, ${wanted.length} to fetch\n` );

const browser = await chromium.launch();
const page = await browser.newPage();

const done = [];
const failed = [];

for ( let i = 0; i < wanted.length; i++ ) {
	const url = wanted[ i ];
	const name = decodeURIComponent( url.split( '/' ).pop() );

	try {
		const response = await page.request.get( url, { timeout: 120000 } );
		const body = await response.body();

		// A server that answers 200 with an error page would otherwise be saved
		// as a PDF that opens as nothing.
		if ( ! response.ok() || body.subarray( 0, 4 ).toString() !== '%PDF' ) {
			failed.push( `${name} — HTTP ${response.status()}, not a PDF` );
			console.log( `${i + 1}. ${name} — FAILED` );
			continue;
		}

		writeFileSync( join( OUT, name ), body );
		done.push( name );
		console.log( `${i + 1}. ${name} (${Math.round( body.length / 1024 )}KB)` );
	} catch ( error ) {
		failed.push( `${name} — ${error.message.slice( 0, 80 )}` );
		console.log( `${i + 1}. ${name} — ${error.message.slice( 0, 60 )}` );
	}
}

await browser.close();

// The sheet, rewritten to what the site links today.
writeFileSync( join( ROOT, 'Rox Hi-Tech Wordpress Migration - Sheet5 (all live).csv' ), 'PDF URL\r\n' + live.join( '\r\n' ) + '\r\n' );

console.log( `\n${done.length} saved to New PDF, ${failed.length} failed.` );
failed.forEach( ( f ) => console.log( `  ${f}` ) );
