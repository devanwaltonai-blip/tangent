import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parse, tryParse, freeVariables, substitute } from '../src/core/parse.js';
import { toMathML } from '../src/core/mathml.js';
import { compile } from '../src/core/evaluate.js';
import { checkAnswer, validateKey } from '../src/core/check.js';

const value = (src, env) => compile(parse(src))(env);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const verdict = (key, input, options) => checkAnswer(parse(key), input, { seed: 't', ...options }).status;

test('arithmetic and precedence', () => {
  near(value('1 + 2 * 3'), 7);
  near(value('2^3^2'), 512);
  near(value('-2^2'), -4);
  near(value('(-2)^2'), 4);
  near(value('1/2x', { x: 4 }), 2); // (1/2)x, shown as a fraction times x
  near(value('2^-1'), 0.5);
  near(value('6/2/3'), 1);
  near(value('2 - -3'), 5);
});

test('implicit multiplication', () => {
  near(value('2x', { x: 3 }), 6);
  near(value('xy', { x: 3, y: 4 }), 12);
  near(value('2(x+1)', { x: 3 }), 8);
  near(value('(x+1)(x-1)', { x: 3 }), 8);
  near(value('x(x+1)', { x: 3 }), 12);
  near(value('2pi'), 2 * Math.PI);
  near(value('3x^2y', { x: 2, y: 5 }), 60);
  near(value('2 sin(x) cos(x)', { x: 0.7 }), Math.sin(1.4));
});

test('functions with and without parentheses', () => {
  near(value('sin x', { x: 1 }), Math.sin(1));
  near(value('sin 2x', { x: 1 }), Math.sin(2));
  near(value('sin x cos x', { x: 1 }), Math.sin(1) * Math.cos(1));
  near(value('sin x^2', { x: 1.5 }), Math.sin(2.25));
  near(value('sin(x)^2', { x: 1.5 }), Math.sin(1.5) ** 2);
  near(value('sin^2 x', { x: 1.5 }), Math.sin(1.5) ** 2);
  near(value('sin^2(x) + cos^2(x)', { x: 0.3 }), 1);
  near(value('sin^-1(x)', { x: 0.5 }), Math.asin(0.5));
  near(value('xsinx', { x: 2 }), 2 * Math.sin(2));
  near(value('arctanx', { x: 2 }), Math.atan(2));
  near(value('ln x / x', { x: 3 }), Math.log(3) / 3);
  near(value('lnx', { x: 3 }), Math.log(3));
  near(value('e^-x^2', { x: 1.2 }), Math.exp(-1.44));
  near(value('exp(2)'), Math.exp(2));
  near(value('log(1000)'), 3);
  near(value('log_2(8)'), 3);
  near(value('sqrt(16) + cbrt(27) + root(4, 16)'), 9);
  near(value('sec(x)', { x: 1 }), 1 / Math.cos(1));
});

test('absolute value bars, factorial, unicode', () => {
  near(value('|x|', { x: -3 }), 3);
  near(value('|x| + |y|', { x: -3, y: -4 }), 7);
  near(value('||x| - 5|', { x: -3 }), 2);
  near(value('2|x|', { x: -3 }), 6);
  near(value('|x||y|', { x: -3, y: -4 }), 12);
  near(value('5!'), 120);
  near(value('(2n)!', { n: 2 }), 24);
  near(value('x^n/n!', { x: 2, n: 3 }), 8 / 6);
  near(value('2.5!'), 3.32335097044784, 1e-9);
  near(value('x² + 2·x − π', { x: 3 }), 15 - Math.PI);
  near(value('√(x)', { x: 9 }), 3);
  near(value('θ + theta', { theta: 2 }), 4);
  near(value('2**3'), 8);
});

test('real roots of negative numbers', () => {
  near(value('x^(1/3)', { x: -8 }), -2);
  near(value('x^(2/3)', { x: -8 }), 4);
  assert.ok(Number.isNaN(value('x^(1/2)', { x: -4 })));
  near(value('cbrt(x)', { x: -8 }), -2);
});

test('vectors', () => {
  assert.deepEqual(value('<1, 2, 3>'), [1, 2, 3]);
  assert.deepEqual(value('<1, 2> + 2<3, 4>'.replace('2<', '2*<')), [7, 10]);
  assert.deepEqual(value('-<1, 2>'), [-1, -2]);
  near(value('|<1, 2, 2>|'), 3);
  near(value('dot(<1,2,2>, <3,0,-4>)'), -5);
  assert.deepEqual(value('cross(<1,0,0>, <0,1,0>)'), [0, 0, 1]);
  assert.deepEqual(value('(1, 2)'), [1, 2]);
});

test('syntax errors are friendly and flag incomplete input', () => {
  assert.equal(parse(''), null);
  assert.equal(parse('   '), null);
  for (const src of ['2 +', 'sin', '(x + 1', 'sqrt(', '<1, 2', '|x', 'x^']) {
    const { error } = tryParse(src);
    assert.ok(error, `${src} should fail`);
    assert.equal(error.incomplete, true, `${src} is merely unfinished`);
  }
  for (const src of ['2 + * 3', 'x )', 'x # y', '()', 'root(2)']) {
    const { error } = tryParse(src);
    assert.ok(error, `${src} should fail`);
    assert.equal(error.incomplete, false, `${src} is a real mistake`);
  }
});

test('free variables and substitution', () => {
  assert.deepEqual([...freeVariables(parse('a x^2 + sin(theta) + pi + e + C'))].sort(), ['C', 'a', 'theta', 'x']);
  assert.deepEqual([...freeVariables(parse('x_0 + c_n'))].sort(), ['c_n', 'x_0']);
  near(compile(substitute(parse('a x^n'), { a: -3, n: 2 }))({ x: 2 }), -12);
});

test('MathML output', () => {
  const ml = (s) => toMathML(parse(s));
  assert.match(ml('x^2'), /<msup><mi>x<\/mi><mn>2<\/mn><\/msup>/);
  assert.match(ml('(x+1)/(x-1)'), /<mfrac>/);
  assert.doesNotMatch(ml('(x+1)/(x-1)'), /\(/, 'fraction bars make parentheses unnecessary');
  assert.match(ml('sqrt(x)'), /<msqrt>/);
  assert.match(ml('sin(x)^2'), /<msup><mi>sin<\/mi><mn>2<\/mn><\/msup>/);
  assert.match(ml('2*3'), /⋅/);
  assert.doesNotMatch(ml('2*x'), /⋅/);
  assert.match(ml('int(x^2, x, 0, 1)'), /<msubsup><mo>∫<\/mo>/);
  assert.match(ml('lim(sin(x)/x, x, 0)'), /<munder><mi>lim<\/mi>/);
  assert.match(ml('sum(1/n^2, n, 1, inf)'), /<munderover><mo>∑<\/mo>/);
  assert.match(ml('deriv(y, x)'), /<mfrac><mrow><mi>d<\/mi><mi>y<\/mi><\/mrow><mrow><mi>d<\/mi><mi>x<\/mi><\/mrow><\/mfrac>/);
  assert.match(ml('<1, 2>'), /⟨/);
  assert.match(ml('f(x)'), /<mi>f<\/mi>.*\(.*<mi>x<\/mi>.*\)/s, 'f(x) keeps its parentheses');
  assert.match(ml('x < 2'), /&lt;/);
  assert.match(ml('theta'), /θ/);
  assert.doesNotThrow(() => ml("f'(x) = pderiv(f, x, y) + grad(f) + x_0 + n! + |x| + lim(1/x, x, 0, +)"));
});

test('equivalent forms are accepted', () => {
  const key = '3x^2 sin(x) + x^3 cos(x)';
  assert.equal(verdict(key, 'x^3 cos(x) + 3x^2 sin(x)'), 'correct');
  assert.equal(verdict(key, 'x^2(3 sin x + x cos x)'), 'correct');
  assert.equal(verdict(key, '3x^2 sinx + x^3 cosx'), 'correct');
  assert.equal(verdict(key, '3x^2 sin(x) - x^3 cos(x)'), 'incorrect');
  assert.equal(verdict(key, '3x^2 sin(x)'), 'incorrect');
  assert.equal(verdict('(x^2 - 2x - 1)/(x - 1)^2', '1 - 2/(x-1)^2'), 'correct');
  assert.equal(verdict('sin(2x)', '2 sin(x) cos(x)'), 'correct');
  assert.equal(verdict('sqrt(x^2)', '|x|'), 'correct');
  assert.equal(verdict('x', '|x|'), 'incorrect');
});

test('numbers accept exact forms and close decimals', () => {
  assert.equal(verdict('pi/4', 'pi/4'), 'correct');
  assert.equal(verdict('pi/4', 'arctan(1)'), 'correct');
  assert.equal(verdict('pi/4', '0.7854'), 'correct');
  assert.equal(verdict('pi/4', '0.79'), 'incorrect');
  assert.equal(verdict('pi/4', '0.79', { tol: 0.01 }), 'correct');
  assert.equal(verdict('1/4', '0.25'), 'correct');
  assert.equal(verdict('1/4', '.25'), 'correct');
  assert.equal(verdict('6', '6.0'), 'correct');
  assert.equal(verdict('0', '0'), 'correct');
  assert.equal(verdict('0', '0.001'), 'incorrect');
});

test('typos and stray variables do not count as attempts', () => {
  assert.equal(verdict('2x', ''), 'empty');
  assert.equal(verdict('2x', '2x +'), 'invalid');
  assert.equal(verdict('2x', '2y'), 'invalid');
  assert.equal(verdict('6', 'x'), 'invalid');
  assert.equal(verdict('2x', 'deriv(x^2, x)'), 'invalid');
  assert.equal(verdict('2x', 'y = 2x'), 'invalid');
  assert.match(checkAnswer(parse('2x'), '2y', { seed: 't' }).message, /in terms of x/);
});

test('limits: infinity and DNE', () => {
  assert.equal(verdict('inf', 'inf'), 'correct');
  assert.equal(verdict('inf', '∞'), 'correct');
  assert.equal(verdict('inf', 'infinity'), 'correct');
  assert.equal(verdict('inf', '-inf'), 'incorrect');
  assert.equal(verdict('-inf', '-inf'), 'correct');
  assert.equal(verdict('inf', '1000000'), 'incorrect');
  assert.equal(verdict('DNE', 'DNE'), 'correct');
  assert.equal(verdict('DNE', '0'), 'incorrect');
  assert.equal(verdict('6', 'DNE'), 'incorrect');
  assert.equal(verdict('6', 'inf'), 'incorrect');
});

test('antiderivatives: any constant offset, but + C is required', () => {
  const key = 'x e^x - e^x + C';
  assert.equal(verdict(key, 'e^x (x - 1) + C'), 'correct');
  assert.equal(verdict(key, 'x e^x - e^x + 5 + C'), 'correct');
  assert.equal(verdict(key, 'C + x e^x - e^x'), 'correct');
  assert.equal(verdict(key, 'x e^x + C'), 'incorrect');
  const missing = checkAnswer(parse(key), 'x e^x - e^x', { seed: 't' });
  assert.equal(missing.status, 'incorrect');
  assert.equal(missing.hint, 'constant');

  // Partial fractions: two logs versus one, differing forms of the same answer.
  const pf = 'ln(|(x - 1)/(x + 1)|)/2 + C';
  const opts = { domain: [1.2, 4] };
  assert.equal(verdict(pf, '(1/2)ln|x-1| - (1/2)ln|x+1| + C', opts), 'correct');
  assert.equal(verdict(pf, 'ln(sqrt((x-1)/(x+1))) + C', opts), 'correct');
  assert.equal(verdict(pf, '(1/2)ln|x-1| + (1/2)ln|x+1| + C', opts), 'incorrect');

  // ln|2x| and ln|x| differ by a constant, so both are antiderivatives of 1/x.
  assert.equal(verdict('ln(|x|) + C', 'ln|2x| + C'), 'correct');
});

test('vector answers', () => {
  assert.equal(verdict('<-sin(t), cos(t), 1>', '<-sin t, cos t, 1>'), 'correct');
  assert.equal(verdict('<-sin(t), cos(t), 1>', '(-sin t, cos t, 1)'), 'correct');
  assert.equal(verdict('<-sin(t), cos(t), 1>', '<sin t, cos t, 1>'), 'incorrect');
  assert.equal(verdict('<-sin(t), cos(t), 1>', '<-sin t, cos t>'), 'invalid');
  assert.equal(verdict('<7, 2, -6>', '<1,2,2> + 2*<3,0,-4>'), 'correct');
  assert.equal(verdict('3', '<1, 2>'), 'invalid');
});

test('series terms sample whole numbers', () => {
  assert.equal(verdict('1/n!', '1/n!'), 'correct');
  assert.equal(verdict('(-1)^n/(2n)!', '(-1)^n / (2n)!'), 'correct');
  assert.equal(verdict('(-1)^n/(2n)!', '1/(2n)!'), 'incorrect');
});

test('keys that cannot be sampled are reported to the author', () => {
  assert.equal(validateKey(parse('x^2')), null);
  assert.equal(validateKey(parse('ln(x)')), null, 'half the default domain is enough');
  assert.match(validateKey(parse('sqrt(x - 10)')), /domain/);
  assert.equal(validateKey(parse('sqrt(x - 10)'), { domain: [11, 20] }), null);
  assert.match(validateKey(parse('int(x, x)')), /finished expression/);
  assert.equal(validateKey(parse('DNE')), null);
});
