// Sealing answer keys and signing submissions.
//
// IMPORTANT, and deliberately stated plainly: this is obfuscation and
// tamper-*evidence*, not security. The key below ships inside the app, so a
// determined student can recover it. What it buys:
//
//   • an assignment file opened in a text editor does not show the answers;
//   • a submission edited by hand no longer verifies, and is flagged.
//
// Grades never depend on it: the instructor's copy re-grades every submission
// from the raw answers against the instructor's own key. Assignments that must
// not ship answers at all use "feedback: deferred", which leaves the key out.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const APP_KEY = createHash('sha256').update('tangent/v1/assignment-key-obfuscation').digest();
const SIGNING_KEY = createHash('sha256').update('tangent/v1/submission-signature').digest();

/** Encrypt a JSON value to a compact base64 string (AES-256-GCM). */
export function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', APP_KEY, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** Reverse of seal(). Throws if the data was altered. */
export function unseal(text) {
  const raw = Buffer.from(String(text), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', APP_KEY, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse(body.toString('utf8'));
}

/** Canonical JSON: object keys sorted, so the same data always signs the same. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Hex HMAC-SHA256 of a JSON value. */
export function sign(value) {
  return createHmac('sha256', SIGNING_KEY).update(canonical(value)).digest('hex');
}

export function verify(value, signature) {
  const expected = Buffer.from(sign(value), 'hex');
  const given = Buffer.from(String(signature ?? ''), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Short human-readable form of a signature, printed on the PDF: "9F3A-22C1". */
export function shortCode(signature) {
  const s = String(signature).slice(0, 8).toUpperCase();
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
