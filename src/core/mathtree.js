// The structural math editor's model: what is on the page while a student types.
//
// An expression is a ROW of nodes. A node is either a single symbol or a
// structure that owns rows of its own:
//
//   {k:'ch',   c}                       one symbol: digit, letter, + − · = , ! π θ ∞ …
//   {k:'frac', rows:[numerator, denominator]}
//   {k:'sup',  rows:[exponent]}         attaches to the node before it
//   {k:'sub',  rows:[subscript]}
//   {k:'sqrt', rows:[radicand]}
//   {k:'paren', rows:[body], open, close}   ( ), | |, ⟨ ⟩
//
// The caret is a position in a row. Typing "/" builds a fraction around what
// was just typed and moves the caret into the denominator; "^" moves into an
// exponent; Space or → steps back out. Nothing here touches the DOM, so every
// keystroke and every drag can be unit-tested.
//
// The model converts to and from the linear syntax the rest of the app speaks
// (toLinear / setContent), so storage, grading and export are unchanged.

import { parse, MathSyntaxError, splitLetters, GREEK } from './parse.js';

let sequence = 0;
const uid = () => ++sequence;

export const makeRow = (nodes = []) => ({ id: uid(), nodes, parent: null, auto: false });
const ch = (c) => ({ id: uid(), k: 'ch', c, parent: null });
const struct = (k, rows, extra = {}) => ({ id: uid(), k, rows, parent: null, ...extra });
const paren = (nodes, open = '(', close = ')') => struct('paren', [makeRow(nodes)], { open, close });

const GREEK_NAME = Object.fromEntries(Object.entries(GREEK).map(([name, c]) => [c, name]));
const SUPERSCRIPT_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** Typing these words turns them into a symbol or a structure. */
const WORD_SYMBOLS = { pi: 'π', inf: '∞', ...GREEK };
const AUTO_WORDS = ['sqrt', ...Object.keys(WORD_SYMBOLS)].sort((a, b) => b.length - a.length);

const isAsciiLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isDigitChar = (c) => (c >= '0' && c <= '9') || c === '.';
const isCh = (node, chars) => Boolean(node) && node.k === 'ch' && chars.includes(node.c);
const isLetterNode = (node) => Boolean(node) && node.k === 'ch' && isAsciiLetter(node.c);
const isDigitNode = (node) => Boolean(node) && node.k === 'ch' && isDigitChar(node.c);
const isScript = (node) => Boolean(node) && (node.k === 'sup' || node.k === 'sub');

/** Set parent pointers for a whole tree. Cheap: trees are a few dozen nodes. */
export function link(row, parent = null) {
  row.parent = parent;
  for (const node of row.nodes) {
    node.parent = row;
    if (node.rows) for (const r of node.rows) link(r, node);
  }
  return row;
}

const copyNode = (n) => (n.k === 'ch'
  ? { id: n.id, k: 'ch', c: n.c, parent: null }
  : { ...n, parent: null, rows: n.rows.map(copyRow) });
function copyRow(row) {
  return { id: row.id, auto: row.auto, parent: null, nodes: row.nodes.map(copyNode) };
}

/** Deep copy that keeps ids, so a node can be followed from one state to the next. */
export function cloneRow(row) {
  return link(copyRow(row));
}

export function walkRows(row, visit) {
  visit(row);
  for (const node of row.nodes) if (node.rows) for (const r of node.rows) walkRows(r, visit);
}

export function findRow(root, id) {
  let found = null;
  walkRows(root, (r) => { if (r.id === id) found = r; });
  return found;
}

export function findNode(root, id) {
  let found = null;
  walkRows(root, (r) => { for (const n of r.nodes) if (n.id === id) found = n; });
  return found;
}

// --- State -------------------------------------------------------------------

/** @returns {{root: object, caret: {row: object, i: number}, anchor: {row: object, i: number}|null}} */
export function createState(text = '') {
  const root = makeRow();
  const state = { root, caret: { row: root, i: 0 }, anchor: null };
  if (text) setContent(state, text);
  return state;
}

const place = (state, row, i) => { state.caret = { row, i }; return true; };

/** The selected range, or null. A selection always lies within one row. */
export function selection(state) {
  const { anchor, caret } = state;
  if (!anchor || anchor.row !== caret.row || anchor.i === caret.i) return null;
  return { row: caret.row, start: Math.min(anchor.i, caret.i), end: Math.max(anchor.i, caret.i) };
}

export function isEmpty(state) {
  return state.root.nodes.length === 0;
}

/** Is any box (an empty numerator, exponent, …) still unfilled? */
export function hasEmptySlot(state) {
  let empty = false;
  walkRows(state.root, (r) => { if (r !== state.root && r.nodes.length === 0) empty = true; });
  return empty;
}

function removeSelection(state) {
  const sel = selection(state);
  state.anchor = null;
  if (!sel) return null;
  const removed = sel.row.nodes.splice(sel.start, sel.end - sel.start);
  place(state, sel.row, sel.start);
  return removed;
}

function insert(state, nodes) {
  removeSelection(state);
  const { row, i } = state.caret;
  row.nodes.splice(i, 0, ...nodes);
  link(state.root);
  place(state, row, i + nodes.length);
}

// --- Typing ------------------------------------------------------------------

const BREAKERS = '+−·=,';

/** "/" — what was just typed becomes the numerator; the caret lands in the denominator. */
function makeFraction(state) {
  let numerator = removeSelection(state);
  const { row } = state.caret;
  if (!numerator) {
    let start = state.caret.i;
    while (start > 0 && !isCh(row.nodes[start - 1], BREAKERS)) start--;
    numerator = row.nodes.splice(start, state.caret.i - start);
    state.caret.i = start;
  }
  // (x+1)/ → the bar already groups, so the parentheses go.
  if (numerator.length === 1 && numerator[0].k === 'paren' && numerator[0].open === '(') {
    numerator = numerator[0].rows[0].nodes;
  }
  const node = struct('frac', [makeRow(numerator), makeRow()]);
  row.nodes.splice(state.caret.i, 0, node);
  link(state.root);
  return place(state, node.rows[numerator.length ? 1 : 0], 0);
}

/** "^" or "_" — move into a new (or the existing) exponent or subscript. */
function makeScript(state, kind) {
  const sel = selection(state);
  if (sel) { state.anchor = null; place(state, sel.row, sel.end); }
  // "2/(x-1)" then "^": the box that ")" just closed was standing in for the
  // parentheses, so the exponent belongs to (x-1), exactly as the same keys
  // read on paper, and not to the whole fraction.
  const closed = state.closed?.at === state.caret ? state.closed.row : null;
  state.closed = null;
  if (closed && kind === 'sup' && closed.nodes.length > 0) {
    if (closed.nodes.length > 1 || closed.nodes[0].k !== 'ch') {
      closed.nodes = [paren(closed.nodes)];
      link(state.root);
    }
    place(state, closed, closed.nodes.length);
  }
  const { row, i } = state.caret;
  const before = row.nodes[i - 1];
  const after = row.nodes[i];
  if (before?.k === kind) return place(state, before.rows[0], before.rows[0].nodes.length);
  if (after?.k === kind) return place(state, after.rows[0], 0);
  const node = struct(kind, [makeRow()]);
  row.nodes.splice(i, 0, node);
  link(state.root);
  return place(state, node.rows[0], 0);
}

function insertRoot(state) {
  const selected = removeSelection(state) ?? [];
  const node = struct('sqrt', [makeRow(selected)]);
  const { row, i } = state.caret;
  row.nodes.splice(i, 0, node);
  link(state.root);
  return place(state, node.rows[0], node.rows[0].nodes.length);
}

/** Step out of a structure to the right of it (or on to its next box). */
function leave(state, row) {
  const owner = row.parent;
  if (!owner) return false;
  const next = owner.rows[owner.rows.indexOf(row) + 1];
  if (next) return place(state, next, 0);
  const outer = owner.parent;
  return place(state, outer, outer.nodes.indexOf(owner) + 1);
}

function openParen(state, open, close) {
  const selected = removeSelection(state);
  const { row, i } = state.caret;
  // Typing "x^(", "sqrt(" or "…/(" the way one would on a calculator: the box
  // we are already in plays the role of the parentheses, so none are added.
  if (!selected && open === '(' && !row.auto && row.nodes.length === 0 && row.parent && row.parent.k !== 'paren') {
    row.auto = true;
    return true;
  }
  const node = paren(selected ?? [], open, close);
  row.nodes.splice(i, 0, node);
  link(state.root);
  return place(state, node.rows[0], node.rows[0].nodes.length);
}

function closeParen(state, close) {
  let row = state.caret.row;
  if (close === ')' && row.auto) {
    const owner = row.parent;
    const left = leave(state, row);
    // Out of a denominator or an exponent: remember which box, in case "^" is next.
    // (Any later move makes a new caret object, which is how this expires.)
    if ((owner.k === 'frac' || owner.k === 'sup') && state.caret.row === owner.parent) state.closed = { row, at: state.caret };
    return left;
  }
  for (; row.parent; row = row.parent.parent) {
    const owner = row.parent;
    if (owner.k === 'paren' && owner.close === close) {
      const outer = owner.parent;
      return place(state, outer, outer.nodes.indexOf(owner) + 1);
    }
  }
  return false;
}

function bars(state) {
  const { row, i } = state.caret;
  const owner = row.parent;
  const closing = !selection(state) && owner?.k === 'paren' && owner.open === '|' && row.nodes.length > 0 && i === row.nodes.length;
  if (closing) return leave(state, row);
  return openParen(state, '|', '|');
}

/** After a letter: "sqrt" becomes a radical, "pi" becomes π, "theta" becomes θ … */
function autoReplace(state) {
  const { row, i } = state.caret;
  let start = i;
  while (start > 0 && isLetterNode(row.nodes[start - 1])) start--;
  const run = row.nodes.slice(start, i).map((n) => n.c).join('');
  const word = AUTO_WORDS.find((w) => run.endsWith(w));
  if (!word) return;
  row.nodes.splice(i - word.length, word.length);
  place(state, row, i - word.length);
  if (word === 'sqrt') insertRoot(state);
  else insert(state, [ch(WORD_SYMBOLS[word])]);
}

const PLAIN = new Set([...'0123456789.,+=!′πθ∞', ...Object.values(GREEK)]);

/**
 * Handle one typed character. Returns true when it did something.
 */
export function typeChar(state, c) {
  if (c !== '^') state.closed = null; // only "^" straight after ")" reaches back into the box
  switch (c) {
    case ' ': return leave(state, state.caret.row);
    case '/': case '÷': return makeFraction(state);
    case '^': return makeScript(state, 'sup');
    case '_': return makeScript(state, 'sub');
    case '(': case '[': return openParen(state, '(', ')');
    case ')': case ']': return closeParen(state, ')');
    case '<': case '⟨': return openParen(state, '⟨', '⟩');
    case '>': case '⟩': return closeParen(state, '⟩');
    case '|': return bars(state);
    case '√': return insertRoot(state);
    case '-': case '–': case '−': insert(state, [ch('−')]); return true;
    case '*': case '×': case '⋅': case '·': insert(state, [ch('·')]); return true;
    case "'": case '’': insert(state, [ch('′')]); return true;
    default: break;
  }
  if (SUPERSCRIPT_DIGITS.includes(c)) {
    makeScript(state, 'sup');
    insert(state, [ch(String(SUPERSCRIPT_DIGITS.indexOf(c)))]);
    return leave(state, state.caret.row);
  }
  if (isAsciiLetter(c)) {
    insert(state, [ch(c)]);
    autoReplace(state);
    return true;
  }
  if (PLAIN.has(c)) { insert(state, [ch(c)]); return true; }
  return false;
}

export function typeText(state, text) {
  let any = false;
  for (const c of String(text)) any = typeChar(state, c) || any;
  return any;
}

// --- Deleting ----------------------------------------------------------------

const isBlank = (node) => node.rows.every((r) => r.nodes.length === 0);

export function backspace(state) {
  if (removeSelection(state)) { link(state.root); return true; }
  const { row, i } = state.caret;

  if (i > 0) {
    const before = row.nodes[i - 1];
    if (before.k === 'ch' || isBlank(before)) {
      row.nodes.splice(i - 1, 1);
      return place(state, row, i - 1);
    }
    // A filled structure is entered, not destroyed: keep backspacing to edit it.
    const last = before.rows[before.rows.length - 1];
    return place(state, last, last.nodes.length);
  }

  // At the start of a box: take the structure apart, keeping what is in it.
  const owner = row.parent;
  if (!owner) return false;
  const outer = owner.parent;
  const at = outer.nodes.indexOf(owner);
  row.auto = false;

  if (owner.k === 'frac' && row === owner.rows[1] && row.nodes.length > 0) {
    return place(state, owner.rows[0], owner.rows[0].nodes.length);
  }
  const before = owner.k === 'frac' && row === owner.rows[1] ? owner.rows[0].nodes : [];
  const spill = owner.rows.flatMap((r) => r.nodes);
  outer.nodes.splice(at, 1, ...spill);
  link(state.root);
  return place(state, outer, at + before.length);
}

export function deleteForward(state) {
  if (removeSelection(state)) { link(state.root); return true; }
  const { row, i } = state.caret;
  if (i >= row.nodes.length) return false;
  row.nodes.splice(i, 1);
  return true;
}

// --- Moving ------------------------------------------------------------------

function stepLeft(state) {
  const { row, i } = state.caret;
  if (i > 0) {
    const before = row.nodes[i - 1];
    if (before.k === 'ch') return place(state, row, i - 1);
    const last = before.rows[before.rows.length - 1];
    return place(state, last, last.nodes.length);
  }
  const owner = row.parent;
  if (!owner) return false;
  const previous = owner.rows[owner.rows.indexOf(row) - 1];
  if (previous) return place(state, previous, previous.nodes.length);
  return place(state, owner.parent, owner.parent.nodes.indexOf(owner));
}

function stepRight(state) {
  const { row, i } = state.caret;
  if (i < row.nodes.length) {
    const after = row.nodes[i];
    if (after.k === 'ch') return place(state, row, i + 1);
    return place(state, after.rows[0], 0);
  }
  return leave(state, row);
}

function stepVertical(state, dir) {
  const { row, i } = state.caret;
  const script = dir === 'up' ? 'sup' : 'sub';
  for (const node of [row.nodes[i], row.nodes[i - 1]]) {
    if (node?.k === script) return place(state, node.rows[0], node.rows[0].nodes.length);
  }
  for (let r = row; r.parent; r = r.parent.parent) {
    const owner = r.parent;
    if (owner.k === 'frac') {
      const index = owner.rows.indexOf(r);
      if (dir === 'up' && index === 1) return place(state, owner.rows[0], owner.rows[0].nodes.length);
      if (dir === 'down' && index === 0) return place(state, owner.rows[1], owner.rows[1].nodes.length);
    }
    if ((owner.k === 'sup' && dir === 'down') || (owner.k === 'sub' && dir === 'up')) {
      return place(state, owner.parent, owner.parent.nodes.indexOf(owner) + 1);
    }
  }
  for (const node of [row.nodes[i - 1], row.nodes[i]]) {
    if (node?.k === 'frac') {
      const target = node.rows[dir === 'up' ? 0 : 1];
      return place(state, target, target.nodes.length);
    }
  }
  return false;
}

function extend(state, dir) {
  if (!state.anchor) state.anchor = { ...state.caret };
  const { row, i } = state.caret;
  const inward = dir === 'left' ? i > 0 : i < row.nodes.length;
  if (inward) return place(state, row, i + (dir === 'left' ? -1 : 1));
  // At the edge of a box: grow the selection to take in the whole structure.
  const owner = row.parent;
  if (!owner) return false;
  const outer = owner.parent;
  const at = outer.nodes.indexOf(owner);
  state.anchor = { row: outer, i: dir === 'left' ? at + 1 : at };
  return place(state, outer, dir === 'left' ? at : at + 1);
}

/**
 * Move the caret. dir: left | right | up | down | home | end.
 * With `select`, left/right/home/end extend the selection instead.
 */
export function move(state, dir, select = false) {
  if (select && (dir === 'left' || dir === 'right')) return extend(state, dir);
  if (select && (dir === 'home' || dir === 'end')) {
    if (!state.anchor) state.anchor = { ...state.caret };
    return place(state, state.caret.row, dir === 'home' ? 0 : state.caret.row.nodes.length);
  }
  const sel = selection(state);
  state.anchor = null;
  switch (dir) {
    case 'left': return sel ? place(state, sel.row, sel.start) : stepLeft(state);
    case 'right': return sel ? place(state, sel.row, sel.end) : stepRight(state);
    case 'up': case 'down': return stepVertical(state, dir);
    case 'home': return place(state, state.caret.row, 0);
    case 'end': return place(state, state.caret.row, state.caret.row.nodes.length);
    default: return false;
  }
}

export function selectAll(state) {
  state.anchor = { row: state.root, i: 0 };
  return place(state, state.root, state.root.nodes.length);
}

/**
 * The smallest selection covering two positions (a mouse drag across boxes
 * selects whole structures, never half of one).
 */
export function selectBetween(state, a, b) {
  const chain = (pos) => {
    const out = [{ row: pos.row, lo: pos.i, hi: pos.i }];
    for (let r = pos.row; r.parent; r = r.parent.parent) {
      const outer = r.parent.parent;
      const at = outer.nodes.indexOf(r.parent);
      out.unshift({ row: outer, lo: at, hi: at + 1 });
    }
    return out;
  };
  const ca = chain(a), cb = chain(b);
  let depth = 0;
  while (depth + 1 < ca.length && depth + 1 < cb.length && ca[depth + 1].row === cb[depth + 1].row) depth++;
  const x = ca[depth], y = cb[depth];
  const start = Math.min(x.lo, y.lo), end = Math.max(x.hi, y.hi);
  const forward = y.lo >= x.lo;
  state.anchor = { row: x.row, i: forward ? start : end };
  return place(state, x.row, forward ? end : start);
}

// --- To linear syntax --------------------------------------------------------

const SIMPLE = /^(\d+\.?\d*|\.\d+|[A-Za-z])$/;
const SIMPLE_NAMES = new Set(['pi', 'inf', ...Object.keys(GREEK)]);

/** A box's contents, in parentheses unless it is a single number, letter or symbol. */
function wrapped(row) {
  const text = toLinear(row);
  return SIMPLE.test(text) || SIMPLE_NAMES.has(text) ? text : `(${text})`;
}

/** For each node index, does a function name (sin, ln, …) start or end there? */
function functionWords(nodes) {
  const starts = new Set(), ends = new Set(), upright = new Set();
  for (let i = 0; i < nodes.length;) {
    if (!isLetterNode(nodes[i])) { i++; continue; }
    let j = i;
    while (j < nodes.length && isLetterNode(nodes[j])) j++;
    const run = nodes.slice(i, j).map((n) => n.c).join('');
    for (const word of splitLetters(run)) {
      if (word.text.length > 1 && (word.kind === 'fn' || word.kind === 'dne')) {
        starts.add(i + word.start);
        ends.add(i + word.start + word.text.length - 1);
        for (let k = 0; k < word.text.length; k++) upright.add(i + word.start + k);
      }
    }
    i = j;
  }
  return { starts, ends, upright };
}

/** The row as linear syntax: what gets stored, graded and printed as "typed". */
export function toLinear(row) {
  const { nodes } = row;
  const { starts } = functionWords(nodes);
  let out = '';
  const spaceAfterWord = () => (/[A-Za-z0-9)]$/.test(out) ? ' ' : '');

  nodes.forEach((node, i) => {
    if (node.k === 'frac') {
      const text = `${wrapped(node.rows[0])}/${wrapped(node.rows[1])}`;
      out += nodes.length === 1 ? text : `(${text})`;
      return;
    }
    if (isScript(node)) {
      const text = wrapped(node.rows[0]);
      // x² followed by 3 must not read back as x^23.
      const fuses = /\d$/.test(text) && isDigitNode(nodes[i + 1]);
      out += `${node.k === 'sup' ? '^' : '_'}${text}${fuses ? ' ' : ''}`;
      return;
    }
    if (node.k === 'sqrt') { out += `${spaceAfterWord()}sqrt(${toLinear(node.rows[0])})`; return; }
    if (node.k === 'paren') {
      const inner = toLinear(node.rows[0]);
      if (node.open === '|') out += `${spaceAfterWord()}abs(${inner})`;
      else if (node.open === '⟨') out += `<${inner}>`;
      else out += `(${inner})`;
      return;
    }

    const { c } = node;
    if (c === '+' || c === '−') {
      const binary = i > 0 && !isCh(nodes[i - 1], '+−·=,');
      const sign = c === '−' ? '-' : '+';
      out += binary ? ` ${sign} ` : sign;
    } else if (c === '·') out += '*';
    else if (c === ',') out += ', ';
    else if (c === '=') out += ' = ';
    else if (c === '′') out += "'";
    else if (c === 'π' || c === '∞' || GREEK_NAME[c]) {
      const name = c === 'π' ? 'pi' : c === '∞' ? 'inf' : GREEK_NAME[c];
      out += `${/[A-Za-z]$/.test(out) ? ' ' : ''}${name}${isLetterNode(nodes[i + 1]) ? ' ' : ''}`;
    } else if (isAsciiLetter(c)) {
      out += (starts.has(i) ? spaceAfterWord() : '') + c;
    } else out += c;
  });
  return out;
}

export function selectionToLinear(state) {
  const sel = selection(state);
  if (!sel) return toLinear(state.root);
  return toLinear({ nodes: sel.row.nodes.slice(sel.start, sel.end) });
}

// --- From linear syntax ------------------------------------------------------

const POWER_ON_NAME = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'sinh', 'cosh', 'tanh', 'ln', 'log']);
const isAdditive = (n) => n.t === 'bin' && (n.op === '+' || n.op === '-');
const isLoose = (n) => isAdditive(n) || n.t === 'neg' || n.t === 'rel';
const isAtom = (n) => n.t === 'num' || n.t === 'var' || n.t === 'const';
const letters = (text) => [...text].map(ch);

function leadingNode(n) {
  for (;;) {
    if (n.t === 'bin' && n.op !== '/') n = n.a;
    else if (n.t === 'fact') n = n.a;
    else return n;
  }
}

function joinItems(items) {
  return items.flatMap((item, i) => (i ? [ch(','), ...build(item)] : build(item)));
}

/** Would writing these two letter runs side by side read as different words? */
function wouldMerge(left, right) {
  let a = '';
  for (let i = left.length - 1; i >= 0 && isLetterNode(left[i]); i--) a = left[i].c + a;
  let b = '';
  for (let i = 0; i < right.length && isLetterNode(right[i]); i++) b += right[i].c;
  if (!a || !b) return false;
  const apart = [...splitLetters(a), ...splitLetters(b)].map((w) => w.text).join(' ');
  return splitLetters(a + b).map((w) => w.text).join(' ') !== apart;
}

function build(n) {
  switch (n.t) {
    case 'num': return letters(n.s);
    case 'var': {
      const out = [ch(GREEK[n.name] ?? n.name)];
      if (n.sub) out.push(struct('sub', [makeRow(build(n.sub))]));
      return out;
    }
    case 'const': return [ch(n.name === 'pi' ? 'π' : n.name === 'inf' ? '∞' : 'e')];
    case 'dne': return letters('DNE');
    case 'sign': return [ch(n.v === '-' ? '−' : '+')];
    case 'neg': return [ch('−'), ...(isLoose(n.a) ? [paren(build(n.a))] : build(n.a))];
    case 'fact': return [...(isAtom(n.a) ? build(n.a) : [paren(build(n.a))]), ch('!')];
    case 'prime': return [...build(n.a), ...letters('′'.repeat(n.n))];
    case 'vec': return [paren(joinItems(n.items), '⟨', '⟩')];
    case 'tuple': return [paren(joinItems(n.items))];
    case 'rel': {
      const out = build(n.items[0]);
      n.ops.forEach((op, i) => out.push(ch(op), ...build(n.items[i + 1])));
      return out;
    }

    case 'bin': {
      const { a, b } = n;
      if (n.op === '/') return [struct('frac', [makeRow(build(a)), makeRow(build(b))])];
      if (n.op === '^') {
        const exponent = struct('sup', [makeRow(build(b))]);
        if (a.t === 'call' && POWER_ON_NAME.has(a.fn) && !a.base) {
          const simple = (b.t === 'num' && Number.isInteger(b.v) && b.v > 0) || b.t === 'var';
          if (simple) return [...letters(a.fn), exponent, paren(build(a.args[0]))];
        }
        const bare = isAtom(a) || a.t === 'vec' || a.t === 'tuple' || (a.t === 'call' && a.fn === 'abs');
        return [...(bare ? build(a) : [paren(build(a))]), exponent];
      }
      if (n.op === '*') {
        const left = isAdditive(a) || a.t === 'rel' ? [paren(build(a))] : build(a);
        const selfDelimited = b.t === 'vec' || b.t === 'tuple';
        const wrap = isLoose(b) || (b.p && !selfDelimited);
        const right = wrap ? [paren(build(b))] : build(b);
        const dot = !wrap && (leadingNode(b).t === 'num' || wouldMerge(left, right));
        return [...left, ...(dot ? [ch('·')] : []), ...right];
      }
      const wrapRight = b.t === 'neg' || b.t === 'rel' || (n.op === '-' && isAdditive(b));
      return [
        ...(a.t === 'rel' ? [paren(build(a))] : build(a)),
        ch(n.op === '-' ? '−' : '+'),
        ...(wrapRight ? [paren(build(b))] : build(b)),
      ];
    }

    case 'call': {
      if (n.fn === 'sqrt') return [struct('sqrt', [makeRow(build(n.args[0]))])];
      if (n.fn === 'abs') return [paren(build(n.args[0]), '|', '|')];
      const out = letters(n.fn);
      if (n.base) out.push(struct('sub', [makeRow(build(n.base))]));
      out.push(paren(joinItems(n.args)));
      return out;
    }
    default: return [];
  }
}

/** Nodes for a piece of linear syntax, or null when it does not parse. */
export function nodesFromLinear(text) {
  try {
    const ast = parse(text);
    return ast ? build(ast) : [];
  } catch (error) {
    if (error instanceof MathSyntaxError) return null;
    throw error;
  }
}

/** Replace everything with the given linear text. */
export function setContent(state, text) {
  state.root.nodes = [];
  state.root.auto = false;
  state.anchor = null;
  place(state, state.root, 0);
  const nodes = nodesFromLinear(text);
  if (nodes) insert(state, nodes);
  else typeText(state, text); // unfinished input: replay it as keystrokes
  link(state.root);
  return state;
}

/** Paste: linear text becomes structure when it parses, keystrokes otherwise. */
export function pasteText(state, text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  const nodes = nodesFromLinear(clean);
  if (nodes) insert(state, nodes);
  else typeText(state, clean);
  return true;
}

// --- Typesetting -------------------------------------------------------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const THIN = '<mspace width="0.167em"></mspace>';
// An invisible strut gives every row the same ascent and depth, so a caret can
// be measured even in an empty box and lines don't jump as letters change.
const STRUT = '<mspace class="mq-strut" width="0" height="0.72em" depth="0.2em"></mspace>';

function rowIsTall(row) {
  return row.nodes.some((n) => n.k === 'frac' || ((n.k === 'paren' || n.k === 'sqrt') && rowIsTall(n.rows[0])));
}

function renderNode(node, i, nodes, words, marks) {
  const cls = marks?.get(node.id);
  const tag = `data-n="${node.id}"${cls ? ` class="${cls}"` : ''}`;
  switch (node.k) {
    case 'frac': return `<mfrac ${tag}>${renderRow(node.rows[0], marks)}${renderRow(node.rows[1], marks)}</mfrac>`;
    case 'sqrt': return `<msqrt ${tag}>${renderRow(node.rows[0], marks)}</msqrt>`;
    case 'paren': {
      const fixed = rowIsTall(node.rows[0]) ? '' : ' stretchy="false"';
      return `<mrow ${tag}><mo fence="true" form="prefix"${fixed}>${node.open}</mo>${renderRow(node.rows[0], marks)}<mo fence="true" form="postfix"${fixed}>${node.close}</mo></mrow>`;
    }
    default: break;
  }
  const { c } = node;
  if (isDigitChar(c)) return `<mn ${tag}>${c}</mn>`;
  if (isAsciiLetter(c)) {
    if (!words.upright.has(i)) return `<mi ${tag}>${c}</mi>`;
    const before = words.starts.has(i) && i > 0 && !isCh(nodes[i - 1], '+−·=,') ? THIN : '';
    const after = words.ends.has(i) && nodes[i + 1] && nodes[i + 1].k !== 'paren' && !isScript(nodes[i + 1]) ? THIN : '';
    return `${before}<mi ${tag} mathvariant="normal">${c}</mi>${after}`;
  }
  if (c === '+' || c === '−') {
    const prefix = i === 0 || isCh(nodes[i - 1], '+−·=,');
    return `<mo ${tag}${prefix ? ' form="prefix"' : ''}>${c}</mo>`;
  }
  if (c === '·') return `<mo ${tag}>⋅</mo>`;
  if (c === '!') return `<mo ${tag} form="postfix">!</mo>`;
  if (c === '′') return `<mo ${tag} form="postfix" lspace="0" rspace="0">′</mo>`;
  if (c === ',' || c === '=' || c === '<' || c === '>' || c === '≤' || c === '≥' || c === '≠') return `<mo ${tag}>${esc(c)}</mo>`;
  if (c === '∞') return `<mi ${tag} mathvariant="normal">∞</mi>`;
  return `<mi ${tag}>${esc(c)}</mi>`;
}

function renderRow(row, marks) {
  const { nodes } = row;
  if (nodes.length === 0) {
    return `<mrow data-r="${row.id}">${STRUT}<mspace class="mq-slot" width="0.62em" height="0.72em" depth="0.12em"></mspace></mrow>`;
  }
  const words = functionWords(nodes);
  let out = '';
  for (let i = 0; i < nodes.length;) {
    // A base followed by its exponents and subscripts.
    let piece = isScript(nodes[i]) ? '<mrow></mrow>' : renderNode(nodes[i], i, nodes, words, marks);
    let j = isScript(nodes[i]) ? i : i + 1;
    while (isScript(nodes[j])) {
      const script = nodes[j];
      const cls = marks?.get(script.id);
      const tag = script.k === 'sup' ? 'msup' : 'msub';
      piece = `<${tag}${cls ? ` class="${cls}"` : ''}>${piece}${renderRow(script.rows[0], marks)}</${tag}>`;
      j++;
    }
    out += piece;
    i = j;
  }
  return `<mrow data-r="${row.id}">${STRUT}${out}</mrow>`;
}

/**
 * MathML for the editor. Every node carries data-n (its id) and every row
 * data-r, which is how the view finds where the caret and the pointer are.
 * @param {object} root
 * @param {Map<number, string>} [marks] CSS classes to put on particular nodes
 */
export function treeToMathML(root, marks) {
  return `<math displaystyle="true">${renderRow(root, marks)}</math>`;
}

// --- Grasping: units, landing places, candidate states ------------------------
//
// Dragging follows the "declarative dragging" idea: when a piece is picked up we
// compute every state it could be dropped into; the view then shows whichever
// candidate lands the piece nearest the pointer. Nothing is scripted per drag.

/**
 * Break a row into the pieces a hand would pick up:
 *   op      + or −
 *   sep     , or =
 *   dot     an explicit ·
 *   factor  a number, a variable, a function with its argument, a fraction … with
 *           any exponents, subscripts, primes or ! that belong to it
 */
export function unitsOf(row) {
  const { nodes } = row;
  const { starts, ends } = functionWords(nodes);
  const units = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    const start = i;
    if (isCh(node, '+−')) { units.push({ type: 'op', start, end: ++i }); continue; }
    if (isCh(node, ',=')) { units.push({ type: 'sep', start, end: ++i }); continue; }
    if (isCh(node, '·')) { units.push({ type: 'dot', start, end: ++i }); continue; }

    let isFunction = false;
    if (isDigitNode(node)) {
      while (isDigitNode(nodes[i])) i++;
    } else if (starts.has(i)) {
      isFunction = true;
      while (!ends.has(i)) i++;
      i++;
    } else {
      i++;
    }
    const trailing = () => { while (isScript(nodes[i]) || isCh(nodes[i], '!′')) i++; };
    trailing();
    if (isFunction && nodes[i]?.k === 'paren') { i++; trailing(); }
    units.push({ type: 'factor', start, end: i });
  }
  return units;
}

/**
 * What gets picked up when the pointer goes down on a node: a factor, or — when
 * it is an operator, or the only factor of its term — the whole signed term.
 * @returns {{row: object, start: number, end: number, kind: 'factor'|'term'}|null}
 */
export function grabUnit(root, nodeId) {
  let row = null;
  let index = -1;
  walkRows(root, (r) => {
    const at = r.nodes.findIndex((n) => n.id === nodeId);
    if (at >= 0) { row = r; index = at; }
  });
  if (!row) return null;

  const units = unitsOf(row);
  const k = units.findIndex((u) => index >= u.start && index < u.end);
  const unit = units[k];
  if (!unit || unit.type === 'sep' || unit.type === 'dot') return null;

  // The term this unit belongs to: from its sign up to the next sign or separator.
  let first = k;
  if (unit.type !== 'op') {
    while (first > 0 && units[first - 1].type !== 'op' && units[first - 1].type !== 'sep') first--;
    if (first > 0 && units[first - 1].type === 'op') first--;
  }
  let last = k + 1;
  while (last < units.length && units[last].type !== 'op' && units[last].type !== 'sep') last++;
  const term = units.slice(first, last);
  const factors = term.filter((u) => u.type === 'factor');
  if (factors.length === 0) return null;

  if (unit.type === 'op' || factors.length === 1) {
    return { row, start: term[0].start, end: term[term.length - 1].end, kind: 'term' };
  }
  return { row, start: unit.start, end: unit.end, kind: 'factor' };
}

function landingPlaces(row, kind) {
  const units = unitsOf(row);
  const places = new Set([row.nodes.length]);
  if (kind === 'factor') {
    for (const u of units) places.add(u.start);
  } else {
    places.add(0);
    for (const u of units) {
      if (u.type === 'op') places.add(u.start);
      if (u.type === 'sep') { places.add(u.start); places.add(u.end); }
    }
  }
  return [...places].sort((a, b) => a - b);
}

const signature = (row) => row.nodes
  .map((n) => (n.k === 'ch' ? n.c : `${n.k}${n.open ?? ''}[${n.rows.map(signature).join('|')}]`))
  .join(' ');

/** Move the unit (in a copy of the tree) to position `at` of the row `destId`. */
function moveUnit(root, unit, destId, at) {
  const copy = cloneRow(root);
  const source = findRow(copy, unit.row.id);
  const dest = findRow(copy, destId);
  const ids = unit.row.nodes.slice(unit.start, unit.end).map((n) => n.id);

  // A marker holds the landing place while the tree changes around it.
  const marker = { id: -1, k: 'ch', c: '\u0000', parent: null };
  dest.nodes.splice(at, 0, marker);
  const from = source.nodes.findIndex((n) => n.id === ids[0]);
  const moved = source.nodes.splice(from, ids.length);
  const real = (i, step) => {
    let node = source.nodes[i];
    if (node === marker) node = source.nodes[i + step];
    return node;
  };

  // Tidy the place it left.
  if (unit.kind === 'factor') {
    if (isCh(real(from - 1, -1), '·')) source.nodes.splice(source.nodes.indexOf(real(from - 1, -1)), 1);
    else if (isCh(real(from, 1), '·')) source.nodes.splice(source.nodes.indexOf(real(from, 1)), 1);
  } else {
    const next = real(from, 1);
    const previous = real(from - 1, -1);
    if (isCh(next, '+') && (!previous || isCh(previous, ',='))) source.nodes.splice(source.nodes.indexOf(next), 1);
  }

  // Fit it into the place it lands.
  const p = dest.nodes.indexOf(marker);
  const left = dest.nodes[p - 1];
  const right = dest.nodes[p + 1];
  const pieces = [...moved];
  if (unit.kind === 'factor') {
    if (isDigitNode(left) && isDigitNode(pieces[0])) pieces.unshift(ch('·'));
    if (isDigitNode(right) && isDigitNode(pieces[pieces.length - 1])) pieces.push(ch('·'));
  } else {
    const atStart = !left || isCh(left, ',=');
    const signed = isCh(pieces[0], '+−');
    if (atStart) {
      if (isCh(pieces[0], '+')) pieces.shift();
      if (right && !isCh(right, '+−,=')) pieces.push(ch('+'));
    } else if (!signed) {
      pieces.unshift(ch('+'));
    }
  }
  dest.nodes.splice(p, 1, ...pieces);
  link(copy);

  // A "+" may have been dropped or added on the way; report what actually moved.
  const kept = moved.filter((n) => pieces.includes(n)).map((n) => n.id);
  const lastId = kept[kept.length - 1];
  const i = dest.nodes.findIndex((n) => n.id === lastId);
  return { root: copy, ids: kept, caret: { rowId: dest.id, i: i + 1 } };
}

/**
 * Every distinct state the grabbed unit could be dropped into, the current one
 * included (flagged `same`).
 * @returns {{root: object, ids: number[], caret: {rowId: number, i: number}, same: boolean}[]}
 */
export function moveCandidates(root, unit) {
  const inside = new Set();
  for (const node of unit.row.nodes.slice(unit.start, unit.end)) {
    if (node.rows) for (const r of node.rows) walkRows(r, (x) => inside.add(x.id));
  }
  const original = signature(root);
  const seen = new Set();
  const out = [];
  walkRows(root, (row) => {
    if (inside.has(row.id)) return;
    for (const at of landingPlaces(row, unit.kind)) {
      if (row === unit.row && at > unit.start && at < unit.end) continue;
      const candidate = moveUnit(root, unit, row.id, at);
      const key = signature(candidate.root);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...candidate, same: key === original });
    }
  });
  if (!out.some((c) => c.same)) {
    out.push({ ...moveUnit(root, unit, unit.row.id, unit.start), same: true });
  }
  return out;
}
