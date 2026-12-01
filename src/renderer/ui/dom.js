// A few DOM helpers. No framework: the whole UI is a few hundred nodes.

import { parse, substitute, MathSyntaxError } from '../../core/parse.js';
import { toMathML } from '../../core/mathml.js';
import { splitProse } from '../../core/source.js';

/** Create an element: h('button', {class: 'btn', onclick: fn}, 'Save'). */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (typeof value === 'boolean') el[key] = value;
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

const template = document.createElement('template');

/** Parse trusted markup (our own SVG and MathML strings) into one node. */
export function fragment(markup) {
  template.innerHTML = markup;
  return template.content.firstElementChild;
}

const ICONS = {
  back: '<path d="M10 3 5 8l5 5"/>',
  forward: '<path d="m6 3 5 5-5 5"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  cross: '<path d="m4 4 8 8M12 4l-8 8"/>',
  open: '<path d="M2.5 12.5v-8a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z"/>',
  export: '<path d="M8 10V2.5M5 5l3-3 3 3M3 9.5v3a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3"/>',
  help: '<circle cx="8" cy="8" r="6"/><path d="M6.3 6.2a1.8 1.8 0 1 1 2.6 1.6c-.6.4-.9.8-.9 1.4M8 11.4v.1"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  // A page with a pencil across it: writing and marking assignments.
  teach: '<path d="M9 2.5H4.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V8"/><path d="M11.6 2.2 13.8 4.4 8.6 9.6 6 10l.4-2.6 5.2-5.2Z"/>',
};

export function icon(name) {
  return fragment(
    `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`,
  );
}

/** The app mark: a curve and its tangent line. */
export function logo() {
  return fragment(
    '<svg viewBox="0 0 34 34" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M3 28C9 28 12 8 17 8s8 20 14 20" stroke-width="2"/>' +
    '<path d="M4 20 23 3" stroke-width="1.4" opacity=".55"/>' +
    '<circle cx="12.2" cy="12.7" r="2.1" fill="currentColor" stroke="none"/></svg>',
  );
}

/** Typeset an AST. */
export function mathNode(ast, options) {
  return fragment(toMathML(ast, options));
}

/** Typeset linear math source, substituting a student's parameter values. */
export function mathFrom(source, values = {}, options) {
  try {
    const ast = parse(source);
    return mathNode(ast ? substitute(ast, values) : null, options);
  } catch (error) {
    if (!(error instanceof MathSyntaxError)) throw error;
    return h('code', { class: 'math-error', title: error.message }, source);
  }
}

/** Inline emphasis: **bold** and *italic*. */
function emphasis(text) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? h('strong', null, m[1]) : h('em', null, m[2]));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Render one paragraph of prompt text ($math$, $$display$$, **bold**) to nodes.
 * @param {string} text
 * @param {Record<string, number>} values parameter values for this student
 */
export function prose(text, values = {}) {
  const nodes = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.some((n) => typeof n !== 'string' || n.trim())) nodes.push(h('p', null, paragraph));
    paragraph = [];
  };
  for (const seg of splitProse(text.replace(/\n/g, ' '))) {
    if (seg.t === 'text') paragraph.push(...emphasis(seg.s));
    else if (seg.t === 'math') paragraph.push(mathFrom(seg.s, values));
    else {
      flush();
      nodes.push(h('div', { class: 'display' }, mathFrom(seg.s, values, { block: true })));
    }
  }
  flush();
  return nodes;
}

export function formatDate(value, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  if (!value) return '';
  // Date-only strings are calendar dates, not UTC midnights.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString(undefined, options);
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
