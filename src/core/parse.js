// Linear math syntax -> AST.
//
// This is the "calculator style" syntax students already know from other
// homework systems: 3x^2 sin(x), sqrt(x+1), (x+1)/(x-1), <1, 2, 3>, |x|, n!.
// The same syntax is used by instructors inside $...$ in prompts, where a few
// display-only operators are available: int(), lim(), sum(), deriv(), pderiv().
//
// AST nodes are plain JSON-safe objects:
//   {t:'num', v, s}            number (s = original spelling)
//   {t:'var', name, sub?}      variable, optional subscript
//   {t:'const', name}          'pi' | 'e' | 'inf'
//   {t:'dne'}                  "does not exist"
//   {t:'neg', a}
//   {t:'bin', op, a, b, implicit?}   op in + - * / ^
//   {t:'call', fn, args, base?}      functions and display operators
//   {t:'fact', a}
//   {t:'vec', items} / {t:'tuple', items}
//   {t:'rel', items, ops, at}  a = b, a <= b <= c  (display only)
//   {t:'prime', a, n}          f', f''             (display only)
//   {t:'sign', v}              the +/- in lim(f, x, 0, +)
// Any node may carry p:true when the user wrapped it in parentheses.

export class MathSyntaxError extends Error {
  /**
   * @param {string} message
   * @param {number} pos        character offset of the problem
   * @param {boolean} incomplete true when the input simply ends too early
   */
  constructor(message, pos, incomplete = false) {
    super(message);
    this.name = 'MathSyntaxError';
    this.pos = pos;
    this.incomplete = incomplete;
  }
}

/** One-argument functions that may be written without parentheses: sin x, ln 2x. */
export const UNARY_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'sinh', 'cosh', 'tanh',
  'arcsin', 'arccos', 'arctan', 'ln', 'log', 'exp', 'sqrt', 'cbrt', 'abs',
]);

/** Operators that only exist for typesetting prompts; they cannot be evaluated. */
export const DISPLAY_OPERATORS = new Set(['int', 'lim', 'sum', 'deriv', 'pderiv', 'grad']);

const ALIASES = { asin: 'arcsin', acos: 'arccos', atan: 'arctan', infinity: 'inf' };
const INVERSE = { sin: 'arcsin', cos: 'arccos', tan: 'arctan' };

/** [min, max] argument counts. */
const ARITY = {
  root: [2, 2], dot: [2, 2], cross: [2, 2], grad: [1, 1],
  int: [2, 4], lim: [3, 4], sum: [4, 4], deriv: [2, 3], pderiv: [2, 6],
};

export const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ',
  lambda: 'λ', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ',
};
const GREEK_CHARS = Object.fromEntries(Object.entries(GREEK).map(([k, v]) => [v, k]));
GREEK_CHARS['ϕ'] = 'phi';
GREEK_CHARS['ϵ'] = 'epsilon';

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** Every multi-letter word the tokenizer recognises, longest first. */
const WORDS = (() => {
  const kinds = new Map();
  for (const f of UNARY_FUNCTIONS) kinds.set(f, 'fn');
  for (const f of Object.keys(ARITY)) kinds.set(f, 'fn');
  for (const f of ['asin', 'acos', 'atan']) kinds.set(f, 'fn');
  for (const g of Object.keys(GREEK)) kinds.set(g, 'var');
  for (const c of ['pi', 'e', 'inf', 'infinity']) kinds.set(c, 'const');
  kinds.set('DNE', 'dne');
  return [...kinds.entries()].sort((a, b) => b[0].length - a[0].length);
})();

const isDigit = (c) => c >= '0' && c <= '9';
const isLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

/**
 * Split a run of letters the way the tokenizer reads it: known words greedily,
 * everything else as single-letter variables. "xsinx" -> x, sin, x.
 * The structural editor uses the same split, so what it shows upright as a
 * function name is exactly what the parser will treat as one.
 * @returns {{text: string, kind: 'fn'|'var'|'const'|'dne', start: number}[]}
 */
export function splitLetters(run) {
  const out = [];
  let k = 0;
  while (k < run.length) {
    const hit = WORDS.find(([w]) => w.length <= run.length - k && run.startsWith(w, k));
    if (hit) { out.push({ text: hit[0], kind: hit[1], start: k }); k += hit[0].length; }
    else { out.push({ text: run[k], kind: 'var', start: k }); k++; }
  }
  return out;
}

function tokenize(src) {
  /** @type {{type:string, value:string, pos:number}[]} */
  const toks = [];
  const push = (type, value, pos) => toks.push({ type, value, pos });
  const n = src.length;
  let i = 0;

  while (i < n) {
    const ch = src[i];

    if (ch === ' ' || ch === '\t' || ch === ' ' || ch === '⁢' || ch === '⁡') { i++; continue; }

    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] ?? ''))) {
      let j = i;
      while (j < n && isDigit(src[j])) j++;
      if (src[j] === '.') { j++; while (j < n && isDigit(src[j])) j++; }
      push('num', src.slice(i, j), i);
      i = j;
      continue;
    }

    if (isLetter(ch)) {
      // A run of letters is split greedily into known words, then single-letter
      // variables: "xsinx" -> x, sin, x ; "arctanx" -> arctan, x.
      let j = i;
      while (j < n && isLetter(src[j])) j++;
      for (const word of splitLetters(src.slice(i, j))) push(word.kind, word.text, i + word.start);
      i = j;
      continue;
    }

    const two = src.slice(i, i + 2);
    if (two === '**') { push('^', '^', i); i += 2; continue; }
    if (two === '<=') { push('rel', '≤', i); i += 2; continue; }
    if (two === '>=') { push('rel', '≥', i); i += 2; continue; }
    if (two === '!=') { push('rel', '≠', i); i += 2; continue; }
    if (two === '==') { push('=', '=', i); i += 2; continue; }

    if (SUPERSCRIPTS.includes(ch)) {
      let j = i, digits = '';
      while (j < n && SUPERSCRIPTS.includes(src[j])) { digits += SUPERSCRIPTS.indexOf(src[j]); j++; }
      push('sup', digits, i);
      i = j;
      continue;
    }

    if (GREEK_CHARS[ch]) { push('var', GREEK_CHARS[ch], i); i++; continue; }

    switch (ch) {
      case '+': push('+', '+', i); break;
      case '-': case '−': case '–': push('-', '-', i); break;
      case '*': case '·': case '⋅': case '×': push('*', '*', i); break;
      case '/': case '÷': push('/', '/', i); break;
      case '^': push('^', '^', i); break;
      case '(': case '[': push('(', ch, i); break;
      case ')': case ']': push(')', ch, i); break;
      case ',': push(',', ',', i); break;
      case '|': push('|', '|', i); break;
      case '<': push('<', '<', i); break;
      case '>': push('>', '>', i); break;
      case '⟨': case '〈': push('vopen', '⟨', i); break;
      case '⟩': case '〉': push('vclose', '⟩', i); break;
      case '=': push('=', '=', i); break;
      case '≤': case '≥': case '≠': push('rel', ch, i); break;
      case '!': push('!', '!', i); break;
      case "'": case '’': case '′': push("'", "'", i); break;
      case '_': push('_', '_', i); break;
      case 'π': push('const', 'pi', i); break;
      case '∞': push('const', 'inf', i); break;
      case '√': push('fn', 'sqrt', i); break;
      default:
        throw new MathSyntaxError(`“${ch}” isn’t something I can read here.`, i);
    }
    i++;
  }
  push('eof', '', n);
  return toks;
}

class Parser {
  constructor(src) {
    this.toks = tokenize(src);
    this.i = 0;
    this.abs = 0; // depth of open |…| bars at the current paren level
  }

  peek() { return this.toks[this.i]; }
  next() { return this.toks[this.i++]; }
  is(type) { return this.toks[this.i].type === type; }
  eat(type) { return this.is(type) ? this.next() : null; }

  fail(message, tok = this.peek()) {
    throw new MathSyntaxError(message, tok.pos, tok.type === 'eof');
  }

  unexpected(tok = this.peek()) {
    if (tok.type === 'eof') this.fail('Keep going — the expression isn’t finished.', tok);
    this.fail(`Unexpected “${tok.value}”.`, tok);
  }

  /** Can this token begin a value? Decides implicit multiplication. */
  startsOperand(tok) {
    switch (tok.type) {
      case 'num': case 'var': case 'const': case 'fn': case 'dne': case '(': case 'vopen':
        return true;
      case '|':
        return this.abs === 0; // inside bars, a bare | closes them
      default:
        return false;
    }
  }

  relation() {
    const first = this.additive();
    const items = [first], ops = [], at = [];
    for (;;) {
      const tok = this.peek();
      let op = null;
      if (tok.type === '=' || tok.type === '<' || tok.type === '>') op = tok.type;
      else if (tok.type === 'rel') op = tok.value;
      if (!op) break;
      this.next();
      ops.push(op);
      at.push(tok.pos);
      items.push(this.additive());
    }
    return ops.length ? { t: 'rel', items, ops, at } : first;
  }

  additive() {
    let left = this.term();
    for (;;) {
      const tok = this.peek();
      if (tok.type !== '+' && tok.type !== '-') return left;
      this.next();
      left = { t: 'bin', op: tok.type, a: left, b: this.term() };
    }
  }

  term() {
    let left = this.unary();
    for (;;) {
      const tok = this.peek();
      if (tok.type === '*' || tok.type === '/') {
        this.next();
        left = { t: 'bin', op: tok.type, a: left, b: this.unary() };
      } else if (this.startsOperand(tok)) {
        left = { t: 'bin', op: '*', a: left, b: this.power(), implicit: true };
      } else {
        return left;
      }
    }
  }

  unary() {
    if (this.eat('-')) return { t: 'neg', a: this.unary() };
    if (this.eat('+')) return this.unary();
    return this.power();
  }

  power() {
    const base = this.postfix();
    if (!this.eat('^')) return base;
    return { t: 'bin', op: '^', a: base, b: this.exponent() };
  }

  exponent() {
    if (this.eat('-')) return { t: 'neg', a: this.exponent() };
    if (this.eat('+')) return this.exponent();
    return this.power(); // right associative: 2^3^4 = 2^(3^4)
  }

  postfix() {
    let node = this.primary();
    for (;;) {
      if (this.eat('!')) {
        node = { t: 'fact', a: node };
      } else if (this.is('sup')) {
        const s = this.next().value;
        node = { t: 'bin', op: '^', a: node, b: { t: 'num', v: Number(s), s } };
      } else {
        return node;
      }
    }
  }

  primary() {
    const tok = this.peek();
    switch (tok.type) {
      case 'num': this.next(); return { t: 'num', v: parseFloat(tok.value), s: tok.value };
      case 'const': this.next(); return { t: 'const', name: ALIASES[tok.value] ?? tok.value };
      case 'dne': this.next(); return { t: 'dne' };
      case 'var': this.next(); return this.variable(tok);
      case 'fn': this.next(); return this.call(tok);
      case '(': this.next(); return this.group();
      case 'vopen': case '<': this.next(); return this.vector();
      case '|': this.next(); return this.bars();
      default: return this.unexpected(tok);
    }
  }

  variable(tok) {
    let node = { t: 'var', name: tok.value };
    if (this.eat('_')) node.sub = this.subscript();
    let primes = 0;
    while (this.eat("'")) primes++;
    if (primes) node = { t: 'prime', a: node, n: primes };
    return node;
  }

  subscript() {
    const tok = this.peek();
    if (tok.type === 'num') { this.next(); return { t: 'num', v: parseFloat(tok.value), s: tok.value }; }
    if (tok.type === 'var') { this.next(); return { t: 'var', name: tok.value }; }
    if (tok.type === 'const') { this.next(); return { t: 'const', name: ALIASES[tok.value] ?? tok.value }; }
    if (tok.type === '(') { this.next(); return this.group(); }
    return this.unexpected(tok);
  }

  call(tok) {
    const fn = ALIASES[tok.value] ?? tok.value;
    const unary = UNARY_FUNCTIONS.has(fn);
    let base = null;
    let power = null;

    if (fn === 'log' && this.eat('_')) base = this.subscript();

    // sin^2 x, cos^n(x), sin^-1(x)
    if (unary && fn !== 'sqrt' && fn !== 'cbrt' && fn !== 'abs') {
      if (this.is('sup')) {
        const s = this.next().value;
        power = { t: 'num', v: Number(s), s };
      } else if (this.eat('^')) {
        power = this.functionPower();
      }
    }

    let args;
    if (this.eat('(')) {
      args = this.args();
    } else if (unary) {
      args = [this.bareArgument(tok)];
    } else {
      this.fail(`${tok.value} needs parentheses, like ${tok.value}(…).`);
    }

    const [min, max] = ARITY[fn] ?? [1, 1];
    if (args.length < min || args.length > max) {
      const want = min === max ? `${min}` : `${min} to ${max}`;
      throw new MathSyntaxError(`${tok.value}(…) takes ${want} argument${max === 1 ? '' : 's'}.`, tok.pos);
    }

    let node = { t: 'call', fn, args };
    if (base) node.base = base;
    if (power) {
      const minusOne = power.t === 'neg' && power.a.t === 'num' && power.a.v === 1;
      if (minusOne && INVERSE[fn]) node = { t: 'call', fn: INVERSE[fn], args };
      else node = { t: 'bin', op: '^', a: node, b: power };
    }
    return node;
  }

  functionPower() {
    if (this.eat('-')) return { t: 'neg', a: this.functionPower() };
    const tok = this.peek();
    if (tok.type === 'num') { this.next(); return { t: 'num', v: parseFloat(tok.value), s: tok.value }; }
    if (tok.type === 'var') { this.next(); return { t: 'var', name: tok.value }; }
    if (tok.type === '(') { this.next(); return this.group(); }
    return this.unexpected(tok);
  }

  /** The argument of "sin 2x": a run of juxtaposed factors, up to the next function. */
  bareArgument(fnTok) {
    if (this.is('eof')) this.fail(`${fnTok.value} of what?`);
    const negative = Boolean(this.eat('-'));
    if (!this.startsOperand(this.peek())) this.unexpected();
    let arg = this.power();
    for (;;) {
      const tok = this.peek();
      if (!this.startsOperand(tok) || tok.type === 'fn' || tok.type === '(' || tok.type === '|') break;
      arg = { t: 'bin', op: '*', a: arg, b: this.power(), implicit: true };
    }
    return negative ? { t: 'neg', a: arg } : arg;
  }

  /** Comma separated arguments; the opening "(" is already consumed. */
  args() {
    const savedAbs = this.abs;
    this.abs = 0;
    const list = [];
    if (this.is(')')) this.fail('There’s nothing inside these parentheses.');
    do {
      const tok = this.peek();
      const after = this.toks[this.i + 1];
      if ((tok.type === '+' || tok.type === '-') && after && (after.type === ')' || after.type === ',')) {
        this.next();
        list.push({ t: 'sign', v: tok.type });
      } else {
        list.push(this.relation());
      }
    } while (this.eat(','));
    this.close();
    this.abs = savedAbs;
    return list;
  }

  /** Parenthesised expression or tuple; the opening "(" is already consumed. */
  group() {
    const savedAbs = this.abs;
    this.abs = 0;
    if (this.is(')')) this.fail('There’s nothing inside these parentheses.');
    const items = [this.relation()];
    while (this.eat(',')) items.push(this.relation());
    this.close();
    this.abs = savedAbs;
    return items.length === 1 ? { ...items[0], p: true } : { t: 'tuple', items };
  }

  close() {
    if (this.eat(')')) return;
    if (this.is('eof')) this.fail('Missing a closing parenthesis.');
    this.unexpected();
  }

  /** <a, b, c>; the opening bracket is already consumed. */
  vector() {
    const savedAbs = this.abs;
    this.abs = 0;
    const items = [this.additive()];
    while (this.eat(',')) items.push(this.additive());
    if (!this.eat('>') && !this.eat('vclose')) {
      if (this.is('eof')) this.fail('Close the vector with “>”.');
      this.unexpected();
    }
    this.abs = savedAbs;
    return { t: 'vec', items };
  }

  /** |x|; the opening bar is already consumed. */
  bars() {
    this.abs++;
    const inner = this.additive();
    if (!this.eat('|')) {
      if (this.is('eof')) this.fail('Close the absolute value with “|”.');
      this.unexpected();
    }
    this.abs--;
    return { t: 'call', fn: 'abs', args: [inner] };
  }
}

/**
 * Parse linear math into an AST.
 * @param {string} src
 * @returns {object|null} null for blank input
 * @throws {MathSyntaxError}
 */
export function parse(src) {
  const parser = new Parser(String(src ?? ''));
  if (parser.is('eof')) return null;
  const node = parser.relation();
  if (!parser.is('eof')) parser.unexpected();
  return node;
}

/** Parse without throwing: {ast} or {error}. */
export function tryParse(src) {
  try {
    return { ast: parse(src), error: null };
  } catch (error) {
    if (error instanceof MathSyntaxError) return { ast: null, error };
    throw error;
  }
}

/** The evaluation name of a variable node, or null if its subscript is too complex. */
export function variableName(node) {
  if (!node.sub) return node.name;
  if (node.sub.t === 'num') return `${node.name}_${node.sub.s}`;
  if (node.sub.t === 'var' && !node.sub.sub) return `${node.name}_${node.sub.name}`;
  return null;
}

/** Visit every node, parents first. Subscripts are part of a name, so they are not visited. */
export function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  switch (node.t) {
    case 'neg': case 'fact': case 'prime': walk(node.a, visit); break;
    case 'bin': walk(node.a, visit); walk(node.b, visit); break;
    case 'call': node.args.forEach((a) => walk(a, visit)); if (node.base) walk(node.base, visit); break;
    case 'vec': case 'tuple': case 'rel': node.items.forEach((a) => walk(a, visit)); break;
    default: break;
  }
}

/** Names of the free variables in an expression (constants like pi and e excluded). */
export function freeVariables(ast) {
  const names = new Set();
  walk(ast, (node) => {
    if (node.t === 'var') {
      const name = variableName(node);
      if (name) names.add(name);
    }
  });
  return names;
}

/** Does the expression use any of these function names? */
export function usesFunction(ast, names) {
  let found = false;
  walk(ast, (node) => { if (node.t === 'call' && names.has(node.fn)) found = true; });
  return found;
}

/**
 * Replace variables by numbers: substitute(parse('a x^n'), {a: 3, n: 2}).
 * Used to instantiate a randomized problem for one student.
 */
export function substitute(node, values) {
  if (!node || typeof node !== 'object') return node;
  switch (node.t) {
    case 'var': {
      if (!node.sub && Object.hasOwn(values, node.name)) {
        const v = values[node.name];
        const num = { t: 'num', v: Math.abs(v), s: String(Math.abs(v)) };
        return v < 0 ? { t: 'neg', a: num, p: true } : num;
      }
      return node.sub ? { ...node, sub: substitute(node.sub, values) } : node;
    }
    case 'neg': case 'fact': case 'prime':
      return { ...node, a: substitute(node.a, values) };
    case 'bin':
      return { ...node, a: substitute(node.a, values), b: substitute(node.b, values) };
    case 'call': {
      const out = { ...node, args: node.args.map((a) => substitute(a, values)) };
      if (node.base) out.base = substitute(node.base, values);
      return out;
    }
    case 'vec': case 'tuple': case 'rel':
      return { ...node, items: node.items.map((a) => substitute(a, values)) };
    default:
      return node;
  }
}
