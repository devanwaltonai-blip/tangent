// AST -> a fast numeric function.
//
// compile(ast) walks the tree once and returns nested closures, so evaluating
// at a sample point is a handful of function calls with no parsing, no eval()
// and no allocation beyond the result. Values are numbers, or arrays of numbers
// for vectors and points.

import { variableName, DISPLAY_OPERATORS } from './parse.js';

export class NotEvaluable extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotEvaluable';
  }
}

const isVec = Array.isArray;

// Lanczos approximation, used so that n! is defined between the integers too.
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7,
];

function gamma(z) {
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
  z -= 1;
  let x = LANCZOS[0];
  for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
}

function factorial(x) {
  if (isVec(x)) return NaN;
  if (Number.isInteger(x) && x >= 0 && x <= 170) {
    let r = 1;
    for (let i = 2; i <= x; i++) r *= i;
    return r;
  }
  return gamma(x + 1);
}

function add(a, b) {
  if (isVec(a) && isVec(b)) return a.length === b.length ? a.map((x, i) => x + b[i]) : NaN;
  if (isVec(a) || isVec(b)) return NaN;
  return a + b;
}

function sub(a, b) {
  if (isVec(a) && isVec(b)) return a.length === b.length ? a.map((x, i) => x - b[i]) : NaN;
  if (isVec(a) || isVec(b)) return NaN;
  return a - b;
}

function mul(a, b) {
  if (isVec(a) && isVec(b)) return NaN; // ambiguous: use dot() or cross()
  if (isVec(a)) return a.map((x) => x * b);
  if (isVec(b)) return b.map((x) => a * x);
  return a * b;
}

function div(a, b) {
  if (isVec(b)) return NaN;
  if (isVec(a)) return a.map((x) => x / b);
  return a / b;
}

function negate(a) {
  return isVec(a) ? a.map((x) => -x) : -a;
}

function norm(a) {
  if (!isVec(a)) return Math.abs(a);
  let s = 0;
  for (const x of a) s += x * x;
  return Math.sqrt(s);
}

/** If the exponent is a literal p/q with q odd, negative bases have a real root. */
function oddRational(node) {
  let sign = 1;
  while (node.t === 'neg') { sign = -sign; node = node.a; }
  if (node.t !== 'bin' || node.op !== '/') return null;
  const { a, b } = node;
  if (a.t !== 'num' || b.t !== 'num') return null;
  if (!Number.isInteger(a.v) || !Number.isInteger(b.v) || b.v % 2 === 0) return null;
  return { p: sign * a.v, q: b.v };
}

function realRoot(x, n) {
  if (x < 0 && Number.isInteger(n) && Math.abs(n % 2) === 1) return -Math.pow(-x, 1 / n);
  return Math.pow(x, 1 / n);
}

const FUNCTIONS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  sec: (x) => 1 / Math.cos(x), csc: (x) => 1 / Math.sin(x), cot: (x) => Math.cos(x) / Math.sin(x),
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
  ln: Math.log, log: Math.log10, exp: Math.exp,
  sqrt: Math.sqrt, cbrt: Math.cbrt,
};

function build(n) {
  switch (n.t) {
    case 'num': { const v = n.v; return () => v; }

    case 'const': {
      const v = n.name === 'pi' ? Math.PI : n.name === 'e' ? Math.E : Infinity;
      return () => v;
    }

    case 'dne': return () => NaN;

    case 'var': {
      const name = variableName(n);
      if (!name) throw new NotEvaluable('That subscript is too complicated to use in an answer.');
      return (env) => {
        const v = env[name];
        return v === undefined ? NaN : v;
      };
    }

    case 'neg': { const a = build(n.a); return (env) => negate(a(env)); }

    case 'fact': { const a = build(n.a); return (env) => factorial(a(env)); }

    case 'bin': {
      const a = build(n.a);
      const b = build(n.b);
      switch (n.op) {
        case '+': return (env) => add(a(env), b(env));
        case '-': return (env) => sub(a(env), b(env));
        case '*': return (env) => mul(a(env), b(env));
        case '/': return (env) => div(a(env), b(env));
        default: {
          const rational = oddRational(n.b);
          return (env) => {
            const x = a(env), y = b(env);
            if (isVec(x) || isVec(y)) return NaN;
            if (x < 0 && rational) {
              const r = Math.pow(-x, rational.p / rational.q);
              return rational.p % 2 === 0 ? r : -r;
            }
            return Math.pow(x, y);
          };
        }
      }
    }

    case 'vec': case 'tuple': {
      const items = n.items.map(build);
      return (env) => {
        const out = new Array(items.length);
        for (let i = 0; i < items.length; i++) {
          const v = items[i](env);
          out[i] = isVec(v) ? NaN : v;
        }
        return out;
      };
    }

    case 'call': {
      if (DISPLAY_OPERATORS.has(n.fn)) {
        const what = { int: 'an integral', lim: 'a limit', sum: 'a summation', deriv: 'a derivative', pderiv: 'a partial derivative', grad: 'a gradient' }[n.fn];
        throw new NotEvaluable(`Work it out first — an answer can’t contain ${what}.`);
      }
      const args = n.args.map(build);
      const [a, b] = args;
      switch (n.fn) {
        case 'abs': return (env) => norm(a(env));
        case 'root': return (env) => realRoot(b(env), a(env));
        case 'dot': return (env) => {
          const u = a(env), v = b(env);
          if (!isVec(u) || !isVec(v) || u.length !== v.length) return NaN;
          let s = 0;
          for (let i = 0; i < u.length; i++) s += u[i] * v[i];
          return s;
        };
        case 'cross': return (env) => {
          const u = a(env), v = b(env);
          if (!isVec(u) || !isVec(v) || u.length !== 3 || v.length !== 3) return NaN;
          return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        };
        case 'log': {
          if (n.base) {
            const base = build(n.base);
            return (env) => { const x = a(env); return isVec(x) ? NaN : Math.log(x) / Math.log(base(env)); };
          }
          return (env) => { const x = a(env); return isVec(x) ? NaN : Math.log10(x); };
        }
        default: {
          const f = FUNCTIONS[n.fn];
          if (!f) throw new NotEvaluable(`I don’t know the function “${n.fn}”.`);
          return (env) => { const x = a(env); return isVec(x) ? NaN : f(x); };
        }
      }
    }

    case 'rel':
      throw new NotEvaluable('Enter just the expression, without “=” or an inequality.');
    case 'prime':
      throw new NotEvaluable('Work it out first — an answer can’t contain a prime (′).');
    default:
      throw new NotEvaluable('That can’t be used in an answer.');
  }
}

/**
 * Compile an AST into a function of an environment {x: 1.5, y: -2}.
 * @param {object} ast
 * @returns {(env?: Record<string, number>) => number | number[]}
 * @throws {NotEvaluable}
 */
export function compile(ast) {
  const f = build(ast);
  return (env = {}) => f(env);
}

/** Is a value (number or vector) finite everywhere? */
export function isFiniteValue(v) {
  if (isVec(v)) return v.length > 0 && v.every(Number.isFinite);
  return Number.isFinite(v);
}
