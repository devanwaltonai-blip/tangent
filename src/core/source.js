// Assignment source text -> assignment model.
//
// Instructors write assignments as plain text (see samples/*.hw). The format is
// deliberately small so it can be learned in a minute, typed anywhere, diffed
// and kept in version control:
//
//   title: Problem Set 3
//   course: Calculus I
//   due: 2027-07-12
//   attempts: 3
//   feedback: instant
//   ---
//   points: 2
//   params: a = 2..9
//   Differentiate $y = e^(a x^2)$.
//   answer: deriv(y, x) = 2a x e^(a x^2)
//   ---
//
// "---" separates problems. Inside a problem, lines starting with "answer:" or
// "choice:" create answer fields; everything else is the prompt. Math goes
// between dollar signs in the same syntax students type.

import { parse, MathSyntaxError, substitute, freeVariables, usesFunction } from './parse.js';
import { validateKey, describeKey, checkAst } from './check.js';
import { rngFrom, randInt, hashHex } from './rng.js';

const HEADER_KEYS = new Set(['title', 'course', 'id', 'due', 'attempts', 'feedback']);
const ANSWER_LINE = /^answer\s*(?:\(([^)]*)\))?\s*:\s*(.*)$/i;
const CHOICE_LINE = /^choice\s*:\s*(.*)$/i;
const SETTING_LINE = /^(points|params)\s*:\s*(.*)$/i;
const FIELD_LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Split prompt text into plain text and math segments.
 * @returns {{t: 'text'|'math'|'display', s: string}[]}
 */
export function splitProse(text) {
  const out = [];
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: 'text', s: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'display', s: m[1].trim() });
    else out.push({ t: 'math', s: m[2].trim() });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ t: 'text', s: text.slice(last) });
  return out;
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

/** "a = 2..9, n = 2|3|5" -> [{name:'a', values:[2..9]}, …] */
function parseParams(text, fail) {
  const params = [];
  for (const piece of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([A-Za-z])\s*=\s*(.+)$/.exec(piece);
    if (!m) { fail(`Can’t read parameter “${piece}”. Use: params: a = 2..9, n = 2|3|5`); continue; }
    const [, name, spec] = m;
    const range = /^(-?\d+)\s*\.\.\s*(-?\d+)$/.exec(spec.trim());
    let values;
    if (range) {
      const lo = Number(range[1]), hi = Number(range[2]);
      if (hi < lo || hi - lo > 1000) { fail(`Parameter ${name}: the range ${spec} isn’t usable.`); continue; }
      values = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    } else {
      values = spec.split('|').map((s) => Number(s.trim()));
      if (!values.length || values.some((v) => !Number.isFinite(v))) { fail(`Parameter ${name}: use a range like 2..9 or a list like 2|3|5.`); continue; }
    }
    params.push({ name, values });
  }
  return params;
}

/** "tol=0.01, domain=0..5, number" -> {tol, domain, kind} */
function parseAnswerOptions(text, fail) {
  const opts = {};
  for (const piece of (text ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const lower = piece.toLowerCase();
    if (lower === 'number' || lower === 'expr' || lower === 'antiderivative') { opts.kind = lower; continue; }
    const tol = /^tol\s*=\s*([\d.]+)(%?)$/.exec(lower);
    if (tol) { opts.tol = Number(tol[1]) / (tol[2] ? 100 : 1); continue; }
    const dom = /^domain\s*=\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)$/.exec(lower);
    if (dom && Number(dom[2]) > Number(dom[1])) { opts.domain = [Number(dom[1]), Number(dom[2])]; continue; }
    fail(`Unknown answer option “${piece}”. Options: tol=0.01, domain=0..5, number, expr, antiderivative.`);
  }
  return opts;
}

/** Pick each parameter's value for one seed (one student). */
export function drawParams(params, seed) {
  const rng = rngFrom(`params:${seed}`);
  const values = {};
  for (const p of params ?? []) values[p.name] = p.values[randInt(rng, 0, p.values.length - 1)];
  return values;
}

/**
 * Compile assignment source text.
 * @param {string} text
 * @returns {{meta: object, problems: object[], diagnostics: {line: number, message: string, level: 'error'|'warn'}[]}}
 */
export function compileSource(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const diagnostics = [];
  const report = (line, message, level = 'error') => diagnostics.push({ line, message, level });

  // Split into blocks on lines made of three or more dashes.
  const blocks = [];
  let current = { start: 1, lines: [] };
  lines.forEach((line, i) => {
    if (/^\s*-{3,}\s*$/.test(line)) {
      blocks.push(current);
      current = { start: i + 2, lines: [] };
    } else {
      current.lines.push(line);
    }
  });
  blocks.push(current);

  // Header.
  const meta = { title: 'Untitled assignment', course: '', id: '', due: '', attempts: 3, feedback: 'instant' };
  const header = blocks.shift();
  header.lines.forEach((raw, i) => {
    const line = raw.trim();
    const lineNo = header.start + i;
    if (!line || line.startsWith('#')) return;
    const m = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(line);
    if (!m || !HEADER_KEYS.has(m[1].toLowerCase())) {
      report(lineNo, `Header lines look like “title: …”. Known keys: ${[...HEADER_KEYS].join(', ')}.`);
      return;
    }
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'attempts') {
      const n = /^(unlimited|0)$/i.test(value) ? 0 : Number(value);
      if (!Number.isInteger(n) || n < 0) report(lineNo, 'attempts: must be a whole number, or “unlimited”.');
      else meta.attempts = n;
    } else if (key === 'feedback') {
      if (value !== 'instant' && value !== 'deferred') report(lineNo, 'feedback: must be “instant” or “deferred”.');
      else meta.feedback = value;
    } else if (key === 'due') {
      if (value && Number.isNaN(Date.parse(value))) report(lineNo, 'due: use a date like 2027-07-12.');
      else meta.due = value;
    } else if (key === 'id') {
      meta.id = slug(value);
    } else {
      meta[key] = value;
    }
  });
  if (!meta.id) meta.id = slug(`${meta.course} ${meta.title}`) || 'assignment';

  // Problems.
  const problems = [];
  for (const block of blocks) {
    if (block.lines.every((l) => !l.trim() || l.trim().startsWith('#'))) continue;
    const number = problems.length + 1;
    const problem = { id: `p${number}`, points: 1, params: [], parts: [] };
    let paragraph = [];
    let paragraphLine = 0;
    let seenContent = false;

    const flush = () => {
      if (paragraph.length) problem.parts.push({ kind: 'text', text: paragraph.join('\n'), line: paragraphLine });
      paragraph = [];
    };

    block.lines.forEach((raw, i) => {
      const line = raw.trim();
      const lineNo = block.start + i;
      const fail = (message, level) => report(lineNo, message, level);
      if (line.startsWith('#')) return;
      if (!line) { flush(); return; }

      const setting = !seenContent && SETTING_LINE.exec(line);
      if (setting) {
        if (setting[1].toLowerCase() === 'points') {
          const pts = Number(setting[2]);
          if (!Number.isFinite(pts) || pts < 0) fail('points: must be a number.');
          else problem.points = pts;
        } else {
          problem.params = parseParams(setting[2], fail);
        }
        return;
      }
      seenContent = true;

      const answer = ANSWER_LINE.exec(line);
      if (answer) {
        flush();
        const id = problem.id + FIELD_LETTERS[problem.parts.filter((p) => p.kind !== 'text').length];
        const opts = parseAnswerOptions(answer[1], fail);
        let label = '';
        let key = answer[2].trim();
        if (!key) { fail('This answer line has no answer after the colon.'); return; }
        try {
          const ast = parse(key);
          // "f'(x) = 3x^2" → label "f'(x)" shown before the field, key "3x^2".
          if (ast.t === 'rel' && ast.ops.length === 1 && ast.ops[0] === '=') {
            label = key.slice(0, ast.at[0]).trim();
            key = key.slice(ast.at[0] + 1).trim();
            if (key.startsWith('=')) key = key.slice(1).trim();
          }
        } catch (error) {
          if (!(error instanceof MathSyntaxError)) throw error;
          fail(`Answer: ${error.message}`);
          return;
        }
        problem.parts.push({ kind: 'answer', id, label, key, opts, line: lineNo });
        return;
      }

      const choice = CHOICE_LINE.exec(line);
      if (choice) {
        flush();
        const id = problem.id + FIELD_LETTERS[problem.parts.filter((p) => p.kind !== 'text').length];
        const raws = choice[1].split('|').map((s) => s.trim()).filter(Boolean);
        const correct = raws.findIndex((s) => s.startsWith('*'));
        const options = raws.map((s) => s.replace(/^\*\s*/, ''));
        if (options.length < 2) fail('choice: list at least two options separated by “|”.');
        else if (correct < 0) fail('choice: mark the correct option with a leading *.');
        else if (raws.filter((s) => s.startsWith('*')).length > 1) fail('choice: mark exactly one option with *.');
        else problem.parts.push({ kind: 'choice', id, options, correct, line: lineNo });
        return;
      }

      if (!paragraph.length) paragraphLine = lineNo;
      paragraph.push(line);
    });
    flush();

    validateProblem(problem, meta, report);
    problems.push(problem);
  }

  if (problems.length === 0) report(1, 'Add a problem: a line of three dashes, then the prompt and an “answer:” line.', 'warn');
  diagnostics.sort((a, b) => a.line - b.line);
  return { meta, problems, diagnostics };
}

function validateProblem(problem, meta, report) {
  const fields = problem.parts.filter((p) => p.kind !== 'text');
  const firstLine = problem.parts[0]?.line ?? 1;
  if (fields.length === 0) report(firstLine, `Problem ${problem.id.slice(1)} has no “answer:” or “choice:” line.`, 'warn');

  const paramNames = new Set(problem.params.map((p) => p.name));

  for (const part of problem.parts) {
    if (part.kind === 'text') {
      for (const seg of splitProse(part.text)) {
        if (seg.t === 'text') continue;
        try { parse(seg.s); } catch (error) {
          if (!(error instanceof MathSyntaxError)) throw error;
          report(part.line, `In $${seg.s}$: ${error.message}`);
        }
      }
      continue;
    }
    if (part.kind !== 'answer') continue;

    if (part.label) {
      try { parse(part.label); } catch (error) {
        if (!(error instanceof MathSyntaxError)) throw error;
        report(part.line, `In the label “${part.label}”: ${error.message}`);
      }
    }

    // Try the key with a few different parameter draws.
    const keyAst = parse(part.key);
    for (let trial = 0; trial < 4; trial++) {
      const values = drawParams(problem.params, `validate:${trial}`);
      const instance = substitute(keyAst, values);
      const seed = `${meta.id}:${part.id}`;
      const problemText = validateKey(instance, { ...part.opts, seed });
      if (problemText) { report(part.line, problemText); break; }
      if (checkAst(instance, instance, { ...part.opts, seed }).status !== 'correct') {
        report(part.line, 'This answer doesn’t check as correct against itself — it may be numerically unstable.', 'warn');
        break;
      }
    }

    // Variables the student may use: everything in the key except the
    // randomized parameters, which they see as numbers.
    const { vars } = describeKey(keyAst, part.opts.kind);
    part.vars = vars.filter((v) => !paramNames.has(v));
  }
}

/** Stable revision id: changes whenever anything that affects grading changes. */
export function revisionOf(model) {
  const essentials = {
    meta: model.meta,
    problems: model.problems.map((p) => ({
      id: p.id, points: p.points, params: p.params,
      parts: p.parts.map(({ line, ...rest }) => rest),
    })),
  };
  return hashHex(JSON.stringify(essentials)).slice(0, 10);
}

/**
 * Turn a compiled model into the package students open.
 *
 * The answer key lives in a separate `key` section so the host can seal it
 * before the file is written, or leave it out entirely (deferred feedback).
 *
 * @param {ReturnType<typeof compileSource>} model
 * @param {{withKey?: boolean}} [options] defaults to "only for instant feedback"
 */
export function toPackage(model, options = {}) {
  const withKey = options.withKey ?? model.meta.feedback === 'instant';
  const key = {};
  const problems = model.problems.map((p) => {
    const text = p.parts.filter((x) => x.kind === 'text').map((x) => x.text).join('\n');
    const mentions = (fn) => splitProse(text).some((seg) => {
      if (seg.t === 'text') return false;
      try { return usesFunction(parse(seg.s), new Set([fn])); } catch { return false; }
    });
    const context = { limit: mentions('lim'), series: mentions('sum') };

    return {
      id: p.id,
      points: p.points,
      params: p.params,
      parts: p.parts.map((part) => {
        if (part.kind === 'text') return { kind: 'text', text: part.text };
        if (part.kind === 'choice') {
          key[part.id] = { correct: part.correct };
          return { kind: 'choice', id: part.id, options: part.options };
        }
        const keyAst = parse(part.key);
        const info = describeKey(keyAst, part.opts.kind);
        key[part.id] = { key: part.key, ...part.opts };
        return {
          kind: 'answer',
          id: part.id,
          label: part.label,
          // Public hints drive the contextual keypad and input validation.
          // They describe the *shape* of the answer, never its value.
          hint: {
            vars: part.vars ?? [],
            antiderivative: info.antiderivative,
            vector: keyAst.t === 'vec' || keyAst.t === 'tuple' ? keyAst.items.length : 0,
            limit: context.limit,
            series: context.series || [...freeVariables(keyAst)].includes('n'),
          },
        };
      }),
    };
  });

  const pkg = {
    format: 'tangent-assignment',
    v: 1,
    id: model.meta.id,
    rev: revisionOf(model),
    meta: { ...model.meta },
    problems,
  };
  if (withKey) pkg.key = key;
  return pkg;
}
