// Typesets the formulas the video shows outside the app footage, using the
// app's own parser and MathML writer, and checks with the app's own checker
// that the "equivalent answers" it shows really are all accepted.
//
//   node video/make-math.mjs [output.json]

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/core/parse.js';
import { toMathML } from '../src/core/mathml.js';
import { checkAnswer } from '../src/core/check.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, 'src', 'math.json'));

const key = '3x^2 sin(x) + x^3 cos(x)';
const answers = [
  '3x^2 sin(x) + x^3 cos(x)',
  'x^3 cos(x) + 3x^2 sin(x)',
  'x^2 (3 sin(x) + x cos(x))',
];
for (const answer of answers) {
  const result = checkAnswer(parse(key), answer, { kind: 'expr', seed: 'video' });
  if (result.status !== 'correct') throw new Error(`"${answer}" is not accepted: ${result.message}`);
}

const typeset = (text) => toMathML(parse(text));
await fs.writeFile(out, JSON.stringify({
  prompt: typeset('f(x) = x^3 sin(x)'),
  label: typeset("f'(x)"),
  answers: answers.map(typeset),
}, null, 2));
console.log(`typeset ${answers.length + 2} formulas, all ${answers.length} answers accepted → ${out}`);
