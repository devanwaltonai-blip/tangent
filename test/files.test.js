import { test } from 'node:test';
import assert from 'node:assert/strict';

import { embedRecord, extractRecord } from '../src/main/pdf.js';
import { seal, unseal, sign, verify, shortCode } from '../src/main/seal.js';

/** A tiny but structurally valid one-page PDF with a classic xref table. */
function minimalPdf() {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o) => { const at = body.length; body += o; return at; });
  const xref = body.length;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size 4 /Root 1 0 R /ID [<0a0b> <0c0d>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

test('a record survives the round trip through a PDF', () => {
  const pdf = minimalPdf();
  const record = { submission: { student: { name: 'Zoë Ångström', id: 'z@example.edu' }, answers: { p1a: { a: 'x^2 ≤ ∞ endstream', n: 1 } } }, signature: 'abc' };
  const out = embedRecord(pdf, record);

  assert.deepEqual(extractRecord(out), record, 'unicode and PDF keywords inside answers are safe');
  assert.ok(out.subarray(0, pdf.length).equals(pdf), 'the original bytes are untouched (incremental update)');
  assert.equal(extractRecord(pdf), null);
});

test('the appended section is a valid incremental update', () => {
  const pdf = minimalPdf();
  const out = embedRecord(pdf, { hello: 'world' });
  const text = out.toString('latin1');

  const startxref = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref', 'startxref points at the new xref table');

  const section = text.slice(startxref);
  const [, objectNumber, objectOffset] = /xref\n(\d+) 1\n(\d{10}) 00000 n \n/.exec(section);
  assert.equal(objectNumber, '4', 'new object takes the next free number');
  assert.ok(text.slice(Number(objectOffset)).startsWith('4 0 obj'), 'xref entry points at the new object');

  const previous = Number(/\/Prev (\d+)/.exec(section)[1]);
  assert.equal(text.slice(previous, previous + 4), 'xref', '/Prev points at the original xref table');
  assert.match(section, /\/Size 5 \/Root 1 0 R \/ID \[<0a0b> <0c0d>\]/);
});

test('re-exporting over an already-extended PDF keeps the newest record', () => {
  const once = embedRecord(minimalPdf(), { n: 1 });
  const twice = embedRecord(once, { n: 2 });
  assert.deepEqual(extractRecord(twice), { n: 2 });
});

test('a PDF without a classic trailer is refused, not corrupted', () => {
  assert.throws(() => embedRecord(Buffer.from('%PDF-1.7\nnot really a pdf\n%%EOF\n'), {}));
});

test('sealed keys round-trip and reject tampering', () => {
  const key = { p1a: { key: '3x^2 sin(x) + x^3 cos(x)' }, p2a: { correct: 1 } };
  const sealed = seal(key);
  // The answer must not be readable in what is written to disk. (Look for a
  // long piece of it in the raw bytes; short words turn up in base64 by chance.)
  assert.ok(!Buffer.from(sealed, 'base64').includes('3x^2 sin(x)'), 'the key is not stored in the clear');
  assert.ok(!sealed.includes('3x^2'));
  assert.notEqual(seal(key), sealed, 'a fresh nonce every time');
  assert.deepEqual(unseal(sealed), key);

  const raw = Buffer.from(sealed, 'base64');
  raw[raw.length - 1] ^= 1;
  assert.throws(() => unseal(raw.toString('base64')));
});

test('signatures ignore key order and detect edits', () => {
  const a = { student: { id: 's1', name: 'Ada' }, answers: { p1a: { a: '6', n: 1 } } };
  const b = { answers: { p1a: { n: 1, a: '6' } }, student: { name: 'Ada', id: 's1' } };
  const signature = sign(a);
  assert.equal(sign(b), signature);
  assert.ok(verify(b, signature));
  assert.ok(!verify({ ...a, answers: { p1a: { a: '7', n: 1 } } }, signature));
  assert.ok(!verify(a, ''));
  assert.ok(!verify(a, undefined));
  assert.match(shortCode(signature), /^[0-9A-F]{4}-[0-9A-F]{4}$/);
});
