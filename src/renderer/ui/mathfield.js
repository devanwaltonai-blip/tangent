// The answer field: a label, the structural editor, a Check button, a note.
//
// One shared dock at the bottom of the window offers keys that fit the focused
// field (＋C on an indefinite integral, ∞ and DNE on a limit, ⟨ ⟩ on a vector …).
// While the caret is inside a box, a chip above the dock says which one and how
// to get out. Nothing else is on screen until it is needed.

import { tryParse, GREEK } from '../../core/parse.js';
import { h, clear, fragment, icon, mathFrom } from './dom.js';
import { createMathEditor } from './matheditor.js';

const mathKey = (inner) => fragment(`<math>${inner}</math>`);

// `keys` are typed exactly as if on the keyboard, so the dock and the keyboard
// can never disagree about what a key does.
const BASE_KEYS = [
  { math: '<mfrac><mi>a</mi><mi>b</mi></mfrac>', keys: '/', title: 'Fraction  ( / )' },
  { math: '<msup><mi>x</mi><mi>n</mi></msup>', keys: '^', title: 'Exponent  ( ^ )' },
  { math: '<msqrt><mi>x</mi></msqrt>', keys: '√', title: 'Square root  (type sqrt)' },
  { math: '<mo>|</mo><mi>x</mi><mo>|</mo>', keys: '|', title: 'Absolute value  ( | )' },
  { math: '<mi>π</mi>', keys: 'π', title: 'Pi  (type pi)' },
  { math: '<msup><mi>e</mi><mi>x</mi></msup>', keys: 'e^', title: 'Exponential' },
  { math: '<mi>ln</mi>', keys: 'ln(', title: 'Natural logarithm' },
  { math: '<mi>sin</mi>', keys: 'sin(', title: 'Sine' },
  { math: '<mi>cos</mi>', keys: 'cos(', title: 'Cosine' },
  { math: '<mi>tan</mi>', keys: 'tan(', title: 'Tangent' },
];

const HOW_TO = [
  ['/', 'makes a fraction and moves into the bottom'],
  ['^', 'moves up into an exponent'],
  ['Space or →', 'steps back out'],
  ['sqrt  pi  theta  inf', 'turn into √ π θ ∞ as you type'],
  ['( )  | |  < >', 'pair up: parentheses, absolute value, vectors'],
  ['Backspace', 'at the start of a box takes the structure apart'],
];

/** What the "step out" chip says for each kind of box the caret can be in. */
const STEP_OUT = {
  exponent: 'Leave exponent',
  subscript: 'Leave subscript',
  root: 'Leave the root',
  numerator: 'Go to the bottom',
  denominator: 'Leave fraction',
  parentheses: 'Step out of ( )',
  bars: 'Step out of | |',
  vector: 'Step out of ⟨ ⟩',
};

/** Keys that only make sense for this particular answer. */
function contextKeys(hint = {}) {
  const keys = [];
  if (hint.antiderivative) keys.push({ math: '<mo>+</mo><mi>C</mi>', end: '+C', title: 'Constant of integration' });
  if (hint.limit) {
    keys.push({ math: '<mi mathvariant="normal">∞</mi>', keys: '∞', title: 'Infinity  (type inf)' });
    keys.push({ text: 'DNE', replace: 'DNE', title: 'Does not exist' });
  }
  if (hint.vector) keys.push({ math: '<mo>⟨</mo><mo>,</mo><mo>⟩</mo>', keys: '<', title: 'Vector  ( < )' });
  if (hint.series) keys.push({ math: '<mi>n</mi><mo>!</mo>', keys: '!', title: 'Factorial' });
  for (const v of hint.vars ?? []) {
    if (GREEK[v]) keys.push({ math: `<mi>${GREEK[v]}</mi>`, keys: GREEK[v], title: `${v}  (type ${v})` });
  }
  return keys;
}

/**
 * What an empty, focused answer box suggests. It describes the shape of an
 * answer to this kind of question and how to start typing it, never the answer.
 */
function emptyHint(hint = {}) {
  if (hint.vector) return `like <${['1', '2', '3', '4'].slice(0, hint.vector).join(', ')}>`;
  if (hint.antiderivative) return 'like x^2/2 + C';
  if (hint.limit) return 'a number, inf, or DNE';
  if (!hint.vars?.length) return 'a number, exact or decimal:  3/4   pi/2   0.75';
  const v = hint.vars.find((name) => name.length === 1) ?? 'x';
  return `like 3${v}^2 or (${v}+1)/2    / makes a fraction, ^ an exponent`;
}

// --- The dock (one per window) ----------------------------------------------

const dock = {
  el: null,
  chip: null,
  help: null,
  field: null,
  hideTimer: 0,

  attach(field) {
    clearTimeout(this.hideTimer);
    this.el ??= document.getElementById('dock');
    if (this.field === field && !this.el.hidden) return;
    this.field = field;
    this.render(field.hint);
    this.el.hidden = false;
    this.sync(field);
    this.makeRoom(field);
  },

  /** The dock floats over the page: scroll so it never covers the field in use. */
  makeRoom(field) {
    requestAnimationFrame(() => {
      if (this.field !== field) return;
      const limit = this.el.getBoundingClientRect().top - 44;
      const overlap = field.el.getBoundingClientRect().bottom - limit;
      if (overlap > 0) field.el.closest('#view')?.scrollBy({ top: overlap, behavior: 'smooth' });
    });
  },

  detach(field) {
    // Wait a tick: focus may simply be moving to the next field.
    this.hideTimer = setTimeout(() => {
      if (this.field !== field) return;
      this.field = null;
      this.el.hidden = true;
      this.help?.remove();
      this.help = null;
    }, 120);
  },

  /** Follow the caret: say which box it is in, and offer the way out. */
  sync(field) {
    if (this.field !== field || !this.chip) return;
    const label = STEP_OUT[field.editor.context];
    if (!label) { this.chip.hidden = true; return; }
    if (this.chip.dataset.label !== label) {
      this.chip.dataset.label = label;
      this.chip.replaceChildren(label, h('kbd', null, 'Space'));
    }
    this.chip.hidden = false;
  },

  render(hint) {
    const button = (key, ctx) => h('button', {
      class: `key${ctx ? ' ctx' : ''}`,
      type: 'button',
      title: key.title,
      tabindex: '-1',
      'aria-label': key.title,
      // mousedown, not click: the field must never lose focus.
      onmousedown: (event) => { event.preventDefault(); this.field?.apply(key); },
    }, key.math ? mathKey(key.math) : key.text);

    this.chip = h('button', {
      class: 'dock-chip', type: 'button', tabindex: '-1', hidden: true,
      title: 'Step out of this box (Space or →)',
      onmousedown: (event) => { event.preventDefault(); this.field?.editor.stepOut(); },
    });

    const ctx = contextKeys(hint);
    clear(this.el);
    this.el.append(this.chip);
    this.el.append(...ctx.map((k) => button(k, true)));
    if (ctx.length) this.el.append(h('span', { class: 'dock-sep' }));
    this.el.append(...BASE_KEYS.map((k) => button(k, false)));
    this.el.append(h('span', { class: 'dock-sep' }));
    this.el.append(h('button', {
      class: 'key', type: 'button', title: 'How to type and move math', tabindex: '-1', 'aria-label': 'How to type and move math',
      onmousedown: (event) => { event.preventDefault(); this.toggleHelp(); },
    }, icon('help')));
  },

  toggleHelp() {
    if (this.help) { this.help.remove(); this.help = null; return; }
    this.help = h('div', { class: 'cheats', onmousedown: (e) => e.preventDefault() },
      h('h3', null, 'Type it the way you’d say it'),
      h('table', null, HOW_TO.map(([keys, what]) => h('tr', null, h('td', null, keys), h('td', null, what)))),
      h('div', { class: 'cheats-example' }, h('span', null, '3x^2 sin(x)'), mathFrom('3x^2 sin(x)'), h('span', null, '(x+1)/(x-1)'), mathFrom('(x+1)/(x-1)')),
      h('h3', null, 'Grab it'),
      h('p', null, 'Point at any piece and it lights up: that is what you would pick up. Drag it and the rest makes room, showing where it will land. Drag by a + or − to take a whole term with its sign. Let go far away, or press Esc, to put it back. A click just places the cursor.'));
    document.body.append(this.help);
  },
};

// --- The field ---------------------------------------------------------------

/**
 * @param {object} options
 * @param {Element|null} options.label     typeset "f′(x)" shown before the answer, if any
 * @param {object} [options.hint]          public shape hints for contextual keys
 * @param {string} [options.value]         linear syntax
 * @param {string} options.ariaLabel
 * @param {boolean} options.checkable      show the Check button (instant feedback)
 * @param {(text: string) => void} [options.onInput]
 * @param {(text: string) => void} [options.onSubmit]
 */
export function createMathField({ label, hint, value = '', ariaLabel, checkable, onInput, onSubmit }) {
  const mark = h('span', { class: 'mf-mark' });
  const button = h('button', { class: 'mf-check', type: 'button', tabindex: '-1' }, 'Check', h('kbd', null, '↵'));
  const note = h('div', { class: 'mf-note', role: 'status' });

  let checkedText = null; // answer at the last check, to know when there is something new to check
  let errorTimer = 0;
  let pinnedNote = null;  // result message that survives typing until the next check

  const setNote = (text, tone = '') => {
    note.textContent = text ?? '';
    note.dataset.tone = tone;
  };

  /** Can the answer be read as it stands? */
  function read() {
    if (editor.isEmpty) return { text: '', empty: true, error: null };
    const text = editor.value;
    if (editor.hasEmptySlot) return { text, error: { message: 'Fill in the empty box first.', incomplete: true } };
    return { text, error: tryParse(text).error };
  }

  function refresh({ immediateError = false } = {}) {
    clearTimeout(errorTimer);
    const state = read();
    if (state.error) {
      el.dataset.ready = 'false';
      // Don't nag mid-keystroke: unfinished input is silent, real mistakes wait a beat.
      const show = () => setNote(state.error.message, 'warn');
      if (immediateError) show();
      else if (!state.error.incomplete) errorTimer = setTimeout(show, 700);
      else if (note.dataset.tone === 'warn') setNote('');
      return state;
    }
    el.dataset.ready = String(Boolean(checkable && !state.empty && state.text !== checkedText));
    if (note.dataset.tone === 'warn') setNote(pinnedNote?.text ?? '', pinnedNote?.tone ?? '');
    return state;
  }

  function submit() {
    const state = refresh({ immediateError: true });
    if (!state.error && !state.empty) onSubmit?.(state.text);
  }

  const editor = createMathEditor({
    value,
    ariaLabel,
    hint: emptyHint(hint),
    onChange: () => { refresh(); onInput?.(editor.value); },
    onCaret: () => dock.sync(field),
    onSubmit: submit,
    onFocus: () => dock.attach(field),
    onBlur: () => dock.detach(field),
  });

  const entry = h('div', { class: 'mf-entry' }, editor.el, mark, button);
  const row = h('div', { class: 'mf-row' }, label ? [label, fragment('<math><mo>=</mo></math>')] : null, entry);
  const el = h('div', { class: 'mf' }, row, note);

  /** Play a one-shot animation class from its start. */
  const replay = (node, cls) => {
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  };

  const field = {
    el,
    editor,
    hint,

    get value() { return editor.value; },

    /** Press a dock key. */
    apply(key) {
      if (key.replace !== undefined) editor.replace(key.replace);
      else if (key.end !== undefined) {
        if (!editor.value.replace(/\s/g, '').endsWith(key.end)) editor.typeAtEnd(key.end);
      } else editor.type(key.keys);
    },

    /**
     * Show a graded result. status: 'correct' | 'incorrect' | 'locked' | 'final' | ''.
     * With `fresh`, the result has just happened and is acknowledged with motion:
     * the check mark draws itself, or the box shakes its head.
     */
    setResult(status, text = '', tone = '', { fresh = false } = {}) {
      checkedText = editor.value;
      el.dataset.status = status;
      el.dataset.ready = 'false';
      clear(mark);
      if (status === 'correct') mark.append(icon('check'));
      if (status === 'locked') mark.append(icon('cross'));
      const done = status === 'correct' || status === 'locked' || status === 'final';
      if (done && document.activeElement === editor.input) editor.input.blur();
      editor.setReadOnly(done);
      pinnedNote = text ? { text, tone } : null;
      setNote(text, tone);
      if (fresh && status === 'correct') replay(el, 'fresh');
      if (fresh && (status === 'incorrect' || status === 'locked')) replay(entry, 'shake');
    },

    setNote,
    focus() { editor.focus(); },
  };

  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', submit);
  refresh();

  return field;
}
