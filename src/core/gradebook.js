// The instructor's gradebook: every assignment, every submission, one place.
//
// The design goal is that grading never needs the LMS open:
//
//   • Submissions identify themselves. A PDF's embedded record says which
//     assignment and which student it is, so a whole LMS download can be dropped
//     in at once and files itself.
//   • Answers are graded in groups. Two wrong answers that are mathematically
//     the same land in one group ("5 students wrote 3x² cos x"), and credit is
//     given to the group. Raw answers are kept, so changing a key or a credit
//     rule regrades everyone instantly.
//   • Grades go back in the LMS's own file. Give the gradebook the CSV your LMS
//     exports; it returns the same file with the scores filled in, so nothing
//     here needs to know Canvas from Moodle.
//
// Everything in this file is plain data in, plain data out.

import { parse, freeVariables } from './parse.js';
import { compile } from './evaluate.js';
import { describeKey, samplePoints } from './check.js';
import { gradeSubmission, normalizeStudentId, maxPoints, SUBMISSION_FORMAT } from './grade.js';
import { sortableName, toGradebookCsv } from './canvas.js';

const round2 = (x) => Math.round(x * 100) / 100;
const fieldsOf = (problem) => problem.parts.filter((p) => p.kind !== 'text');

export const emptyGradebook = () => ({ v: 1, assignments: {}, submissions: {}, roster: null, credits: {} });

/** Accept whatever was saved before and make it safe to use. */
export function reviveGradebook(data) {
  const gb = emptyGradebook();
  if (!data || typeof data !== 'object') return gb;
  return {
    ...gb,
    assignments: data.assignments ?? {},
    submissions: data.submissions ?? {},
    roster: data.roster ?? null,
    credits: data.credits ?? {},
  };
}

// --- Putting things in ---------------------------------------------------------

/**
 * Register an assignment (with its answer key), or replace an older version.
 * @returns {'added'|'updated'|'same'}
 */
export function addAssignment(gb, pkg, now = Date.now()) {
  if (!pkg?.key) throw new Error('The gradebook needs the assignment’s answer key: add its .hw source, not the published file.');
  const existing = gb.assignments[pkg.id];
  if (existing?.pkg.rev === pkg.rev) return 'same';
  gb.assignments[pkg.id] = { pkg, addedAt: existing?.addedAt ?? now, updatedAt: now };
  return existing ? 'updated' : 'added';
}

export function removeAssignment(gb, id) {
  delete gb.assignments[id];
  delete gb.submissions[id];
  delete gb.credits[id];
}

/**
 * File a batch of submissions read from PDFs.
 * Each student keeps one submission per assignment: the most recently exported.
 * @param {{file: string, canvas?: object, submission?: object, signed?: boolean, error?: string}[]} results
 */
export function addSubmissions(gb, results, now = Date.now()) {
  const summary = { added: 0, replaced: 0, older: 0, unreadable: [], assignments: new Set(), unknown: new Set() };
  for (const r of results) {
    const s = r.submission;
    if (r.error || s?.format !== SUBMISSION_FORMAT || !s.assignment?.id) {
      summary.unreadable.push({ file: r.file, error: r.error ?? 'Not a Tangent submission.' });
      continue;
    }
    const key = normalizeStudentId(s.student?.id) || `name:${String(s.student?.name ?? '').trim().toLowerCase()}` || `file:${r.file}`;
    const shelf = (gb.submissions[s.assignment.id] ??= {});
    const existing = shelf[key];
    if (existing && String(existing.submission.exportedAt) >= String(s.exportedAt)) { summary.older++; continue; }
    shelf[key] = {
      submission: s,
      file: r.file,
      signed: Boolean(r.signed),
      lmsUserId: r.canvas?.userId ?? null,
      late: Boolean(r.canvas?.late),
      receivedAt: now,
    };
    if (existing) summary.replaced++; else summary.added++;
    if (gb.assignments[s.assignment.id]) summary.assignments.add(s.assignment.title ?? s.assignment.id);
    else summary.unknown.add(s.assignment.title ?? s.assignment.id);
  }
  return { ...summary, assignments: [...summary.assignments], unknown: [...summary.unknown] };
}

// --- CSV ----------------------------------------------------------------------

/** Parse CSV text (quotes, embedded newlines, BOM; comma or semicolon). */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const firstLine = s.slice(0, s.search(/\r|\n|$/));
  const delimiter = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return { delimiter, rows: rows.filter((r) => r.some((x) => x.trim() !== '')) };
}

export function toCsv(rows, delimiter = ',') {
  const cell = (value) => {
    const text = String(value ?? '');
    return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((r) => r.map(cell).join(delimiter)).join('\r\n') + '\r\n';
}

// --- Roster: the LMS's own gradebook export -------------------------------------

const META_ROW = /^(points possible|manual posting|muted|read only)$/i;
const norm = (value) => String(value ?? '').trim().toLowerCase();
const nameKey = (name) => norm(name).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

/** Use an LMS gradebook export as the class list and as the shape grades go back in. */
export function setRoster(gb, fileName, text) {
  const { delimiter, rows } = parseCsv(text);
  if (rows.length < 2) throw new Error('That file has no students in it. Export the gradebook from your LMS as CSV and add that.');
  gb.roster = { fileName, delimiter, headers: rows[0], rows: rows.slice(1) };
  return rosterStudents(gb.roster).length;
}

function rosterName(roster, row) {
  const find = (re) => roster.headers.findIndex((h) => re.test(h.trim()));
  const full = find(/^(student|student name|name|full name)$/i);
  if (full >= 0) return row[full] ?? '';
  const first = find(/^first ?name$/i);
  const last = find(/^(last ?name|surname|family name)$/i);
  if (first >= 0 && last >= 0) return `${row[last]}, ${row[first]}`;
  return row[0] ?? '';
}

/** The rows of a roster that are people, with the values a student might be known by. */
export function rosterStudents(roster) {
  const out = [];
  roster.rows.forEach((row, index) => {
    if (META_ROW.test(String(row[0] ?? '').trim())) return;
    const name = rosterName(roster, row);
    const ids = new Set();
    for (const value of row) {
      const v = norm(value);
      if (!v) continue;
      ids.add(v);
      if (v.includes('@')) ids.add(v.split('@')[0]);
    }
    out.push({ index, name, ids, nameKey: nameKey(name) });
  });
  return out;
}

/**
 * Which roster row is this submission's student? Matches on anything the LMS
 * knows them by (the id in the downloaded file name, an email, its part before
 * the @, a student number), then on their name. Only an unambiguous match counts.
 */
function matchStudent(people, entry) {
  const typed = norm(entry.submission.student?.id);
  const candidates = [entry.lmsUserId, typed, typed.includes('@') ? typed.split('@')[0] : null].filter(Boolean).map(norm);
  for (const candidate of candidates) {
    const hits = people.filter((p) => p.ids.has(candidate));
    if (hits.length === 1) return hits[0];
  }
  const wanted = nameKey(entry.submission.student?.name);
  const byName = wanted ? people.filter((p) => p.nameKey === wanted) : [];
  return byName.length === 1 ? byName[0] : null;
}

// --- Grading with answer groups -----------------------------------------------

const significant = (x) => (Number.isFinite(x) ? String(Number(x.toPrecision(8))) : 'u');
const fingerprintValue = (v) => (Array.isArray(v) ? `<${v.map(significant).join(',')}>` : significant(v));

/**
 * The group an answer belongs to. Answers in one group get the same credit.
 *
 *   correct            any equivalent form of the key
 *   none               nothing entered
 *   hint:constant      right antiderivative, missing + C
 *   fp:…               the same function as other answers in the group, judged
 *                      by its values at the sample points used for checking
 *   choice:n           the n-th option of a multiple choice
 *   text:…             could not be read as math
 *   student:…          randomized problems: every student's numbers differ, so
 *                      each wrong answer stands alone
 */
export function answerGroup(pkg, problem, part, answer, result, studentKey) {
  if (result.status === 'correct') return 'correct';
  if (answer === null || answer === undefined || String(answer).trim() === '' || result.status === 'empty') return 'none';
  if (part.kind === 'choice') return `choice:${answer}`;
  if (result.hint === 'constant') return 'hint:constant';
  if (problem.params?.length) return `student:${studentKey}`;

  const asText = `text:${String(answer).replace(/\s+/g, '')}`;
  try {
    const entry = pkg.key[part.id];
    const ast = parse(String(answer));
    const keyAst = parse(entry.key);
    if (!ast) return 'none';
    const { antiderivative, vars } = describeKey(keyAst, entry.kind);
    const allowed = new Set(antiderivative ? [...vars, 'C'] : vars);
    if ([...freeVariables(ast)].some((v) => !allowed.has(v))) return asText;
    const points = samplePoints(compile(keyAst), vars, {
      domain: entry.domain,
      seed: `${pkg.id}:${part.id}`,
      extra: antiderivative ? { C: 0.371 } : {},
    });
    if (points.length === 0) return asText;
    const f = compile(ast);
    return `fp:${points.map((p) => fingerprintValue(f(p.env))).join(';')}`;
  } catch {
    return asText;
  }
}

/**
 * Grade one stored submission, then apply the instructor's credit rules.
 * @param {object} pkg     assignment with key
 * @param {object} entry   a stored submission (see addSubmissions)
 * @param {object} [rules] {fieldId: {groupKey: fraction}}
 */
export function gradeEntry(pkg, entry, rules = {}) {
  const base = gradeSubmission(pkg, entry.submission);
  if (!base.ok) return { ...base, fields: {}, adjusted: false };
  const studentKey = normalizeStudentId(entry.submission.student?.id);
  const fields = {};
  const problems = [];
  let score = 0;

  for (const problem of pkg.problems) {
    const parts = fieldsOf(problem);
    let credit = 0;
    for (const part of parts) {
      const answer = entry.submission.answers?.[part.id]?.a ?? null;
      const result = base.fields[part.id];
      const group = answerGroup(pkg, problem, part, answer, result, studentKey);
      const given = group === 'correct' ? 1 : Number(rules[part.id]?.[group] ?? 0);
      fields[part.id] = { status: result.status, group, credit: given, answer, attempts: entry.submission.answers?.[part.id]?.n ?? 0 };
      credit += given;
    }
    const earned = parts.length ? round2((problem.points * credit) / parts.length) : 0;
    problems.push({ id: problem.id, points: problem.points, earned });
    score += earned;
  }
  score = round2(score);

  const flags = [...base.flags];
  if (!entry.signed) flags.unshift('Edited outside the app');
  return { ok: true, flags, fields, problems, score, max: base.max, automatic: base.score, adjusted: score !== base.score };
}

/** Set (or clear, with null) the credit for one group of answers. */
export function setCredit(gb, assignmentId, fieldId, group, fraction) {
  const rules = ((gb.credits[assignmentId] ??= {})[fieldId] ??= {});
  if (fraction === null || fraction === 0) delete rules[group];
  else rules[group] = fraction;
}

// --- Reading the whole book ---------------------------------------------------

/**
 * Everything the gradebook screen shows, computed from scratch.
 * (A few hundred submissions grade in well under a frame, so nothing is cached.)
 */
export function computeGradebook(gb) {
  const assignments = Object.values(gb.assignments)
    .sort((a, b) => String(a.pkg.meta.due || '9999').localeCompare(String(b.pkg.meta.due || '9999')) || a.addedAt - b.addedAt)
    .map(({ pkg }) => ({ id: pkg.id, title: pkg.meta.title, course: pkg.meta.course, due: pkg.meta.due, max: maxPoints(pkg), pkg, submitted: 0 }));
  const known = new Map(assignments.map((a) => [a.id, a]));

  const people = gb.roster ? rosterStudents(gb.roster) : [];
  const students = new Map(people.map((p) => [`roster:${p.index}`, { key: `roster:${p.index}`, name: p.name, rosterIndex: p.index, onRoster: true, cells: {} }]));

  const waiting = [];
  for (const [assignmentId, shelf] of Object.entries(gb.submissions)) {
    const entries = Object.entries(shelf);
    const assignment = known.get(assignmentId);
    if (!assignment) {
      if (entries.length) waiting.push({ assignmentId, title: entries[0][1].submission.assignment?.title ?? assignmentId, count: entries.length });
      continue;
    }
    for (const [studentKey, entry] of entries) {
      const person = gb.roster ? matchStudent(people, entry) : null;
      const key = person ? `roster:${person.index}` : `typed:${studentKey}`;
      if (!students.has(key)) {
        students.set(key, {
          key,
          name: sortableName(entry.submission.student?.name) || '(no name)',
          rosterIndex: null,
          onRoster: false,
          cells: {},
        });
      }
      const student = students.get(key);
      student.typedId ??= entry.submission.student?.id ?? '';
      student.lmsUserId ??= entry.lmsUserId;
      const graded = gradeEntry(assignment.pkg, entry, gb.credits[assignmentId]);
      const previous = student.cells[assignmentId];
      // Two files matched to one person (say, an email typed two ways): newest wins.
      if (previous && String(previous.entry.submission.exportedAt) >= String(entry.submission.exportedAt)) continue;
      student.cells[assignmentId] = { ...graded, entry, late: entry.late };
    }
  }
  for (const assignment of assignments) {
    assignment.submitted = [...students.values()].filter((s) => s.cells[assignment.id]).length;
  }

  const list = [...students.values()].sort((a, b) => a.name.localeCompare(b.name));
  const totalMax = round2(assignments.reduce((s, a) => s + a.max, 0));
  for (const student of list) {
    student.total = round2(assignments.reduce((s, a) => s + (student.cells[a.id]?.score ?? 0), 0));
    student.flagged = assignments.some((a) => student.cells[a.id]?.flags.length);
  }
  return {
    assignments,
    students: list,
    totalMax,
    waiting,
    offRoster: gb.roster ? list.filter((s) => !s.onRoster) : [],
  };
}

/**
 * One assignment's answers, problem by problem, gathered into groups.
 * @returns {{problem: object, number: number, part: object, label: string, groups: object[], correct: number, answered: number}[]}
 */
export function reviewAssignment(gb, book, assignmentId) {
  const assignment = book.assignments.find((a) => a.id === assignmentId);
  if (!assignment) return [];
  const rules = gb.credits[assignmentId] ?? {};
  const rows = [];

  assignment.pkg.problems.forEach((problem, index) => {
    const parts = fieldsOf(problem);
    parts.forEach((part, k) => {
      const groups = new Map();
      for (const student of book.students) {
        const cell = student.cells[assignmentId];
        if (!cell?.ok) continue;
        const field = cell.fields[part.id];
        if (!field) continue;
        const group = groups.get(field.group) ?? { key: field.group, members: [], spellings: new Map() };
        group.members.push({ name: student.name, answer: field.answer, attempts: field.attempts });
        if (field.answer !== null && field.answer !== undefined) {
          const text = part.kind === 'choice' ? part.options[field.answer] : String(field.answer);
          group.spellings.set(text, (group.spellings.get(text) ?? 0) + 1);
        }
        groups.set(field.group, group);
      }
      const list = [...groups.values()].map((g) => {
        // Show the group by its most common spelling.
        const sample = [...g.spellings.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
        return {
          key: g.key,
          count: g.members.length,
          members: g.members,
          sample,
          forms: g.spellings.size,
          credit: g.key === 'correct' ? 1 : Number(rules[part.id]?.[g.key] ?? 0),
          kind: g.key === 'correct' ? 'correct' : g.key === 'none' ? 'none' : 'wrong',
        };
      });
      const order = { correct: 0, wrong: 1, none: 2 };
      list.sort((a, b) => order[a.kind] - order[b.kind] || b.count - a.count);
      const answered = list.reduce((s, g) => s + g.count, 0);
      rows.push({
        problem,
        part,
        number: index + 1,
        letter: parts.length > 1 ? 'abcdefgh'[k] : '',
        groups: list,
        correct: list.find((g) => g.kind === 'correct')?.count ?? 0,
        answered,
      });
    });
  });
  return rows;
}

// --- Handing grades back ------------------------------------------------------

/**
 * Grades as a file the LMS can import.
 * With a roster this is the LMS's own export, same columns and rows, with one
 * column per assignment filled in. Without one it is a Canvas-style gradebook CSV.
 */
export function exportGrades(gb, book) {
  if (!gb.roster) {
    const rows = book.students.map((s) => ({
      name: s.name,
      canvasUserId: s.lmsUserId ?? undefined,
      studentId: s.typedId,
      scores: book.assignments.map((a) => s.cells[a.id]?.score ?? ''),
    }));
    return {
      text: toGradebookCsv(book.assignments.map((a) => ({ title: a.title, max: a.max })), rows),
      students: rows.length,
      leftOut: [],
      shaped: false,
    };
  }

  const headers = [...gb.roster.headers];
  const rows = gb.roster.rows.map((r) => [...r]);
  for (const assignment of book.assignments) {
    // Reuse the LMS's column when it already has one ("Title (12345)" in Canvas).
    let column = headers.findIndex((h) => h.trim() === assignment.title || h.trim().startsWith(`${assignment.title} (`));
    if (column < 0) column = headers.push(assignment.title) - 1;
    for (const row of rows) {
      while (row.length < headers.length) row.push('');
      if (/^points possible$/i.test(String(row[0]).trim())) row[column] = String(assignment.max);
    }
    for (const student of book.students) {
      const cell = student.cells[assignment.id];
      if (student.rosterIndex !== null && cell?.ok) rows[student.rosterIndex][column] = String(cell.score);
    }
  }
  return {
    text: toCsv([headers, ...rows], gb.roster.delimiter),
    students: book.students.filter((s) => s.onRoster && book.assignments.some((a) => s.cells[a.id]?.ok)).length,
    leftOut: book.offRoster.map((s) => s.name),
    shaped: true,
  };
}
