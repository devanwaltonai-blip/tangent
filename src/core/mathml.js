// AST -> presentation MathML.
//
// Chromium renders MathML natively using the OpenType MATH table of the math
// font (STIX Two Math here), so there is no rendering library to ship, load or
// keep in memory: the browser engine *is* the typesetter.

import { GREEK, DISPLAY_OPERATORS } from './parse.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const TIMES = '<mo>&#x2062;</mo>';           // invisible times
const APPLY = '<mo>&#x2061;</mo>';           // function application
const THIN = '<mspace width="0.167em"></mspace>';
const BIG_OPERATORS = new Set(['int', 'lim', 'sum']);
const FUNCTION_LABEL = { arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan' };
const POWER_ON_NAME = new Set([
  'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'sinh', 'cosh', 'tanh', 'ln', 'log',
]);
const REL_SYMBOL = { '=': '=', '<': '&lt;', '>': '&gt;', '≤': '≤', '≥': '≥', '≠': '≠' };

const row = (inner) => `<mrow>${inner}</mrow>`;

/**
 * Delimiters around some content. They stretch only when the content is tall
 * (a fraction, an integral …). Around ordinary text they keep their natural
 * size; otherwise the engine picks a larger glyph variant for every f(x).
 */
function fence(inner, tall, open = '(', close = ')') {
  const fixed = tall ? '' : ' stretchy="false"';
  return `<mrow><mo fence="true" form="prefix"${fixed}>${open}</mo>${inner}<mo fence="true" form="postfix"${fixed}>${close}</mo></mrow>`;
}

const isAdditive = (n) => n.t === 'bin' && (n.op === '+' || n.op === '-');
const isBigOp = (n) => n.t === 'call' && BIG_OPERATORS.has(n.fn);
const isAtom = (n) => n.t === 'num' || n.t === 'var' || n.t === 'const';
const isLoose = (n) => isAdditive(n) || n.t === 'neg' || n.t === 'rel';

/** Is this taller than a line of text when typeset at the given script depth? */
function isTall(n, depth) {
  switch (n.t) {
    case 'bin':
      if (n.op === '/') return !(depth > 0 && isAtom(n.a) && isAtom(n.b));
      if (n.op === '^') return isTall(n.a, depth);
      return isTall(n.a, depth) || isTall(n.b, depth);
    case 'neg': case 'fact': case 'prime':
      return isTall(n.a, depth);
    case 'call':
      if (BIG_OPERATORS.has(n.fn) || n.fn === 'deriv' || n.fn === 'pderiv') return true;
      return n.args.some((a) => isTall(a, depth));
    case 'vec': case 'tuple': case 'rel':
      return n.items.some((a) => isTall(a, depth));
    default:
      return false;
  }
}

/** Render a node wrapped in delimiters sized to fit it. */
function fenced(n, depth, open, close) {
  return fence(render(n, depth), isTall(n, depth), open, close);
}

/** The node that would be printed first, used to decide on a visible multiplication dot. */
function leading(n) {
  for (;;) {
    if (n.t === 'bin' && n.op !== '/') n = n.a;
    else if (n.t === 'fact') n = n.a;
    else return n;
  }
}

function variable(n) {
  const base = `<mi>${esc(GREEK[n.name] ?? n.name)}</mi>`;
  return n.sub ? `<msub>${base}${render(n.sub, 1)}</msub>` : base;
}

function differential(v) {
  return `<mi>d</mi>${render(v, 0)}`;
}

function product(n, depth) {
  const { a, b } = n;
  const left = isAdditive(a) || a.t === 'rel' || isBigOp(a) ? fenced(a, depth) : render(a, depth);
  const selfDelimited = b.t === 'vec' || b.t === 'tuple';
  const wrapRight = isLoose(b) || (b.p && !selfDelimited);
  const right = wrapRight ? fenced(b, depth) : render(b, depth);

  const lead = leading(b);
  let joiner = TIMES;
  if (lead.t === 'num' && !wrapRight) joiner = '<mo>⋅</mo>';
  else if (lead.t === 'call' && !wrapRight && !['sqrt', 'cbrt', 'root', 'abs'].includes(lead.fn)) joiner = TIMES + THIN;
  return row(left + joiner + right);
}

function fraction(n, depth) {
  // In exponents and subscripts, simple fractions read better on one line: x^{1/2}.
  if (depth > 0 && isAtom(n.a) && isAtom(n.b)) {
    return row(`${render(n.a, depth)}<mo>/</mo>${render(n.b, depth)}`);
  }
  return `<mfrac>${render(n.a, depth)}${render(n.b, depth)}</mfrac>`;
}

function power(n, depth) {
  const { a, b } = n;
  const exponent = render(b, depth + 1);

  // sin(x)^2 is conventionally written sin²(x).
  if (a.t === 'call' && POWER_ON_NAME.has(a.fn) && !a.base) {
    const simple = (b.t === 'num' && Number.isInteger(b.v) && b.v > 0) || b.t === 'var';
    if (simple) return row(`<msup><mi>${a.fn}</mi>${exponent}</msup>${APPLY}${fenced(a.args[0], depth)}`);
  }

  const bare = isAtom(a) || a.t === 'vec' || a.t === 'tuple' || (a.t === 'call' && a.fn === 'abs');
  return `<msup>${bare ? render(a, depth) : fenced(a, depth)}${exponent}</msup>`;
}

function derivative(n, depth) {
  const [f, x, order] = n.args;
  const k = order ? render(order, depth + 1) : null;
  const d = k ? `<msup><mi>d</mi>${k}</msup>` : '<mi>d</mi>';
  const dx = k ? `<mi>d</mi><msup>${render(x, depth)}${k}</msup>` : differential(x);
  if (f.t === 'var') return `<mfrac>${row(d + render(f, depth))}${row(dx)}</mfrac>`;
  return row(`<mfrac>${d}${row(dx)}</mfrac>${fenced(f, depth)}`);
}

function partial(n, depth) {
  const [f, ...vars] = n.args;
  const del = '<mi mathvariant="normal">∂</mi>';
  const count = vars.length;
  const top = count > 1 ? `<msup>${del}<mn>${count}</mn></msup>` : del;

  // ∂²f/∂y∂x means "x first", so the denominator lists variables in reverse.
  const runs = [];
  for (const v of [...vars].reverse()) {
    const html = render(v, depth);
    const last = runs[runs.length - 1];
    if (last && last.html === html) last.n++;
    else runs.push({ html, n: 1 });
  }
  const bottom = runs
    .map((r) => (r.n > 1 ? `${del}<msup>${r.html}<mn>${r.n}</mn></msup>` : del + r.html))
    .join('');

  if (f.t === 'var') return `<mfrac>${row(top + render(f, depth))}${row(bottom)}</mfrac>`;
  return row(`<mfrac>${top}${row(bottom)}</mfrac>${fenced(f, depth)}`);
}

function bigOperand(n, depth) {
  return isAdditive(n) || n.t === 'rel' ? fenced(n, depth) : render(n, depth);
}

function call(n, depth) {
  const a = n.args;
  switch (n.fn) {
    case 'sqrt': return `<msqrt>${render(a[0], depth)}</msqrt>`;
    case 'cbrt': return `<mroot>${render(a[0], depth)}<mn>3</mn></mroot>`;
    case 'root': return `<mroot>${render(a[1], depth)}${render(a[0], depth + 2)}</mroot>`;
    case 'abs': return fenced(a[0], depth, '|', '|');
    case 'exp': return `<msup><mi>e</mi>${render(a[0], depth + 1)}</msup>`;
    case 'dot': return row(`${bigOperand(a[0], depth)}<mo>⋅</mo>${bigOperand(a[1], depth)}`);
    case 'cross': return row(`${bigOperand(a[0], depth)}<mo>×</mo>${bigOperand(a[1], depth)}`);
    case 'grad': return row(`<mo form="prefix" rspace="0">∇</mo>${isAtom(a[0]) ? render(a[0], depth) : fenced(a[0], depth)}`);

    case 'int': {
      const sign = a.length === 4
        ? `<msubsup><mo>∫</mo>${render(a[2], depth + 1)}${render(a[3], depth + 1)}</msubsup>`
        : '<mo>∫</mo>';
      return row(`${sign}${bigOperand(a[0], depth)}${THIN}${differential(a[1])}`);
    }
    case 'sum': {
      const from = row(`${render(a[1], depth + 1)}<mo>=</mo>${render(a[2], depth + 1)}`);
      return row(`<munderover><mo>∑</mo>${from}${render(a[3], depth + 1)}</munderover>${bigOperand(a[0], depth)}`);
    }
    case 'lim': {
      let target = render(a[2], depth + 1);
      if (a[3]) target = `<msup>${target}<mo>${a[3].v === '-' ? '−' : '+'}</mo></msup>`;
      const under = row(`${render(a[1], depth + 1)}<mo>→</mo>${target}`);
      return row(`<munder><mi>lim</mi>${under}</munder>${APPLY}${THIN}${bigOperand(a[0], depth)}`);
    }
    case 'deriv': return derivative(n, depth);
    case 'pderiv': return partial(n, depth);

    default: {
      const label = `<mi>${FUNCTION_LABEL[n.fn] ?? n.fn}</mi>`;
      const name = n.base ? `<msub>${label}${render(n.base, depth + 1)}</msub>` : label;
      return row(`${name}${APPLY}${fenced(a[0], depth)}`);
    }
  }
}

/**
 * Render one node as exactly one MathML element.
 * @param {object} n
 * @param {number} depth script nesting (0 = on the baseline)
 */
function render(n, depth) {
  switch (n.t) {
    case 'num': return `<mn>${esc(n.s)}</mn>`;
    case 'var': return variable(n);
    case 'const':
      if (n.name === 'pi') return '<mi>π</mi>';
      if (n.name === 'inf') return '<mi mathvariant="normal">∞</mi>';
      return '<mi>e</mi>';
    case 'dne': return '<mtext>DNE</mtext>';
    case 'sign': return `<mo>${n.v === '-' ? '−' : '+'}</mo>`;

    case 'neg':
      return row(`<mo form="prefix">−</mo>${isLoose(n.a) ? fenced(n.a, depth) : render(n.a, depth)}`);

    case 'bin': {
      if (n.op === '*') return product(n, depth);
      if (n.op === '/') return fraction(n, depth);
      if (n.op === '^') return power(n, depth);
      const wrapRight = n.b.t === 'neg' || n.b.t === 'rel' || (n.op === '-' && isAdditive(n.b));
      const left = n.a.t === 'rel' ? fenced(n.a, depth) : render(n.a, depth);
      const right = wrapRight ? fenced(n.b, depth) : render(n.b, depth);
      return row(`${left}<mo>${n.op === '-' ? '−' : '+'}</mo>${right}`);
    }

    case 'fact':
      return row(`${isAtom(n.a) ? render(n.a, depth) : fenced(n.a, depth)}<mo form="postfix">!</mo>`);

    case 'prime':
      return row(`${render(n.a, depth)}<mo form="postfix" lspace="0" rspace="0">${'′'.repeat(n.n)}</mo>`);

    case 'vec':
      return fence(n.items.map((x) => render(x, depth)).join('<mo>,</mo>'), isTall(n, depth), '⟨', '⟩');
    case 'tuple':
      return fence(n.items.map((x) => render(x, depth)).join('<mo>,</mo>'), isTall(n, depth));

    case 'rel': {
      let out = render(n.items[0], depth);
      n.ops.forEach((op, i) => { out += `<mo>${REL_SYMBOL[op] ?? esc(op)}</mo>${render(n.items[i + 1], depth)}`; });
      return row(out);
    }

    case 'call': return call(n, depth);
    default: return '<mtext>?</mtext>';
  }
}

/** MathML for the inside of a <math> element. */
export function mathInner(ast) {
  return ast ? render(ast, 0) : '';
}

/**
 * A complete <math> element as a string.
 * @param {object|null} ast
 * @param {{block?: boolean}} [options]
 */
export function toMathML(ast, { block = false } = {}) {
  const attrs = block ? ' display="block"' : ' displaystyle="true"';
  return `<math${attrs}>${mathInner(ast)}</math>`;
}

/** True when an expression is only meaningful as typeset notation. */
export function isDisplayOnly(name) {
  return DISPLAY_OPERATORS.has(name);
}
