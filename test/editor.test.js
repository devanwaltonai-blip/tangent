import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createState, typeText, typeChar, backspace, deleteForward, move, selectAll, selectBetween, selection,
  toLinear, selectionToLinear, setContent, pasteText, hasEmptySlot, isEmpty, treeToMathML,
  unitsOf, grabUnit, moveCandidates, findNode,
} from '../src/core/mathtree.js';
import { parse } from '../src/core/parse.js';
import { compile } from '../src/core/evaluate.js';

/** Type a script: plain characters, plus {left} {right} {up} {down} {bksp} {del} {home} {end}. */
function type(script, state = createState()) {
  for (const part of script.split(/(\{[a-z+]+\})/)) {
    if (!part) continue;
    const key = /^\{([a-z+]+)\}$/.exec(part)?.[1];
    if (!key) typeText(state, part);
    else if (key === 'bksp') backspace(state);
    else if (key === 'del') deleteForward(state);
    else if (key.startsWith('shift+')) move(state, key.slice(6), true);
    else move(state, key);
  }
  return state;
}
const typed = (script) => toLinear(type(script).root);

const ENV = { x: 0.73, y: -1.31, t: 0.41, n: 3, a: 2, b: 5, c: 1.7, u: 0.9, C: 0.2, theta: 0.6, x_0: 1.3 };
const value = (text) => compile(parse(text))(ENV);
function sameValue(got, want, label) {
  const g = value(got), w = value(want);
  const close = (p, q) => Math.abs(p - q) <= 1e-9 * Math.max(1, Math.abs(q));
  const ok = Array.isArray(w) ? Array.isArray(g) && w.length === g.length && w.every((q, i) => close(g[i], q)) : close(g, w);
  assert.ok(ok, `${label ?? ''} "${got}" should equal "${want}" (got ${g}, want ${w})`);
}

test('typing "/" builds a fraction and moves into the denominator', () => {
  assert.equal(typed('1/2'), '1/2');
  assert.equal(typed('x/2 +1'), '(x/2) + 1', 'space steps out of the fraction');
  sameValue(typed('2x/3'), '(2x)/3', 'the whole product goes on top');
  sameValue(typed('a+b/c'), 'a + b/c', 'only the last term goes on top');
  sameValue(typed('a·b/c'), 'a*(b/c)');
  assert.equal(typed('(x+1)/(x-1)'), '(x + 1)/(x - 1)', 'calculator-style parentheses are absorbed');
  sameValue(typed('(x+1)/(x-1) +2'), '(x+1)/(x-1) + 2');
  assert.equal(typed('/'), '()/()', 'an empty fraction waits for its numerator');
  sameValue(typed('/x{right}2'), 'x/2', '→ goes from numerator to denominator');
  sameValue(typed('1/2{right}x'), 'x/2', '→ leaves the fraction');
});

test('")" then "^" raises the group just closed, as the same keys read on paper', () => {
  sameValue(typed('2/(x-1)^2'), '2/((x-1)^2)', 'the denominator the quotient rule always produces');
  assert.equal(typed('1-2/(x-1)^2'), '1 - (2/((x - 1)^2))');
  sameValue(typed('(x^2 -2x-1)/(x-1)^2'), '(x^2 - 2x - 1)/((x - 1)^2)');
  sameValue(typed('2/(x)^3'), '2/(x^3)', 'a single letter needs no parentheses');
  sameValue(typed('e^(2x)^2'), 'e^((2x)^2)', 'exponents nest to the right');
  sameValue(typed('2/(x-1{right}^2'), '(2/(x-1))^2', 'leaving with → and then "^" raises the whole fraction');
  sameValue(typed('(2/(x-1))^2'), '(2/(x-1))^2', 'and so do written parentheses');
  sameValue(typed('2/(x-1 ^2'), '(2/(x-1))^2', 'space leaves the box, so "^" is for the fraction');
  sameValue(typed('2/(x-1) ^2'), '(2/(x-1))^2', 'and a space after ")" says the same');
  sameValue(typed('sqrt(x)^2 +1'), 'sqrt(x)^2 + 1', 'a root is a function: its exponent stays outside');
  sameValue(typed('2/(x-1)+3'), '2/(x-1) + 3', 'anything else after ")" carries on outside');
});

test('typing "^" moves into the exponent; space, → or ↓ move out', () => {
  sameValue(typed('x^2 +1'), 'x^2 + 1');
  sameValue(typed('x^2{right}+1'), 'x^2 + 1');
  sameValue(typed('x^2{down}+1'), 'x^2 + 1');
  sameValue(typed('x^2+1'), 'x^(2+1)', 'like Desmos, typing continues in the exponent');
  sameValue(typed('e^(2x) +1'), 'e^(2x) + 1', 'calculator-style parentheses are absorbed');
  assert.equal(typed('e^(2x)'), 'e^(2x)');
  sameValue(typed('3x^2 sin(x) + x^3 cos(x)'), '3x^2 sin(x) + x^3 cos(x)', 'linear typing still works');
  sameValue(typed('x^2 /3'), '(x^2)/3', 'a base and its exponent go on top together');
  sameValue(typed('x²+1'), 'x^2 + 1');
  sameValue(typed('sin^2 (x)'), 'sin(x)^2');
  assert.equal(typed('x_0 +1'), 'x_0 + 1');
  sameValue(typed('x^2{left}{left}{left}3'), '3x^2', '← walks back out through the exponent');
  sameValue(typed('x^2 {up}3'), 'x^23', '↑ re-enters the exponent next to the caret');
});

test('words become symbols and structures as they are typed', () => {
  assert.equal(typed('sqrt(x+1)'), 'sqrt(x + 1)');
  sameValue(typed('sqrt(x+1)/2'), 'sqrt(x+1)/2');
  sameValue(typed('sqrtx{right}+1'), 'sqrt(x) + 1', 'typing "sqrt" drops the caret under the radical');
  sameValue(typed('sqrtx +1'), 'sqrt(x) + 1');
  assert.equal(typed('2pi'), '2pi');
  assert.equal(typed('pi/4'), 'pi/4');
  assert.equal(typed('theta'), 'theta');
  assert.equal(typed('rcos(theta)'), 'r cos(theta)', 'function names are recognised inside a run of letters');
  assert.equal(typed('-inf'), '-inf');
  assert.equal(typed('xtheta'), 'x theta', 'names are kept apart from neighbouring letters');
  assert.equal(typed('DNE'), 'DNE');
  const tree = type('2pi').root.nodes.map((n) => n.c);
  assert.deepEqual(tree, ['2', 'π']);
});

test('parentheses, bars and vectors pair up and close', () => {
  assert.equal(typed('2(x+1)'), '2(x + 1)');
  assert.equal(typed('2(x+1)y'), '2(x + 1)y', ') steps out');
  sameValue(typed('|x| +|y|'), 'abs(x) + abs(y)');
  sameValue(typed('||x|-5|'), 'abs(abs(x) - 5)');
  assert.equal(typed('<1,2,3>'), '<1, 2, 3>');
  sameValue(typed('<-sin(t),cos(t),1>'), '<-sin(t), cos(t), 1>');
  sameValue(typed('((x+1)(x-1))/2'), '((x+1)(x-1))/2');
  assert.equal(typed('x)'), 'x', 'a stray ) is ignored');
  sameValue(typed('x^((a+b)c) +1'), 'x^((a+b)c) + 1');
});

test('backspace edits structures instead of destroying them', () => {
  assert.equal(typed('12{bksp}'), '1');
  sameValue(typed('1/23{bksp}'), '1/2');
  sameValue(typed('1/2 {bksp}{bksp}3'), '1/3', 'backspace after a fraction steps into it');
  assert.equal(typed('12/{bksp}'), '12', 'removing an empty denominator restores the numerator');
  assert.equal(typed('12/3{left}{bksp}5'), '125/3', 'at the start of a filled denominator, go up');
  sameValue(typed('x^2{left}{bksp}'), 'x*2', 'dissolving an exponent keeps its contents');
  assert.equal(typed('x^{bksp}'), 'x');
  assert.equal(typed('sqrt(x{left}{bksp}'), 'x');
  assert.equal(typed('(ab{left}{left}{bksp}'), 'ab');
  assert.equal(typed('/{bksp}'), '');
  assert.equal(typed('ab{left}{del}'), 'a');
  assert.equal(typed('{bksp}'), '');
});

test('selection: shift+arrows, select all, wrap, replace', () => {
  const s = type('abc');
  move(s, 'left', true);
  move(s, 'left', true);
  assert.deepEqual({ ...selection(s), row: undefined }, { row: undefined, start: 1, end: 3 });
  assert.equal(selectionToLinear(s), 'bc');
  typeChar(s, '/');
  sameValue(toLinear(s.root).replace('()', '(1)'), 'a*(b*c/1)', 'the selection becomes the numerator');

  const t = type('x+1');
  selectAll(t);
  typeChar(t, '(');
  typeText(t, ')^2');
  sameValue(toLinear(t.root), '(x+1)^2', 'a selection can be wrapped in parentheses');

  const u = type('x+1');
  selectAll(u);
  typeText(u, '7');
  assert.equal(toLinear(u.root), '7', 'typing replaces the selection');

  const v = type('1/2');
  move(v, 'right', true);
  assert.equal(selectionToLinear(v), '1/2', 'at the edge of a box the selection grows to the whole structure');
  backspace(v);
  assert.ok(isEmpty(v));

  const w = type('a+b/c');
  const frac = w.root.nodes[2];
  selectBetween(w, { row: w.root, i: 0 }, { row: frac.rows[1], i: 1 });
  assert.equal(selectionToLinear(w), 'a + (b/c)', 'a drag across boxes selects whole structures');
});

test('round trip: linear text → structure → linear text keeps the value', () => {
  const cases = [
    '3x^2 sin(x) + x^3 cos(x)', '(x^2 - 2x - 1)/(x - 1)^2', '2a x e^(a x^2)', 'x e^x - e^x + C',
    'sin(a x)/a + C', 'ln(|(x - 1)/(x + 1)|)/2 + C', '1/n!', '(-1)^n/(2n)!', 'sqrt(1 + 4 + 4)',
    '8 pi', 'pi/4', '<-sin(t), cos(t), 1>', '2x y + y cos(x y)', 'x^2 + x cos(x y)', '<2a, 2b, 4>',
    '-x^2', '(-x)^2', '2^-x', 'x - (a - b)', 'x*2', '2*3', '-(x+1)', 'a/(b/c)', '(a/b)/c', 'e^(x/2)',
    'sin(x)^2 + cos(x)^2', 'sin^2(x)', 'x^(1/3)', 'a*sin(x)', 'x_0 + 1', '|x|^3', 'sqrt(x)^3',
    'log_2(8) + log(100)', '1 - 2/(x-1)^2', 'x^2(3 sin x + x cos x)', 'theta^2 + 2 theta', '(x+1)(x-1)',
    'arctan(x) + sec(x)^2', 'e^-x^2', 'x^y^2', '2(3)', '3!', '(2n)!', 'x/2/3', '0.25', '.5x',
  ];
  for (const text of cases) {
    const state = createState(text);
    const out = toLinear(state.root);
    sameValue(out, text, 'import:');
    assert.ok(!hasEmptySlot(state), text);
    // And once more through the structure, to be sure the output is a fixed point.
    assert.equal(toLinear(createState(out).root), out, `stable form of ${text}`);
  }
  assert.equal(toLinear(createState('DNE').root), 'DNE');
  assert.equal(toLinear(createState('inf').root), 'inf');
  assert.equal(toLinear(createState('-inf').root), '-inf');
});

test('unfinished text is replayed as keystrokes; paste accepts either', () => {
  const s = createState('(x)/()');
  assert.equal(s.root.nodes[0].k, 'frac');
  assert.ok(hasEmptySlot(s));
  assert.equal(toLinear(s.root), 'x/()');

  const p = type('2');
  pasteText(p, ' (x+1)/(x-1) ');
  sameValue(toLinear(p.root), '2(x+1)/(x-1)');
  assert.equal(p.root.nodes[1].k, 'frac', 'pasted linear text becomes real structure');
  setContent(p, '');
  assert.ok(isEmpty(p));
});

test('MathML carries the ids the view needs', () => {
  const s = type('x^2/3');
  const ml = treeToMathML(s.root);
  assert.match(ml, /^<math displaystyle="true"><mrow data-r="\d+">/);
  assert.match(ml, /<mfrac data-n="\d+">/);
  assert.match(ml, /<msup><mi data-n="\d+">x<\/mi><mrow data-r="\d+">/);
  assert.equal((ml.match(/mq-strut/g) ?? []).length, 4, 'one strut per row: root, numerator, exponent, denominator');
  assert.match(treeToMathML(type('/').root), /mq-slot/);
  assert.match(treeToMathML(type('sin(x)').root), /mathvariant="normal">s<.*mathvariant="normal">n</s);
  const marked = treeToMathML(s.root, new Map([[s.root.nodes[0].id, 'mq-landing']]));
  assert.match(marked, /class="mq-landing"/);
});

// --- Grasping ----------------------------------------------------------------

const describe = (row) => unitsOf(row).map((u) => `${u.type}:${toLinear({ nodes: row.nodes.slice(u.start, u.end) })}`);

test('a row breaks into the pieces a hand would pick up', () => {
  assert.deepEqual(describe(createState('3x^2 sin(x) - 12').root),
    ['factor:3', 'factor:x^2', 'factor:sin(x)', 'op:-', 'factor:12']);
  assert.deepEqual(describe(createState('sin^2(x) + n! + x_0').root),
    ['factor:sin^2(x)', 'op:+', 'factor:n!', 'op:+', 'factor:x_0']);
  assert.deepEqual(describe(createState('<1, 2x>').root.nodes[0].rows[0]),
    ['factor:1', 'sep:, ', 'factor:2', 'factor:x']);
});

/** All the forms a grab of the node showing `symbol` could be dropped into. */
function drops(text, pick) {
  const state = createState(text);
  const node = pick(state.root);
  const unit = grabUnit(state.root, node.id);
  return { unit, forms: moveCandidates(state.root, unit).map((c) => toLinear(c.root)), state };
}
const nth = (i) => (root) => root.nodes[i];

test('grabbing an operator or a lone factor picks up the whole signed term', () => {
  const { unit, forms } = drops('a - b + c', nth(1));
  assert.equal(unit.kind, 'term');
  assert.deepEqual(forms.sort(), ['-b + a + c', 'a + c - b', 'a - b + c'].sort());

  const lone = drops('a - b + c', nth(2));
  assert.equal(lone.unit.kind, 'term', 'b is the only factor of its term, so its sign comes along');
  assert.deepEqual(lone.forms.sort(), forms.sort());

  const first = drops('a - b + c', nth(0));
  assert.deepEqual(first.forms.sort(), ['-b + a + c', '-b + c + a', 'a - b + c'].sort(),
    'a leading term gains a + when it moves back, and the new leader loses its +');
});

test('reordering terms never changes the value', () => {
  for (const text of ['3x^2 sin(x) + x^3 cos(x) - 12', '-x + y - 2', 'a + b', 'x^2 - 2x - 1']) {
    const state = createState(text);
    for (const node of state.root.nodes) {
      const unit = grabUnit(state.root, node.id);
      if (!unit || unit.kind !== 'term') continue;
      for (const c of moveCandidates(state.root, unit)) {
        const inSameRow = c.root.nodes.some((n) => n.id === c.ids[c.ids.length - 1]);
        if (inSameRow) sameValue(toLinear(c.root), text, 'reorder:');
      }
    }
  }
});

test('grabbing a factor moves just that factor, anywhere there is room', () => {
  const { unit, forms } = drops('3x^2 sin(x)', nth(1));
  assert.equal(unit.kind, 'factor');
  assert.equal(toLinear({ nodes: unit.row.nodes.slice(unit.start, unit.end) }), 'x^2', 'the exponent travels with its base');
  assert.ok(forms.includes('x^2 3 sin(x)'), `x² in front of 3 stays x², not x^23: ${forms.join(' | ')}`);
  assert.ok(forms.includes('3 sin(x)x^2'), forms.join(' | '));
  assert.ok(forms.some((f) => f.startsWith('3 sin(x^2')), `can be dropped inside the parentheses: ${forms.join(' | ')}`);
  for (const f of forms.filter((x) => !/sin\(x\^2|sin\(.*x\^2/.test(x))) sameValue(f, '3x^2 sin(x)', 'commuting factors:');
});

test('a factor can be carried across a fraction bar or into an exponent', () => {
  const { forms } = drops('(2x)/3', (root) => root.nodes[0].rows[0].nodes[1]);
  assert.ok(forms.includes('2/(3x)') || forms.includes('2/(x*3)'), forms.join(' | '));
  assert.ok(forms.some((f) => /^\(2\/3\)x$|^x\(2\/3\)$/.test(f)), `out of the fraction: ${forms.join(' | ')}`);
  assert.ok(!forms.some((f) => f.includes('()')), 'no candidate leaves an empty box behind in this case');
});

test('explicit dots and adjacent digits are tidied', () => {
  const dots = drops('2*3x', nth(3));
  assert.ok(dots.forms.every((f) => !/\*\*|^\*|\*$/.test(f)), dots.forms.join(' | '));
  const digits = drops('2x', nth(0));
  assert.ok(digits.forms.every((f) => value(f) === value('2x')), digits.forms.join(' | '));
  const merge = drops('2x*3', nth(0));
  assert.ok(merge.forms.every((f) => !/23|32/.test(f.replace(/\s/g, ''))), `digits never fuse: ${merge.forms.join(' | ')}`);
});

test('every candidate is distinct, includes the original, and keeps node identity', () => {
  const { forms, state, unit } = drops('a + b/c - sqrt(x)', nth(1));
  assert.equal(new Set(forms).size, forms.length);
  const candidates = moveCandidates(state.root, unit);
  assert.equal(candidates.filter((c) => c.same).length, 1);
  for (const c of candidates) {
    for (const id of c.ids) assert.ok(findNode(c.root, id), 'moved nodes keep their ids, so the view can follow them');
    assert.ok(c.caret && Number.isInteger(c.caret.i));
  }
  assert.equal(toLinear(state.root), 'a + (b/c) - sqrt(x)', 'the original tree is untouched');
  assert.equal(grabUnit(state.root, 99999), null);
});
