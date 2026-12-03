'use strict';

// Packs PNG files into one Windows .ico. Windows Vista and later read PNG entries directly,
// so no pixel conversion is needed. Usage: node scripts/make-ico.cjs out.ico a.png b.png ...
const fs = require('node:fs');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEADER_BYTES = 6;
const ENTRY_BYTES = 16;
const MAX_SIZE = 256;

function pngSize(buffer, file) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error(`${file} is not a PNG.`);
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width !== height || width < 1 || width > MAX_SIZE) throw new Error(`${file} must be square and at most ${MAX_SIZE}px.`);
  return width;
}

function buildIco(images) {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = HEADER_BYTES + ENTRY_BYTES * images.length;
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(ENTRY_BYTES);
    // A size of 256 is written as 0 in the one-byte width and height fields.
    entry.writeUInt8(size % MAX_SIZE, 0);
    entry.writeUInt8(size % MAX_SIZE, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map(({ data }) => data)]);
}

if (require.main === module) {
  const [out, ...files] = process.argv.slice(2);
  if (!out || files.length === 0) { process.stderr.write('usage: node scripts/make-ico.cjs out.ico a.png ...\n'); process.exit(2); }
  const images = files.map((file) => { const data = fs.readFileSync(file); return { size: pngSize(data, file), data }; });
  fs.writeFileSync(out, buildIco(images));
}

module.exports = { buildIco, pngSize };
