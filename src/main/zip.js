// Read a .zip without unpacking it to disk.
//
// Every LMS hands an instructor a class's submissions as one zip. Reading it
// directly means the file can go from the browser's download bar straight into
// the gradebook. Only what is needed is supported: stored and deflated entries
// (what every zip tool writes), no encryption, no zip64.

import zlib from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;

/**
 * @param {Buffer} buffer
 * @param {{filter?: (name: string) => boolean, maxEntryBytes?: number}} [options]
 * @returns {{name: string, data?: Buffer, error?: string}[]}
 */
export function readZip(buffer, { filter = () => true, maxEntryBytes = 64 * 1024 * 1024 } = {}) {
  // The directory is located from a record at the very end of the file.
  let end = buffer.length - 22;
  const floor = Math.max(0, buffer.length - 22 - 0xffff);
  while (end >= floor && buffer.readUInt32LE(end) !== END_OF_DIRECTORY) end--;
  if (end < floor) throw new Error('This isn’t a zip file.');

  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    throw new Error('This zip is too large to read directly. Unzip it and add the PDFs instead.');
  }

  const entries = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error('This zip file is damaged.');
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;

    // Folders end in a slash. (Windows' built-in zipping writes backslashes.)
    if (/[\\/]$/.test(name) || !filter(name)) continue;
    if (flags & 1) { entries.push({ name, error: 'Password-protected.' }); continue; }
    if (size > maxEntryBytes) { entries.push({ name, error: 'Too large.' }); continue; }
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL_HEADER) { entries.push({ name, error: 'Damaged.' }); continue; }

    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + packed);
    try {
      if (method === 0) entries.push({ name, data: raw });
      else if (method === 8) entries.push({ name, data: zlib.inflateRawSync(raw, { maxOutputLength: maxEntryBytes }) });
      else entries.push({ name, error: 'Compressed in a way this app can’t read.' });
    } catch {
      entries.push({ name, error: 'Damaged.' });
    }
  }
  return entries;
}
