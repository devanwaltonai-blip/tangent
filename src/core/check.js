// Answer checking by numeric sampling.
//
// Two expressions are treated as equal when they agree at several random points
// where the key is defined. This is the approach WeBWorK has used for decades:
// it needs no computer algebra system, accepts every algebraically equivalent
// form (x(x+1), x^2+x, x+x^2 …) and runs in microseconds.
//
// Results:
//   correct   – matches the key
//   incorrect – a real attempt that does not match
//   invalid   – could not be understood (typo, unknown variable, wrong shape);
//               callers should NOT count this against the student's attempts
//   empty     – nothing entered

import { parse, MathSyntaxError, freeVariables } from './parse.js';
import { compile, isFiniteValue, NotEvaluable } from './evaluate.js';
import { rngFrom, randInt } from './rng.js';

export const DEFAULT_DOMAIN = [-2, 2];
export const DEFAULT_NUMBER_TOLERANCE = 1e-3; // relative; accepts 3–4 significant figures
const FUNCTION_TOLERANCE = 1e-6;
const SAMPLES = 6;

/** Variables that conventionally stand for whole numbers (series, sequences). */
const INTEGER_VARIABLES = new Set(['n', 'k', 'm', 'i', 'j']);

const isVec = Array.isArray;

function close(s, k, tol) {
  if (isVec(k) || isVec(s)) {
    if (!isVec(k) || !isVec(s) || k.length !== s.length) return false;
    return k.every((x, i) => close(s[i], x, tol));
  }
  if (!Number.isFinite(s)) return false;
  return Math.abs(s - k) <= tol * Math.abs(k) + 1e-9;
}

function difference(s, k) {
  if (isVec(s) && isVec(k) && s.length === k.length) return s.map((x, i) => x - k[i]);
  if (isVec(s) || isVec(k)) return NaN;
  return s - k;
}

function magnitude(v) {
  return isVec(v) ? Math.max(...v.map(Math.abs)) : Math.abs(v);
}

/** What kind of thing is the key? */
export function describeKey(keyAst, kind = 'auto') {
  let special = null;
  if (keyAst.t === 'dne') special = 'dne';
  else if (keyAst.t === 'const' && keyAst.name === 'inf') special = 'inf';
  else if (keyAst.t === 'neg' && keyAst.a.t === 'const' && keyAst.a.name === 'inf') special = '-inf';

  const all = freeVariables(keyAst);
  const antiderivative = kind === 'antiderivative' || (kind === 'auto' && all.has('C'));
  const vars = [...all].filter((v) => !(antiderivative && v === 'C')).sort();
  return { special, antiderivative, vars };
}

/**
 * Draw sample points where the key is defined and finite.
 * @returns {{env: Record<string, number>, k: number|number[]}[]}
 */
export function samplePoints(keyFn, vars, { domain = DEFAULT_DOMAIN, seed = '', extra = {} } = {}) {
  const rng = rngFrom(`samples:${seed}`);
  const [lo, hi] = domain;
  const points = [];
  if (vars.length === 0) {
    const k = keyFn({ ...extra });
    return isFiniteValue(k) ? [{ env: { ...extra }, k }] : [];
  }
  for (let tries = 0; tries < 400 && points.length < SAMPLES; tries++) {
    const env = { ...extra };
    for (const v of vars) {
      env[v] = INTEGER_VARIABLES.has(v) ? randInt(rng, 1, 9) : lo + (hi - lo) * rng();
    }
    const k = keyFn(env);
    if (isFiniteValue(k)) points.push({ env, k });
  }
  return points;
}

function list(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const result = (status, message = '', extra = {}) => ({ status, message, ...extra });

/**
 * Check a typed answer against a key.
 *
 * @param {object} keyAst  parsed key, with any randomized parameters already substituted
 * @param {string} input   what the student typed
 * @param {{kind?: 'auto'|'expr'|'number'|'antiderivative', tol?: number, domain?: [number, number], seed?: string}} [options]
 * @returns {{status: 'correct'|'incorrect'|'invalid'|'empty', message: string, ast?: object, hint?: string}}
 */
export function checkAnswer(keyAst, input, options = {}) {
  let ast;
  try {
    ast = parse(input);
  } catch (error) {
    if (error instanceof MathSyntaxError) return result('invalid', error.message, { pos: error.pos });
    throw error;
  }
  if (!ast) return result('empty');
  return checkAst(keyAst, ast, options);
}

/** Same as checkAnswer, for an answer that is already parsed. */
export function checkAst(keyAst, ast, options = {}) {
  const { special, antiderivative, vars } = describeKey(keyAst, options.kind);

  // "Does not exist" is matched literally.
  if (special === 'dne') return ast.t === 'dne' ? result('correct', '', { ast }) : result('incorrect', '', { ast });
  if (ast.t === 'dne') return result('incorrect', '', { ast });

  let studentFn;
  try {
    studentFn = compile(ast);
  } catch (error) {
    if (error instanceof NotEvaluable) return result('invalid', error.message, { ast });
    throw error;
  }

  const allowed = new Set(vars);
  if (antiderivative) allowed.add('C');
  const unknown = [...freeVariables(ast)].filter((v) => !allowed.has(v));
  if (unknown.length) {
    const what = unknown.length === 1 ? `“${unknown[0]}”` : `“${unknown.join('”, “')}”`;
    const use = vars.length ? `Write your answer in terms of ${list(vars)}.` : 'Your answer should be a number.';
    return result('invalid', `${what} isn’t part of this problem. ${use}`, { ast });
  }

  // Infinite limits.
  if (special === 'inf' || special === '-inf') {
    const v = studentFn({});
    const want = special === 'inf' ? Infinity : -Infinity;
    return v === want ? result('correct', '', { ast }) : result('incorrect', '', { ast });
  }

  const keyFn = compile(keyAst);
  const C1 = 0.371, C2 = -1.913;
  const points = samplePoints(keyFn, vars, {
    domain: options.domain,
    seed: options.seed,
    extra: antiderivative ? { C: C1 } : {},
  });
  if (points.length === 0) {
    return result('invalid', 'This problem’s answer key can’t be evaluated. Please tell your instructor.', { ast });
  }

  // Shape: scalar vs. vector with n components.
  const first = studentFn(points[0].env);
  const keyLen = isVec(points[0].k) ? points[0].k.length : 0;
  const gotLen = isVec(first) ? first.length : 0;
  if (keyLen !== gotLen) {
    if (keyLen) return result('invalid', `Enter ${keyLen} components, like <${Array.from({ length: keyLen }, (_, i) => 'abc'[i] ?? '…').join(', ')}>.`, { ast });
    return result('invalid', 'Enter a single expression here, not a list.', { ast });
  }

  if (antiderivative) {
    // F is a valid antiderivative when F − key is the same constant at every
    // sample point. Then make sure the arbitrary constant is actually there.
    const constantOffset = (C) => {
      const diffs = points.map((p) => {
        const env = { ...p.env, C };
        return { d: difference(studentFn(env), keyFn(env)), scale: Math.max(1, magnitude(keyFn(env))) };
      });
      if (!diffs.every((x) => isFiniteValue(x.d))) return false;
      return diffs.every((x) => magnitude(difference(x.d, diffs[0].d)) <= FUNCTION_TOLERANCE * x.scale);
    };
    if (!constantOffset(C1) || !constantOffset(C2)) return result('incorrect', '', { ast });

    const p = points[0].env;
    const dependsOnC = magnitude(difference(studentFn({ ...p, C: C1 }), studentFn({ ...p, C: C2 }))) > 1e-9;
    if (!dependsOnC) {
      return result('incorrect', 'Almost — an indefinite integral needs its constant of integration, + C.', { ast, hint: 'constant' });
    }
    return result('correct', '', { ast });
  }

  const tol = options.tol ?? (vars.length === 0 ? DEFAULT_NUMBER_TOLERANCE : FUNCTION_TOLERANCE);
  for (const p of points) {
    if (!close(studentFn(p.env), p.k, tol)) return result('incorrect', '', { ast });
  }
  return result('correct', '', { ast });
}

/**
 * Can this key be checked at all? Used when an instructor writes a problem.
 * @returns {string|null} a problem description, or null when the key is fine
 */
export function validateKey(keyAst, options = {}) {
  const { special, antiderivative, vars } = describeKey(keyAst, options.kind);
  if (special) return null;
  let keyFn;
  try {
    keyFn = compile(keyAst);
  } catch (error) {
    if (error instanceof NotEvaluable) return 'The answer must be a finished expression (no ∫, lim, Σ, d/dx, “=” or primes).';
    throw error;
  }
  const points = samplePoints(keyFn, vars, {
    domain: options.domain,
    seed: options.seed,
    extra: antiderivative ? { C: 0.371 } : {},
  });
  const needed = vars.length === 0 ? 1 : SAMPLES;
  if (points.length < needed) {
    const [lo, hi] = options.domain ?? DEFAULT_DOMAIN;
    if (vars.length === 0) return 'The answer doesn’t evaluate to a number.';
    return `The answer is undefined on most of [${lo}, ${hi}]. Add a sampling domain, e.g. answer(domain=1..5): …`;
  }
  return null;
}
