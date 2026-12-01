import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { compileSource, toPackage } from '../src/core/source.js';
import { buildSubmission, instantiate } from '../src/core/grade.js';
import {
  emptyGradebook, reviveGradebook, addAssignment, addSubmissions, setRoster, setCredit,
  computeGradebook, reviewAssignment, exportGrades, parseCsv, toCsv, gradeEntry,
} from '../src/core/gradebook.js';
import { readZip } from '../src/main/zip.js';
import { makeZip } from './helpers/zip.js';

const samplesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');
const load = (name, options) => toPackage(compileSource(readFileSync(path.join(samplesDir, name), 'utf8')), { withKey: true, ...options });
const calc1 = load('calc1-limits-derivatives.hw');
const calc2 = load('calc2-integration-series.hw');

let clock = Date.parse('2027-07-10T12:00:00Z');

/** A PDF's worth of answers from one student, as the app would read it back. */
function hand(pkg, name, id, answers, extra = {}) {
  const values = instantiate(pkg, id);
  const filled = {};
  for (const [field, a] of Object.entries(typeof answers === 'function' ? answers(values) : answers)) filled[field] = { a, n: 1 };
  clock += 60_000;
  return {
    file: extra.file ?? `${name.toLowerCase().replace(/\W+/g, '')}.pdf`,
    canvas: extra.lmsUserId ? { userId: extra.lmsUserId, late: Boolean(extra.late) } : null,
    signed: extra.signed ?? true,
    submission: buildSubmission({ pkg, student: { name, id }, answers: filled, claimed: null, appVersion: 'test', now: new Date(clock) }),
  };
}

const KEY4 = '3x^2 sin(x) + x^3 cos(x)';

function classOf(pkg = calc1) {
  const gb = emptyGradebook();
  addAssignment(gb, pkg);
  return gb;
}

test('submissions file themselves by assignment and student; the newest export wins', () => {
  const gb = classOf();
  const first = hand(calc1, 'Ada Lovelace', 'ada@example.edu', { p1a: '5' });
  const second = hand(calc1, 'Ada Lovelace', 'Ada@Example.edu ', { p1a: '6' });
  const other = hand(calc2, 'Ada Lovelace', 'ada@example.edu', { p3a: 'pi/4' });

  const summary = addSubmissions(gb, [second, first, other, { file: 'scan.pdf', error: 'No embedded answers.' }, { file: 'x.pdf', submission: { hello: 1 } }]);
  assert.equal(summary.added, 2);
  assert.equal(summary.older, 1, 'an earlier export of the same work is ignored');
  assert.deepEqual(summary.unreadable.map((u) => u.file), ['scan.pdf', 'x.pdf']);
  assert.deepEqual(summary.unknown, ['Problem Set 5 — Integration and Series']);

  let book = computeGradebook(gb);
  assert.equal(book.students.length, 1);
  assert.equal(book.students[0].cells[calc1.id].score, 1, 'graded from the newer answers');
  assert.deepEqual(book.waiting.map((w) => [w.title, w.count]), [['Problem Set 5 — Integration and Series', 1]]);

  // Adding the missing assignment's key grades what was waiting.
  assert.equal(addAssignment(gb, calc2), 'added');
  book = computeGradebook(gb);
  assert.deepEqual(book.waiting, []);
  assert.equal(book.students[0].cells[calc2.id].score, 1);
  assert.equal(book.students[0].total, 2);
  assert.equal(book.totalMax, 27);

  assert.equal(addSubmissions(gb, [first]).older, 1);
  assert.deepEqual(reviveGradebook(JSON.parse(JSON.stringify(gb))), gb, 'the gradebook survives being saved and loaded');
  assert.deepEqual(reviveGradebook(null), emptyGradebook());
});

test('wrong answers that are the same function fall into one group', () => {
  const gb = classOf();
  addSubmissions(gb, [
    hand(calc1, 'A One', 'a1', { p4a: KEY4 }),
    hand(calc1, 'B Two', 'b2', { p4a: 'x^2(3 sin x + x cos x)' }),
    hand(calc1, 'C Three', 'c3', { p4a: '3x^2 cos(x)' }),
    hand(calc1, 'D Four', 'd4', { p4a: 'cos(x)*3x^2' }),
    hand(calc1, 'E Five', 'e5', { p4a: '3 x^2 cos x' }),
    hand(calc1, 'F Six', 'f6', { p4a: 'x^3 cos(x)' }),
    hand(calc1, 'G Seven', 'g7', { p4a: '3x^2 sin(' }),
    hand(calc1, 'H Eight', 'h8', { p1a: '6' }),
  ]);
  const book = computeGradebook(gb);
  const row = reviewAssignment(gb, book, calc1.id).find((r) => r.part.id === 'p4a');
  const shape = row.groups.map((g) => [g.kind, g.count, g.forms]);
  assert.deepEqual(shape, [['correct', 2, 2], ['wrong', 3, 3], ['wrong', 1, 1], ['wrong', 1, 1], ['none', 1, 0]]);
  assert.equal(row.correct, 2);
  assert.match(row.groups[1].key, /^fp:/);
  assert.deepEqual(row.groups[1].members.map((m) => m.name).sort(), ['Five, E', 'Four, D', 'Three, C']);
  assert.ok(row.groups.some((g) => g.key.startsWith('text:')), 'an unreadable answer is its own group');
});

test('credit is given to a group, and follows everyone in it, now and later', () => {
  const gb = classOf();
  addSubmissions(gb, [
    hand(calc1, 'C Three', 'c3', { p1a: '6', p4a: '3x^2 cos(x)' }),
    hand(calc1, 'D Four', 'd4', { p1a: '6', p4a: 'cos(x)*3x^2' }),
    hand(calc1, 'F Six', 'f6', { p1a: '6', p4a: 'x^3 cos(x)' }),
  ]);
  const group = (book) => reviewAssignment(gb, book, calc1.id).find((r) => r.part.id === 'p4a').groups[0];
  let book = computeGradebook(gb);
  assert.deepEqual(book.students.map((s) => s.cells[calc1.id].score), [1, 1, 1]);

  setCredit(gb, calc1.id, 'p4a', group(book).key, 0.5);
  book = computeGradebook(gb);
  const scores = Object.fromEntries(book.students.map((s) => [s.name, s.cells[calc1.id].score]));
  assert.deepEqual(scores, { 'Three, C': 2, 'Four, D': 2, 'Six, F': 1 }, 'half of the 2 points, for the two who made that mistake');
  assert.equal(book.students.find((s) => s.name === 'Three, C').cells[calc1.id].adjusted, true);
  assert.equal(book.students.find((s) => s.name === 'Three, C').cells[calc1.id].automatic, 1);
  assert.equal(group(book).credit, 0.5);

  // A late submission with the same mistake gets the same credit with no further work.
  addSubmissions(gb, [hand(calc1, 'E Five', 'e5', { p1a: '6', p4a: '3 x^2 cos x' })]);
  book = computeGradebook(gb);
  assert.equal(book.students.find((s) => s.name === 'Five, E').cells[calc1.id].score, 2);

  setCredit(gb, calc1.id, 'p4a', group(book).key, null);
  assert.equal(computeGradebook(gb).students.find((s) => s.name === 'Five, E').cells[calc1.id].score, 1);
  assert.deepEqual(gb.credits[calc1.id].p4a, {});
});

test('"forgot + C" is one group whatever form the antiderivative took', () => {
  const gb = classOf(calc2);
  addSubmissions(gb, [
    hand(calc2, 'A One', 'a1', { p1a: 'x e^x - e^x' }),
    hand(calc2, 'B Two', 'b2', { p1a: 'e^x (x - 1)' }),
    hand(calc2, 'C Three', 'c3', { p1a: 'x e^x - e^x + C' }),
    hand(calc2, 'D Four', 'd4', { p1a: 'x e^x' }),
  ]);
  let book = computeGradebook(gb);
  const row = reviewAssignment(gb, book, calc2.id).find((r) => r.part.id === 'p1a');
  assert.deepEqual(row.groups.map((g) => [g.key.split(':').slice(0, 2).join(':').replace(/^fp:.*/, 'fp'), g.count]),
    [['correct', 1], ['hint:constant', 2], ['fp', 1]]);
  setCredit(gb, calc2.id, 'p1a', 'hint:constant', 0.5);
  book = computeGradebook(gb);
  assert.deepEqual(book.students.map((s) => [s.name, s.cells[calc2.id].score]),
    [['Four, D', 0], ['One, A', 1], ['Three, C', 2], ['Two, B', 1]]);
});

test('randomized problems and multiple choice group sensibly', () => {
  const gb = classOf();
  addSubmissions(gb, [
    hand(calc1, 'A One', 'a1', (v) => ({ p2a: String(v.p2.a), p9a: 1 })),
    hand(calc1, 'B Two', 'b2', (v) => ({ p2a: String(v.p2.a + 1), p9a: 0 })),
    hand(calc1, 'C Three', 'c3', (v) => ({ p2a: String(v.p2.a + 1), p9a: 0 })),
  ]);
  const review = reviewAssignment(gb, computeGradebook(gb), calc1.id);
  const p2 = review.find((r) => r.part.id === 'p2a');
  assert.deepEqual(p2.groups.map((g) => [g.kind, g.count]), [['correct', 1], ['wrong', 1], ['wrong', 1]],
    'each student has different numbers, so wrong answers are not lumped together');
  const p9 = review.find((r) => r.part.id === 'p9a');
  assert.deepEqual(p9.groups.map((g) => [g.kind, g.count, g.sample]), [['correct', 1, 'False'], ['wrong', 2, 'True']]);
});

test('fixing the answer key regrades everything that was already handed in', () => {
  const src = (key) => `title: Quiz\ncourse: Calc\n---\npoints: 4\nFind $deriv(x^2, x)$.\nanswer: ${key}\n`;
  const wrongKey = toPackage(compileSource(src('x')), { withKey: true });
  const rightKey = toPackage(compileSource(src('2x')), { withKey: true });
  assert.equal(wrongKey.id, rightKey.id);
  const gb = classOf(wrongKey);
  addSubmissions(gb, [hand(wrongKey, 'Ada Lovelace', 'ada', { p1a: '2x' })]);
  assert.equal(computeGradebook(gb).students[0].cells[wrongKey.id].score, 0);

  assert.equal(addAssignment(gb, rightKey), 'updated');
  assert.equal(addAssignment(gb, rightKey), 'same');
  const cell = computeGradebook(gb).students[0].cells[rightKey.id];
  assert.equal(cell.score, 4);
  assert.match(cell.flags.join(' '), /Different version/, 'it still says the student worked from the earlier version');
  assert.throws(() => addAssignment(gb, toPackage(compileSource(src('2x')), { withKey: false })), /answer key/);
});

const CANVAS_EXPORT = [
  'Student,ID,SIS User ID,SIS Login ID,Section,"Quiz 1 (88001)",Problem Set 3 — Limits and Derivatives (88002)',
  'Points Possible,,,,,10,13',
  '"Lovelace, Ada",48213,U100,ada_lovelace@student.example.edu,MATH 1310-201,9,',
  '"Turing, Alan",48377,01234567,alan_turing@student.example.edu,MATH 1310-201,7,',
  '"Hopper, Grace",48400,U102,grace_hopper@student.example.edu,MATH 1310-201,10,',
  '"Noether, Emmy",48500,U103,emmy_noether@student.example.edu,"MATH 1310-201, honors",8,',
  '"Student, Test",49999,,,MATH 1310-201,,',
].join('\r\n');

test('students are matched to the LMS roster by whatever it knows them by', () => {
  const gb = classOf();
  assert.equal(setRoster(gb, 'grades.csv', CANVAS_EXPORT), 5);
  addSubmissions(gb, [
    hand(calc1, 'A. Lovelace', 'someone-else@gmail.com', { p1a: '6' }, { lmsUserId: '48213', late: true }), // id in the LMS file name
    hand(calc1, 'Alan Turing', '01234567', { p1a: '6' }),                                                    // student number
    hand(calc1, 'Gracie', 'GRACE_HOPPER', { p1a: '6' }),                                                     // login without the domain
    hand(calc1, 'Emmy Noether', 'emmy@home.example', { p1a: '6' }),                                          // only the name fits
    hand(calc1, 'Carl Gauss', 'gauss@example.edu', { p1a: '6' }),                                            // not in the class
  ]);
  const book = computeGradebook(gb);
  const got = Object.fromEntries(book.students.map((s) => [s.name, [s.onRoster, s.cells[calc1.id]?.score ?? null]]));
  assert.deepEqual(got, {
    'Gauss, Carl': [false, 1],
    'Hopper, Grace': [true, 1],
    'Lovelace, Ada': [true, 1],
    'Noether, Emmy': [true, 1],
    'Student, Test': [true, null],
    'Turing, Alan': [true, 1],
  });
  assert.deepEqual(book.offRoster.map((s) => s.name), ['Gauss, Carl']);
  assert.equal(book.assignments[0].submitted, 5);
  assert.equal(book.students.find((s) => s.name === 'Lovelace, Ada').cells[calc1.id].late, true);
});

test('grades go back in the LMS’s own file: same rows, same columns, scores filled in', () => {
  const gb = classOf();
  addAssignment(gb, calc2);
  setRoster(gb, 'grades.csv', CANVAS_EXPORT);
  addSubmissions(gb, [
    hand(calc1, 'Ada Lovelace', 'ada_lovelace@student.example.edu', { p1a: '6', p3a: 'DNE' }),
    hand(calc2, 'Ada Lovelace', 'ada_lovelace@student.example.edu', { p3a: 'pi/4' }),
    hand(calc1, 'Alan Turing', '01234567', { p1a: '6' }),
    hand(calc1, 'Carl Gauss', 'gauss@example.edu', { p1a: '6' }),
  ]);
  const out = exportGrades(gb, computeGradebook(gb));
  assert.equal(out.shaped, true);
  assert.equal(out.students, 2);
  assert.deepEqual(out.leftOut, ['Gauss, Carl']);

  const { rows } = parseCsv(out.text);
  const original = parseCsv(CANVAS_EXPORT).rows;
  assert.deepEqual(rows[0], [...original[0], 'Problem Set 5 — Integration and Series'],
    'the existing Canvas column is reused; only the new assignment adds a column');
  assert.deepEqual(rows[1], ['Points Possible', '', '', '', '', '10', '13', '14']);
  assert.deepEqual(rows[2], ['Lovelace, Ada', '48213', 'U100', 'ada_lovelace@student.example.edu', 'MATH 1310-201', '9', '2', '1']);
  assert.deepEqual(rows[3].slice(5), ['7', '1', ''], 'no submission leaves the cell alone');
  assert.deepEqual(rows[4].slice(0, 6), original[4].slice(0, 6), 'students who handed in nothing are untouched');
  assert.equal(rows[5][4], 'MATH 1310-201, honors', 'cells with commas survive');
  assert.equal(rows.length, original.length);
});

test('a roster in another LMS’s layout works without being told which LMS it is', () => {
  const moodle = [
    'First name;Surname;ID number;Email address;Quiz: Warm-up (Real)',
    'Ada;Lovelace;U100;ada@uni.example;9,5',
    'Alan;Turing;U101;alan@uni.example;7,0',
  ].join('\n');
  const gb = classOf();
  assert.equal(setRoster(gb, 'moodle.csv', moodle), 2);
  addSubmissions(gb, [hand(calc1, 'Alan Turing', 'alan@uni.example', { p1a: '6', p3a: 'DNE' })]);
  const book = computeGradebook(gb);
  assert.deepEqual(book.students.map((s) => s.name), ['Lovelace, Ada', 'Turing, Alan']);
  const out = exportGrades(gb, book);
  assert.deepEqual(out.text.trim().split('\r\n'), [
    'First name;Surname;ID number;Email address;Quiz: Warm-up (Real);Problem Set 3 — Limits and Derivatives',
    'Ada;Lovelace;U100;ada@uni.example;9,5;',
    'Alan;Turing;U101;alan@uni.example;7,0;2',
  ], 'semicolons and decimal commas are kept as they were');
});

test('without a roster the export is a Canvas-layout CSV for every assignment', () => {
  const gb = classOf();
  addAssignment(gb, calc2);
  addSubmissions(gb, [
    hand(calc1, 'Ada Lovelace', 'ada@example.edu', { p1a: '6' }, { lmsUserId: '48213' }),
    hand(calc2, 'Alan Turing', '01234567', { p3a: 'pi/4' }),
  ]);
  const out = exportGrades(gb, computeGradebook(gb));
  assert.equal(out.shaped, false);
  assert.deepEqual(out.text.trim().split('\r\n'), [
    'Student,ID,SIS User ID,SIS Login ID,Section,Problem Set 3 — Limits and Derivatives,Problem Set 5 — Integration and Series',
    'Points Possible,,,,,13,14',
    '"Lovelace, Ada",48213,,ada@example.edu,,1,',
    '"Turing, Alan",,01234567,,,,1',
  ]);
});

test('an edited file is flagged but still graded from its answers', () => {
  const entry = { ...hand(calc1, 'Ada Lovelace', 'ada', { p1a: '6' }), signed: false };
  const graded = gradeEntry(calc1, entry, {});
  assert.equal(graded.score, 1);
  assert.match(graded.flags[0], /Edited outside the app/);
});

test('CSV reading and writing', () => {
  const text = '﻿a,"b ""quoted"", with comma","multi\nline"\r\n1,,3\r\n\r\n';
  const { rows, delimiter } = parseCsv(text);
  assert.equal(delimiter, ',');
  assert.deepEqual(rows, [['a', 'b "quoted", with comma', 'multi\nline'], ['1', '', '3']]);
  assert.deepEqual(parseCsv(toCsv(rows)).rows, rows);
  assert.equal(parseCsv('x;y\n1;2').delimiter, ';');
  assert.throws(() => setRoster(emptyGradebook(), 'empty.csv', 'just a header'), /no students/);
});

test('a zip from an LMS is read in place', () => {
  const pdf = Buffer.from('%PDF-1.4 pretend submission '.repeat(40));
  const zip = makeZip([
    { name: 'submissions/', data: '' , store: true },
    { name: 'submissions/lovelaceada_48213_1_PS3.pdf', data: pdf },
    { name: 'submissions/turingalan_LATE_48377_2_PS3.pdf', data: pdf, store: true },
    { name: 'submissions/notes.txt', data: 'not a pdf' },
    { name: 'submissions/ünïcödé näme.pdf', data: 'x' },
  ]);
  const entries = readZip(zip, { filter: (n) => /\.pdf$/i.test(n) });
  assert.deepEqual(entries.map((e) => e.name), [
    'submissions/lovelaceada_48213_1_PS3.pdf', 'submissions/turingalan_LATE_48377_2_PS3.pdf', 'submissions/ünïcödé näme.pdf',
  ]);
  assert.ok(entries[0].data.equals(pdf), 'deflated entry');
  assert.ok(entries[1].data.equals(pdf), 'stored entry');
  assert.equal(readZip(zip).length, 4, 'folders are skipped');

  // Windows' own "Compress to zip" writes backslashes instead of slashes.
  const windows = makeZip([{ name: 'submissions\\', data: '', store: true }, { name: 'submissions\\hopper_48400_3_PS3.pdf', data: pdf }]);
  assert.deepEqual(readZip(windows).map((e) => e.name), ['submissions\\hopper_48400_3_PS3.pdf']);

  assert.throws(() => readZip(Buffer.from('%PDF-1.4 this is not a zip at all, it is a pdf')), /isn’t a zip/);
  const damaged = Buffer.from(zip);
  damaged.writeUInt32LE(0, damaged.length - 22 + 16 - 0); // point the directory at offset 0
  assert.throws(() => readZip(damaged), /damaged/);
  assert.deepEqual(readZip(zip, { maxEntryBytes: 10, filter: (n) => n.endsWith('PS3.pdf') }).map((e) => e.error), ['Too large.', 'Too large.']);
});
