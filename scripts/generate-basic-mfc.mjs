import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

// A CANedge compressed log (.MFC) of the basic MF4 log: the same MF4 bytes, compressed with heatshrink (window 1024 bytes,
// lookahead 16 bytes, as CANedge writes them) behind the 28-byte "Generic File" header. It opens as the MF4 log does.
const input = path.resolve('sample/basic/sigmixa-basic.mf4');
const output = path.resolve('sample/basic/sigmixa-basic.MFC');
// The encoder the tests use, written in TypeScript: bundled here so this script runs in plain Node.
const bundle = await build({ entryPoints: ['tests/support/heatshrinkEncode.ts'], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
const { encodeHeatshrink, mfcFile } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const source = readFileSync(input);
const file = mfcFile(encodeHeatshrink(source, 10, 4), { window: 1024, lookahead: 4 });
writeFileSync(output, file);
console.log(`Generated ${output}: ${file.length} bytes (${source.length} bytes of MF4, ${(source.length / file.length).toFixed(2)}x)`);
