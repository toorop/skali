// Builds raster icons from public/favicon.svg (Skali V5 icon).
// Run from site/: node scripts/favicon.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';

const svg = readFileSync('public/favicon.svg');
const png = (size) => sharp(svg, { density: 300 }).resize(size, size).png().toBuffer();

const images = [await png(16), await png(32), await png(48)];

// ICO container with PNG entries: 6-byte header, 16 bytes per directory entry, then PNG payloads.
const header = Buffer.alloc(6 + 16 * images.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
[16, 32, 48].forEach((size, i) => {
	const e = 6 + 16 * i;
	header.writeUInt8(size, e);
	header.writeUInt8(size, e + 1);
	header.writeUInt16LE(1, e + 4);
	header.writeUInt16LE(32, e + 6);
	header.writeUInt32LE(images[i].length, e + 8);
	header.writeUInt32LE(offset, e + 12);
	offset += images[i].length;
});
writeFileSync('public/favicon.ico', Buffer.concat([header, ...images]));

// Apple touch icon: 180x180 opaque dark cinema square (iOS applies corner rounding itself).
const squareSvg = Buffer.from(
	svg.toString('utf8').replace('rx="112"', 'rx="0"').replace('rx="109"', 'rx="0"'),
);
writeFileSync('public/apple-touch-icon.png', await sharp(squareSvg, { density: 300 }).resize(180, 180).png().toBuffer());
console.log('Generated public/favicon.ico and public/apple-touch-icon.png');
