import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { compileSource, toPackage, splitProse, drawParams } from '../src/core/source.js';
import { gradeAll, gradeField, instantiate, buildSubmission, gradeSubmission } from '../src/core/grade.js';
import { parseCanvasFileName, toGradebookCsv, sortableName } from '../src/core/canvas.js';
import { parse, substitute } from '../src/core/parse.js';
import { compile } from '../src/core/evaluate.js';

const samplesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');
const sample = (name) => readFileSync(path.join(samplesDir, name), 'utf8');

test('every bundled sample compiles without diagnostics', () => {
  const files = readdirSync(samplesDir).filter((f) => f.endsWith('.hw'));
  assert.equal(files.length, 3);
  for (const file of files) {
    const model = compileSource(sample(file));
    assert.deepEqual(model.diagnostics, [], `${file}: ${JSON.stringify(model.diagnostics)}`);
    assert.ok(model.problems.length >= 6, file);
  }
});

test('a sample assignment grades its own key at 100%, for any student', () => {
  for (const file of readdirSync(samplesDir).filter((f) => f.endsWith('.hw'))) {
    const pkg = toPackage(compileSource(sample(file)), { withKey: true });
    for (const student of ['ada@example.edu', '01234567', 'someone else']) {
      const answers = {};
      for (const [id, entry] of Object.entries(pkg.key)) answers[id] = 'correct' in entry ? entry.correct : entry.key;
      // Keys mention parameters by name; a student sees and types numbers.
      const values = instantiate(pkg, student);
      for (const p of pkg.problems) {
        for (const part of p.parts) {
          if (part.kind !== 'answer') continue;
          for (const [name, v] of Object.entries(values[p.id])) {
            answers[part.id] = answers[part.id].replace(new RegExp(`(?<![A-Za-z])${name}(?![A-Za-z])`, 'g'), `(${v})`);
          }
        }
      }
      const graded = gradeAll(pkg, student, answers);
      assert.equal(graded.score, graded.max, `${file} for ${student}: ${JSON.stringify(graded.fields)}`);
    }
  }
});

test('source format: header, settings, labels, options, choices', () => {
  const model = compileSource([
    'title: Quiz', 'course: Calculus I', 'attempts: unlimited', 'feedback: deferred', 'due: 2027-07-01',
    '---',
    'points: 4', 'params: a = 2..4, n = 2|3',
    'Differentiate $f(x) = a x^n$.', '',
    "answer: f'(x) = a n x^(n-1)",
    '---',
    'Estimate $sqrt(2)$.',
    'answer(tol=1%, number): 1.41',
    'choice: Rational | *Irrational',
  ].join('\n'));
  assert.deepEqual(model.diagnostics, []);
  assert.equal(model.meta.id, 'calculus-i-quiz');
  assert.equal(model.meta.attempts, 0);
  assert.equal(model.meta.feedback, 'deferred');
  const [p1, p2] = model.problems;
  assert.equal(p1.points, 4);
  assert.deepEqual(p1.params, [{ name: 'a', values: [2, 3, 4] }, { name: 'n', values: [2, 3] }]);
  const field = p1.parts.find((p) => p.kind === 'answer');
  assert.equal(field.label, "f'(x)");
  assert.equal(field.key, 'a n x^(n-1)');
  assert.deepEqual(field.vars, ['x'], 'parameters are not variables the student may use');
  assert.equal(p2.points, 1);
  assert.deepEqual(p2.parts.map((p) => p.kind), ['text', 'answer', 'choice']);
  assert.equal(p2.parts[1].opts.tol, 0.01);
  assert.equal(p2.parts[2].correct, 1);
});

test('source diagnostics point at the offending line', () => {
  const model = compileSource([
    'title: Broken', 'color: red',
    '---',
    'Find $2 +* 3$.',
    'answer: sqrt(x - 10)',
    '---',
    'No field here.',
    '---',
    'choice: A | B',
    'answer: 2 +',
  ].join('\n'));
  const byLine = Object.fromEntries(model.diagnostics.map((d) => [d.line, d.message]));
  assert.match(byLine[2], /Header lines/);
  assert.match(byLine[4], /Unexpected/);
  assert.match(byLine[5], /domain/);
  assert.match(byLine[7], /no “answer:”/);
  assert.match(byLine[9], /mark the correct option/);
  assert.match(byLine[10], /Answer:/);
});

test('deferred feedback ships no answer key; instant does', () => {
  const src = (mode) => `title: T\nfeedback: ${mode}\n---\nFind $deriv(x^2, x)$.\nanswer: 2x\n`;
  const instant = toPackage(compileSource(src('instant')));
  const deferred = toPackage(compileSource(src('deferred')));
  assert.ok(instant.key.p1a);
  assert.equal(deferred.key, undefined);
  assert.doesNotMatch(JSON.stringify(deferred), /2x/);
  assert.notEqual(instant.rev, deferred.rev);
  assert.deepEqual(deferred.problems[0].parts[1].hint.vars, ['x']);
});

test('public hints describe shape only', () => {
  const pkg = toPackage(compileSource(sample('calc2-integration-series.hw')));
  const hints = Object.fromEntries(pkg.problems.flatMap((p) => p.parts.filter((x) => x.kind === 'answer').map((x) => [x.id, x.hint])));
  assert.equal(hints.p1a.antiderivative, true);
  assert.equal(hints.p3a.antiderivative, false);
  assert.equal(hints.p7a.series, true);
  const calc1 = toPackage(compileSource(sample('calc1-limits-derivatives.hw')));
  assert.equal(calc1.problems[0].parts.find((x) => x.kind === 'answer').hint.limit, true);
  const calc3 = toPackage(compileSource(sample('calc3-vectors-partials.hw')));
  assert.equal(calc3.problems[0].parts.find((x) => x.kind === 'answer').hint.vector, 3);
});

test('randomized parameters are stable per student and differ between students', () => {
  const pkg = toPackage(compileSource(sample('calc1-limits-derivatives.hw')), { withKey: true });
  const a1 = instantiate(pkg, 'Ada@Example.edu ');
  const a2 = instantiate(pkg, 'ada@example.edu');
  assert.deepEqual(a1, a2, 'student id is normalized');
  const seen = new Set();
  for (let i = 0; i < 40; i++) seen.add(instantiate(pkg, `student${i}`).p2.a);
  assert.ok(seen.size >= 5, `expected variety, saw ${[...seen]}`);
  for (const v of seen) assert.ok(v >= 2 && v <= 9);

  const a = a1.p2.a;
  assert.equal(gradeField(pkg, 'p2a', a1.p2, String(a)).status, 'correct');
  assert.equal(gradeField(pkg, 'p2a', a1.p2, String(a + 1)).status, 'incorrect');
  assert.deepEqual(drawParams([], 'x'), {});
});

test('submission round trip: re-grading trusts only the raw answers', () => {
  const pkg = toPackage(compileSource(sample('calc1-limits-derivatives.hw')), { withKey: true });
  const student = { name: 'Ada Lovelace', id: 'ada@example.edu' };
  const values = instantiate(pkg, student.id);
  const answers = {
    p1a: { a: '6', n: 1 },
    p2a: { a: String(values.p2.a), n: 2 },
    p3a: { a: 'DNE', n: 1 },
    p4a: { a: 'x^2(3sin(x) + x cos(x))', n: 1 },
    p8a: { a: '3t^2 - 12t + 9', n: 1 },
    p8b: { a: '1', n: 3 },
    p9a: { a: 1, n: 1 },
  };
  const submission = buildSubmission({ pkg, student, answers, claimed: { score: 99, max: 13 }, appVersion: '0.1.0' });
  assert.equal(submission.assignment.rev, pkg.rev);

  const graded = gradeSubmission(pkg, JSON.parse(JSON.stringify(submission)));
  assert.equal(graded.ok, true);
  assert.equal(graded.max, 13);
  // 1 + 1 + 1 + 2 + (half of 2) + 1 = 7
  assert.equal(graded.score, 7);
  assert.equal(graded.fields.p8b.status, 'incorrect');
  assert.match(graded.flags.join(' '), /PDF shows 99/);

  const other = toPackage(compileSource(sample('calc2-integration-series.hw')), { withKey: true });
  const wrongAssignment = gradeSubmission(other, submission);
  assert.equal(wrongAssignment.ok, false, 'never graded against another assignment’s key');
  assert.match(wrongAssignment.flags.join(' '), /different assignment/);

  const edited = structuredClone(submission);
  edited.assignment.rev = 'older';
  edited.claimed = null;
  const stale = gradeSubmission(pkg, edited);
  assert.equal(stale.ok, true);
  assert.match(stale.flags.join(' '), /Different version/);

  const overLimit = structuredClone(submission);
  overLimit.answers.p1a.n = 7;
  overLimit.claimed = null;
  assert.match(gradeSubmission(pkg, overLimit).flags.join(' '), /More attempts/);

  assert.equal(gradeSubmission(pkg, { hello: 1 }).ok, false);
});

test('prompt text splits into prose and math', () => {
  assert.deepEqual(splitProse('Find $x^2$ now. $$int(x, x)$$ Done'), [
    { t: 'text', s: 'Find ' }, { t: 'math', s: 'x^2' }, { t: 'text', s: ' now. ' },
    { t: 'display', s: 'int(x, x)' }, { t: 'text', s: ' Done' },
  ]);
});

test('Canvas file names and gradebook CSV', () => {
  assert.deepEqual(parseCanvasFileName('lovelaceada_12345_678901_Calc-PS3.pdf'), {
    sortableName: 'lovelaceada', late: false, userId: '12345', attachmentId: '678901', original: 'Calc-PS3.pdf',
  });
  assert.equal(parseCanvasFileName('lovelaceada_LATE_12345_678901_hw.pdf').late, true);
  assert.equal(parseCanvasFileName('lovelaceada_LATE_12345_678901_hw.pdf').userId, '12345');
  assert.equal(parseCanvasFileName('Calc-PS3-Lovelace.pdf'), null);
  assert.equal(sortableName('Ada Lovelace'), 'Lovelace, Ada');
  assert.equal(sortableName('Lovelace, Ada'), 'Lovelace, Ada');

  const csv = toGradebookCsv([{ title: 'Problem Set 3', max: 13 }, { title: 'Problem Set 5', max: 14 }], [
    { name: 'Ada Lovelace', canvasUserId: '12345', studentId: 'ada@example.edu', scores: [11.5, 14] },
    { name: 'Alan "Al" Turing', studentId: '01234567', scores: [13, ''] },
  ]);
  assert.deepEqual(csv.trim().split('\r\n'), [
    'Student,ID,SIS User ID,SIS Login ID,Section,Problem Set 3,Problem Set 5',
    'Points Possible,,,,,13,14',
    '"Lovelace, Ada",12345,,ada@example.edu,,11.5,14',
    '"Turing, Alan ""Al""",,01234567,,,13,',
  ]);
});

test('numeric spot checks of the sample answer keys', () => {
  // d/dx by central difference, to catch a wrong key in the bundled samples.
  const d = (f, x, h = 1e-5) => (f(x + h) - f(x - h)) / (2 * h);
  const fn = (src, v = 'x', values = {}) => {
    const f = compile(substitute(parse(src), values));
    return (x) => f({ [v]: x, C: 0 });
  };
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5 * Math.max(1, Math.abs(b)), `${a} vs ${b}`);

  close(d(fn('x^3 sin(x)'), 1.3), fn('3x^2 sin(x) + x^3 cos(x)')(1.3));
  close(d(fn('(x^2 + 1)/(x - 1)'), 2.7), fn('(x^2 - 2x - 1)/(x - 1)^2')(2.7));
  close(d(fn('e^(a x^2)', 'x', { a: 3 }), 0.4), fn('2a x e^(a x^2)', 'x', { a: 3 })(0.4));
  close(d(fn('t^3 - 6t^2 + 9t', 't'), 1.1), fn('3t^2 - 12t + 9', 't')(1.1));
  close(fn('3t^2 - 12t + 9', 't')(3), 0);
  // Antiderivatives: differentiate the key, compare with the integrand.
  close(d(fn('x e^x - e^x + C'), 0.9), fn('x e^x')(0.9));
  close(d(fn('sin(a x)/a + C', 'x', { a: 4 }), 0.9), fn('cos(a x)', 'x', { a: 4 })(0.9));
  close(d(fn('ln(|(x - 1)/(x + 1)|)/2 + C'), 2.2), fn('1/(x^2 - 1)')(2.2));
});
