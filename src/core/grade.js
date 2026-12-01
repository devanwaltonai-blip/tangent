// Grading: one field, a whole submission, and the submission payload itself.
//
// The same functions run in the student's app (instant feedback) and in the
// instructor's app (re-grading an exported submission). Because parameters and
// sample points are derived from seeds, both sides reach the same verdict.

import { parse, substitute } from './parse.js';
import { checkAnswer } from './check.js';
import { drawParams } from './source.js';

export const SUBMISSION_FORMAT = 'tangent-submission';

export const normalizeStudentId = (id) => String(id ?? '').trim().toLowerCase();

/** Seed for a problem's randomized parameters: unique per student and assignment. */
export function paramSeed(pkg, problemId, studentId) {
  return `${pkg.id}|${normalizeStudentId(studentId)}|${problemId}`;
}

/** The parameter values every problem takes for this student: {p1: {a: 3}, …}. */
export function instantiate(pkg, studentId) {
  const values = {};
  for (const p of pkg.problems) values[p.id] = drawParams(p.params, paramSeed(pkg, p.id, studentId));
  return values;
}

/**
 * Grade one field.
 * @param {object} pkg          assignment package including its `key` section
 * @param {string} fieldId
 * @param {object} paramValues  this problem's parameter values
 * @param {string|number|null} answer typed text, or the chosen option index
 * @returns {{status: 'correct'|'incorrect'|'invalid'|'empty', message: string, hint?: string}}
 */
export function gradeField(pkg, fieldId, paramValues, answer) {
  const entry = pkg.key?.[fieldId];
  if (!entry) return { status: 'invalid', message: 'This assignment has no key for this field.' };

  if ('correct' in entry) {
    if (answer === null || answer === undefined || answer === '') return { status: 'empty', message: '' };
    return { status: Number(answer) === entry.correct ? 'correct' : 'incorrect', message: '' };
  }

  const keyAst = substitute(parse(entry.key), paramValues ?? {});
  return checkAnswer(keyAst, String(answer ?? ''), {
    kind: entry.kind,
    tol: entry.tol,
    domain: entry.domain,
    seed: `${pkg.id}:${fieldId}`,
  });
}

const fieldsOf = (problem) => problem.parts.filter((p) => p.kind !== 'text');
const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Grade every field of an assignment.
 * @param {object} pkg       package with key
 * @param {string} studentId seeds the randomized parameters
 * @param {Record<string, string|number|null>} answers by field id
 */
export function gradeAll(pkg, studentId, answers) {
  const values = instantiate(pkg, studentId);
  const fields = {};
  const problems = [];
  let score = 0;
  let max = 0;

  for (const problem of pkg.problems) {
    const parts = fieldsOf(problem);
    let correct = 0;
    for (const part of parts) {
      const res = gradeField(pkg, part.id, values[problem.id], answers[part.id]);
      fields[part.id] = res;
      if (res.status === 'correct') correct++;
    }
    const earned = parts.length ? round2((problem.points * correct) / parts.length) : 0;
    problems.push({ id: problem.id, points: problem.points, earned, correct, fields: parts.length });
    score += earned;
    max += problem.points;
  }
  return { fields, problems, score: round2(score), max: round2(max) };
}

/** Total points available. */
export function maxPoints(pkg) {
  return round2(pkg.problems.reduce((s, p) => s + p.points, 0));
}

/**
 * Build the machine-readable record embedded in the exported PDF.
 * `answers` maps field id -> {a: answer to grade, n: attempts used}.
 */
export function buildSubmission({ pkg, student, answers, claimed, appVersion, now = new Date() }) {
  return {
    format: SUBMISSION_FORMAT,
    v: 1,
    assignment: { id: pkg.id, rev: pkg.rev, title: pkg.meta.title, course: pkg.meta.course },
    student: { name: String(student.name ?? '').trim(), id: String(student.id ?? '').trim() },
    answers,
    claimed: claimed ?? null,
    exportedAt: now.toISOString(),
    app: appVersion ?? '',
  };
}

/**
 * Re-grade a submission against the instructor's own copy of the assignment.
 * Nothing the student's machine computed is trusted: only the raw answers are used.
 *
 * @param {object} pkg        package built from the instructor's source, with key
 * @param {object} submission payload extracted from a PDF
 */
export function gradeSubmission(pkg, submission) {
  const flags = [];
  if (submission?.format !== SUBMISSION_FORMAT) {
    return { ok: false, flags: ['Not a Tangent submission'], score: 0, max: maxPoints(pkg), problems: [], fields: {} };
  }
  if (submission.assignment?.id !== pkg.id) {
    // Answers to other questions can't be graded against this key at all.
    const other = submission.assignment?.title ?? submission.assignment?.id ?? 'unknown';
    return { ok: false, flags: [`For a different assignment: ${other}`], score: 0, max: maxPoints(pkg), problems: [], fields: {} };
  }
  if (submission.assignment?.rev !== pkg.rev) flags.push('Different version of this assignment');

  const answers = {};
  const limit = pkg.meta.attempts;
  let overLimit = false;
  for (const [id, rec] of Object.entries(submission.answers ?? {})) {
    answers[id] = rec?.a ?? null;
    if (limit > 0 && pkg.meta.feedback === 'instant' && (rec?.n ?? 0) > limit) overLimit = true;
  }
  if (overLimit) flags.push('More attempts than allowed');

  const graded = gradeAll(pkg, submission.student?.id ?? '', answers);
  if (submission.claimed && Math.abs(submission.claimed.score - graded.score) > 0.005 && flags.length === 0) {
    flags.push(`PDF shows ${submission.claimed.score}, re-graded ${graded.score}`);
  }
  return { ok: true, flags, ...graded };
}
