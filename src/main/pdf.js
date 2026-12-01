// Carry a machine-readable submission inside the PDF a student uploads to Canvas.
//
// The record is appended as a PDF *incremental update*: one extra stream object
// plus a new cross-reference section that points back at the original one.
// That is how PDF itself appends changes, so every viewer (including Canvas
// SpeedGrader) shows the document exactly as before, while the instructor's app
// can pull the answers back out without OCR or retyping.

const MARKER = '/Type /TangentSubmission';

/**
 * @param {Buffer} pdf     a PDF with a classic cross-reference table (what Chromium writes)
 * @param {object} record  JSON-serialisable data to embed
 * @returns {Buffer}
 */
export function embedRecord(pdf, record) {
  const tailStart = Math.max(0, pdf.length - 4096);
  const tail = pdf.subarray(tailStart).toString('latin1');

  const startxref = tail.lastIndexOf('startxref');
  const trailer = tail.lastIndexOf('trailer', startxref);
  if (startxref < 0 || trailer < 0) throw new Error('This PDF has no classic trailer to extend.');

  const previous = Number(/startxref\s+(\d+)/.exec(tail.slice(startxref))?.[1]);
  const dict = tail.slice(trailer, startxref);
  const size = Number(/\/Size\s+(\d+)/.exec(dict)?.[1]);
  const root = /\/Root\s+(\d+\s+\d+\s+R)/.exec(dict)?.[1];
  const info = /\/Info\s+(\d+\s+\d+\s+R)/.exec(dict)?.[1];
  const id = /\/ID\s*(\[[^\]]*\])/.exec(dict)?.[1];
  if (!Number.isInteger(previous) || !Number.isInteger(size) || !root) {
    throw new Error('Could not read this PDF’s trailer.');
  }

  // Base64 keeps the stream free of bytes that could be mistaken for PDF syntax.
  const data = Buffer.from(JSON.stringify(record), 'utf8').toString('base64');
  const lead = pdf[pdf.length - 1] === 0x0a ? '' : '\n';
  const objectOffset = pdf.length + lead.length;
  const object = `${size} 0 obj\n<< ${MARKER} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
  const xrefOffset = objectOffset + object.length;
  const xref =
    `xref\n${size} 1\n${String(objectOffset).padStart(10, '0')} 00000 n \n` +
    `trailer\n<< /Size ${size + 1} /Root ${root}${info ? ` /Info ${info}` : ''}${id ? ` /ID ${id}` : ''} /Prev ${previous} >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.concat([pdf, Buffer.from(lead + object + xref, 'latin1')]);
}

/**
 * @param {Buffer} pdf
 * @returns {object|null} the embedded record, or null if there is none
 */
export function extractRecord(pdf) {
  const at = pdf.lastIndexOf(MARKER, undefined, 'latin1');
  if (at < 0) return null;
  const head = pdf.subarray(at, Math.min(pdf.length, at + 200)).toString('latin1');
  const m = /\/Length\s+(\d+)\s*>>\s*stream\r?\n/.exec(head);
  if (!m) return null;
  const start = at + m.index + m[0].length;
  const length = Number(m[1]);
  if (start + length > pdf.length) return null;
  try {
    const base64 = pdf.subarray(start, start + length).toString('latin1');
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}
