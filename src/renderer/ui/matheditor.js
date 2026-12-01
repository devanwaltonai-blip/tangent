// The structural math editor on screen.
//
// The model (src/core/mathtree.js) knows what a keystroke or a drag means. This
// file only draws it and listens: it typesets the tree with native MathML,
// places a caret from the measured boxes, and turns pointer movement into
// "which candidate state is nearest".
//
// Keyboard input goes through a hidden textarea, so the operating system's own
// text input (dead keys, IME, paste, screen-reader focus) keeps working.
//
// Motion here is feedback, never decoration: a piece shows it can be picked up
// before it is, lifts when it is, and settles where it lands. Every animation
// is a short transform or opacity change and is skipped when the system asks
// for reduced motion.

import {
  createState, typeText, typeChar, backspace, deleteForward, move, selectAll, selectBetween, selection,
  toLinear, selectionToLinear, setContent, pasteText, hasEmptySlot, isEmpty, treeToMathML,
  grabUnit, moveCandidates, cloneRow, findRow, findNode,
} from '../../core/mathtree.js';
import { h } from './dom.js';

const DRAG_THRESHOLD = 5;   // px of movement before a press becomes a drag
const FAR = 110;            // px from every landing place: let go here to cancel
const UNDO_LIMIT = 100;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const union = (rects) => {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
};
const centre = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

/** What the box the caret is in is called, for "Leave exponent" and the like. */
const CONTEXT = { sup: 'exponent', sub: 'subscript', sqrt: 'root' };

/**
 * @param {object} options
 * @param {string} [options.value]     linear syntax to start from
 * @param {string} options.ariaLabel
 * @param {string} [options.hint]      shown faintly while the editor is focused and empty
 * @param {() => void} [options.onChange]
 * @param {() => void} [options.onCaret]   the caret moved (or anything was redrawn)
 * @param {() => void} [options.onSubmit]  Enter
 * @param {() => void} [options.onFocus]
 * @param {() => void} [options.onBlur]
 */
export function createMathEditor({ value = '', ariaLabel, hint = '', onChange, onCaret, onSubmit, onFocus, onBlur }) {
  const state = createState(value);
  let readOnly = false;
  let undoStack = [];
  let redoStack = [];
  let press = null; // a mouse button that is down
  let drag = null;  // a piece that is being carried
  let hover = null; // the piece under the pointer: what a press would pick up
  let ready = false; // callbacks stay quiet until the editor has been handed to its owner

  const math = h('div', { class: 'mq-math' });
  const measureMath = h('div', { class: 'mq-math' });
  const measure = h('div', { class: 'mq-measure', 'aria-hidden': 'true' }, measureMath);
  const overlay = h('div', { class: 'mq-overlay' });
  const hoverBox = h('span', { class: 'mq-hoverbox' });
  const landBox = h('span', { class: 'mq-landbox' });
  const caret = h('span', { class: 'mq-caret' });
  const input = h('textarea', {
    class: 'mq-input', 'aria-label': ariaLabel, rows: '1',
    autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false',
  });
  const el = h('div', { class: 'mq', dataset: { hint } }, overlay, hoverBox, landBox, math, measure, caret, input);

  // --- Finding things on screen -------------------------------------------------

  const rowEl = (row, within = math) => within.querySelector(`[data-r="${row.id}"]`);
  /** The box that stands for a node. An exponent is its own little row. */
  const nodeEl = (node, within = math) => (node.k === 'sup' || node.k === 'sub'
    ? rowEl(node.rows[0], within)
    : within.querySelector(`[data-n="${node.id}"]`));
  const rectOf = (nodes, within = math) => union(nodes.map((n) => nodeEl(n, within).getBoundingClientRect()));

  /** Put an overlay box over a rectangle on screen, with a little breathing room. */
  function placeBox(box, rect, pad = 0) {
    const origin = el.getBoundingClientRect();
    box.style.left = `${rect.left - origin.left + el.scrollLeft - pad}px`;
    box.style.top = `${rect.top - origin.top - pad}px`;
    box.style.width = `${rect.width + 2 * pad}px`;
    box.style.height = `${rect.height + 2 * pad}px`;
  }

  function caretGeometry() {
    const { row, i } = state.caret;
    const r = rowEl(row);
    if (!r) return null;
    const strut = r.firstElementChild.getBoundingClientRect();
    let x;
    if (row.nodes.length === 0) x = r.children[1].getBoundingClientRect().left + 1;
    else if (i === 0) x = nodeEl(row.nodes[0]).getBoundingClientRect().left;
    else x = nodeEl(row.nodes[i - 1]).getBoundingClientRect().right;
    return { x, top: strut.top, height: strut.height };
  }

  /** The caret position nearest to a point: the deepest box under it, then by x. */
  function positionAt(x, y) {
    let best = null;
    let bestArea = Infinity;
    for (const r of math.querySelectorAll('[data-r]')) {
      const b = r.getBoundingClientRect();
      if (x < b.left - 3 || x > b.right + 3 || y < b.top - 3 || y > b.bottom + 3) continue;
      const area = b.width * b.height;
      if (area < bestArea) { best = r; bestArea = area; }
    }
    const row = (best && findRow(state.root, Number(best.dataset.r))) || state.root;
    let i = 0;
    for (const node of row.nodes) {
      const b = nodeEl(node).getBoundingClientRect();
      if (x > (b.left + b.right) / 2) i++;
      else break;
    }
    return { row, i };
  }

  /** Is this node (or a box it sits in) part of the current selection? */
  function inSelection(node, sel) {
    for (let n = node; n; n = n.parent.parent) {
      if (n.parent === sel.row) {
        const at = sel.row.nodes.indexOf(n);
        return at >= sel.start && at < sel.end;
      }
      if (!n.parent.parent) return false;
    }
    return false;
  }

  /** What a press on this node would pick up: the selection it is in, or its own piece. */
  function unitFor(node) {
    const sel = selection(state);
    if (sel && inSelection(node, sel)) {
      const first = sel.row.nodes[sel.start];
      const signed = first.k === 'ch' && (first.c === '+' || first.c === '−');
      return { row: sel.row, start: sel.start, end: sel.end, kind: signed ? 'term' : 'factor' };
    }
    return grabUnit(state.root, node.id);
  }

  function nodeUnder(event) {
    const hit = event.target.closest?.('[data-n]');
    return hit && math.contains(hit) ? findNode(state.root, Number(hit.dataset.n)) : null;
  }

  // --- Drawing --------------------------------------------------------------------

  function drawOverlay() {
    overlay.replaceChildren();
    const origin = el.getBoundingClientRect();
    const box = (rect, cls) => {
      const node = h('span', { class: cls });
      node.style.left = `${rect.left - origin.left + el.scrollLeft}px`;
      node.style.top = `${rect.top - origin.top}px`;
      node.style.width = `${rect.width}px`;
      node.style.height = `${rect.height}px`;
      overlay.append(node);
    };
    for (const slot of math.querySelectorAll('.mq-slot')) box(slot.getBoundingClientRect(), 'mq-slotbox');

    const sel = drag ? null : selection(state);
    if (sel) {
      const strut = rowEl(sel.row).firstElementChild.getBoundingClientRect();
      const rects = sel.row.nodes.slice(sel.start, sel.end).map((n) => nodeEl(n).getBoundingClientRect());
      box(union([...rects, { left: rects[0].left, right: rects[0].left, top: strut.top, bottom: strut.bottom }]), 'mq-selbox');
    }

    const g = drag || sel ? null : caretGeometry();
    caret.hidden = !g;
    if (g) {
      const left = g.x - origin.left + el.scrollLeft;
      caret.style.left = `${left - 0.75}px`;
      caret.style.top = `${g.top - origin.top}px`;
      caret.style.height = `${g.height}px`;
      input.style.left = `${left}px`;
      input.style.top = `${g.top - origin.top}px`;
      // Keep the caret in view when the answer is wider than the box.
      if (left > el.scrollLeft + el.clientWidth - 14) el.scrollLeft = left - el.clientWidth + 28;
      else if (left < el.scrollLeft + 6) el.scrollLeft = Math.max(0, left - 20);
      // Restart the blink so the caret is solid right after it moves.
      caret.style.animation = 'none';
      void caret.offsetWidth;
      caret.style.animation = '';
    }
  }

  function render(root = state.root, marks) {
    math.innerHTML = treeToMathML(root, marks);
    el.dataset.empty = String(root.nodes.length === 0);
    el.dataset.value = toLinear(root);
    setHover(null); // the boxes under the pointer are new ones now
    drawOverlay();
    if (ready && !drag) onCaret?.();
  }

  // --- Gliding ----------------------------------------------------------------------
  //
  // When the structure changes (a fraction forms, a piece is carried elsewhere,
  // an edit is undone) the pieces that are still there slide from where they
  // were to where they are, so the eye can follow what happened.

  function positions() {
    const map = new Map();
    for (const node of math.querySelectorAll('[data-n]')) map.set(node.dataset.n, node.getBoundingClientRect());
    return map;
  }

  function glideFrom(before, duration = 140) {
    if (reducedMotion.matches) return;
    const gliding = new Set();
    for (const node of math.querySelectorAll('[data-n]')) {
      const parent = node.parentElement.closest('[data-n]');
      if (parent && gliding.has(parent)) { gliding.add(node); continue; } // carried along by its parent
      const was = before.get(node.dataset.n);
      if (!was) continue;
      const now = node.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (Math.abs(dx) + Math.abs(dy) < 0.5) continue;
      gliding.add(node);
      node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration, easing: EASE });
    }
  }

  // --- Changing -------------------------------------------------------------------

  const capture = () => ({ root: cloneRow(state.root), rowId: state.caret.row.id, i: state.caret.i });
  const boxCount = () => math.querySelectorAll('[data-r]').length;

  function restore(snapshot) {
    state.root = cloneRow(snapshot.root);
    state.anchor = null;
    const row = findRow(state.root, snapshot.rowId) ?? state.root;
    state.caret = { row, i: Math.min(snapshot.i, row.nodes.length) };
  }

  /**
   * Run a change. If it did anything, remember the previous state and tell the
   * owner. Plain typing appears instantly; when a box is created or dissolved,
   * the surviving pieces glide into their new places.
   */
  function edit(change, { glide = 'structure' } = {}) {
    if (readOnly) return false;
    const before = capture();
    const boxes = boxCount();
    const were = glide === 'never' ? null : positions();
    if (!change()) { render(); return false; }
    undoStack.push(before);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack = [];
    render();
    if (were && (glide === 'always' || boxCount() !== boxes)) glideFrom(were);
    onChange?.();
    return true;
  }

  function timeTravel(from, to) {
    if (readOnly || from.length === 0) return;
    const were = positions();
    to.push(capture());
    restore(from.pop());
    render();
    glideFrom(were);
    onChange?.();
  }

  // --- Keyboard ---------------------------------------------------------------------

  input.addEventListener('input', () => {
    const text = input.value;
    input.value = '';
    if (text) edit(() => typeText(state, text));
  });

  const MOVES = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end' };

  input.addEventListener('keydown', (event) => {
    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;

    if (drag) {
      if (key === 'Escape') endDrag(false);
      event.preventDefault();
      return;
    }
    if (MOVES[key]) {
      event.preventDefault();
      move(state, MOVES[key], event.shiftKey);
      render();
    } else if (key === 'Backspace') {
      event.preventDefault();
      edit(() => backspace(state));
    } else if (key === 'Delete') {
      event.preventDefault();
      edit(() => deleteForward(state));
    } else if (key === 'Enter') {
      event.preventDefault();
      onSubmit?.();
    } else if (key === 'Escape') {
      input.blur();
    } else if (mod && key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAll(state);
      render();
    } else if (mod && key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) timeTravel(redoStack, undoStack);
      else timeTravel(undoStack, redoStack);
    } else if (mod && key.toLowerCase() === 'y') {
      event.preventDefault();
      timeTravel(redoStack, undoStack);
    }
  });

  // The clipboard speaks linear syntax, so answers can be pasted from anywhere.
  input.addEventListener('copy', (event) => {
    event.clipboardData.setData('text/plain', selectionToLinear(state));
    event.preventDefault();
  });
  input.addEventListener('cut', (event) => {
    event.clipboardData.setData('text/plain', selectionToLinear(state));
    event.preventDefault();
    if (selection(state)) edit(() => backspace(state));
  });
  input.addEventListener('paste', (event) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    edit(() => pasteText(state, text), { glide: 'never' });
  });

  input.addEventListener('focus', () => {
    el.classList.add('focused');
    drawOverlay();
    onFocus?.();
  });
  input.addEventListener('blur', () => {
    if (drag) endDrag(false);
    el.classList.remove('focused');
    state.anchor = null;
    drawOverlay();
    onBlur?.();
  });

  // --- Mouse: hover to see, click to place, drag to select, grab to move -----------------

  /** Show (or stop showing) what a press would pick up. */
  function setHover(unit) {
    const same = hover && unit && hover.row === unit.row && hover.start === unit.start && hover.end === unit.end;
    if (same || (!hover && !unit)) return;
    hover = unit;
    el.classList.toggle('can-grab', Boolean(unit));
    hoverBox.classList.remove('pressed');
    if (!unit) { hoverBox.classList.remove('on'); return; }
    placeBox(hoverBox, rectOf(unit.row.nodes.slice(unit.start, unit.end)), 3);
    hoverBox.classList.add('on');
  }

  el.addEventListener('mousemove', (event) => {
    if (readOnly || press || drag) return;
    const node = nodeUnder(event);
    setHover(node ? unitFor(node) : null);
  });
  el.addEventListener('mouseleave', () => { if (!press && !drag) setHover(null); });

  el.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault(); // the hidden textarea keeps the focus
    if (readOnly || drag) return;
    input.focus({ preventScroll: true });

    const pos = positionAt(event.clientX, event.clientY);
    const node = nodeUnder(event);

    if (event.shiftKey) {
      selectBetween(state, state.anchor ?? state.caret, pos);
      render();
      return;
    }
    if (event.detail >= 2 && node) { // double-click: select the piece under the pointer
      const unit = grabUnit(state.root, node.id);
      if (unit) {
        state.anchor = { row: unit.row, i: unit.start };
        state.caret = { row: unit.row, i: unit.end };
        render();
      }
      return;
    }

    press = { x: event.clientX, y: event.clientY, pos, node, moved: false, selecting: false };
    if (hover) hoverBox.classList.add('pressed');
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  });

  function onMouseMove(event) {
    if (!press) return;
    if (!press.moved) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD) return;
      press.moved = true;
      const unit = press.node ? unitFor(press.node) : null;
      if (unit) beginDrag(unit, event);
      else press.selecting = true;
    }
    if (drag) updateDrag(event);
    else if (press.selecting) {
      selectBetween(state, press.pos, positionAt(event.clientX, event.clientY));
      render();
    }
  }

  function stopListening() {
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    press = null;
  }

  function onMouseUp() {
    const wasPress = press;
    stopListening();
    if (drag) { endDrag(true); return; }
    if (wasPress && !wasPress.moved) {
      state.anchor = null;
      state.caret = wasPress.pos;
      render();
    }
  }

  // --- Grasping ------------------------------------------------------------------------
  //
  // Picking a piece up asks the model for every state it could be dropped into.
  // Each candidate is typeset once, off screen, to learn where the piece would
  // sit in it. While the piece is carried, the editor shows whichever candidate
  // puts it nearest the pointer; letting go keeps that state.

  function beginDrag(unit, event) {
    const pieces = unit.row.nodes.slice(unit.start, unit.end);
    const grabbed = rectOf(pieces);
    const origin = el.getBoundingClientRect();
    const candidates = moveCandidates(state.root, unit);

    for (const candidate of candidates) {
      measureMath.innerHTML = treeToMathML(candidate.root);
      const landed = rectOf(candidate.ids.map((id) => findNode(candidate.root, id)).filter(Boolean), measureMath);
      candidate.x = centre(landed).x - origin.left;
      candidate.y = centre(landed).y - origin.top;
    }
    measureMath.innerHTML = '';

    // The piece that follows the pointer starts exactly where it was picked up,
    // then lifts off the line.
    const ghost = h('div', { class: 'mq-ghost' });
    ghost.innerHTML = treeToMathML({ id: 0, nodes: pieces });
    ghost.style.fontSize = getComputedStyle(math).fontSize;
    document.body.append(ghost);
    const size = ghost.getBoundingClientRect();
    const from = centre(grabbed);
    ghost.style.left = `${from.x - size.width / 2}px`;
    ghost.style.top = `${from.y - size.height / 2}px`;
    void ghost.offsetWidth;
    ghost.classList.add('lifted');

    drag = {
      candidates,
      ghost,
      width: size.width,
      height: size.height,
      same: candidates.findIndex((c) => c.same),
      current: -1,
      landing: grabbed,
      settling: false,
      lastX: event.clientX,
      tiltTimer: 0,
      // Where inside the piece it was grabbed, so it doesn't jump to the pointer.
      dx: event.clientX - from.x,
      dy: event.clientY - from.y,
    };
    el.classList.add('dragging');
    document.body.classList.add('mq-dragging');
    setHover(null);
    showCandidate(drag.same, false);
  }

  function updateDrag(event) {
    if (drag.settling) return;
    const cx = event.clientX - drag.dx;
    const cy = event.clientY - drag.dy;
    drag.ghost.style.left = `${cx - drag.width / 2}px`;
    drag.ghost.style.top = `${cy - drag.height / 2}px`;

    // Lean into the direction of travel, and straighten when it stops.
    if (!reducedMotion.matches) {
      const speed = event.clientX - drag.lastX;
      drag.ghost.style.rotate = `${Math.max(-4, Math.min(4, speed * 0.3))}deg`;
      clearTimeout(drag.tiltTimer);
      drag.tiltTimer = setTimeout(() => { if (drag) drag.ghost.style.rotate = '0deg'; }, 80);
    }
    drag.lastX = event.clientX;

    const origin = el.getBoundingClientRect();
    let best = drag.same;
    let bestDistance = Infinity;
    drag.candidates.forEach((candidate, k) => {
      const d = Math.hypot(cx - origin.left - candidate.x, cy - origin.top - candidate.y);
      if (d < bestDistance) { bestDistance = d; best = k; }
    });
    const far = bestDistance > FAR;
    drag.ghost.classList.toggle('far', far);
    if (far) best = drag.same;
    if (best !== drag.current) showCandidate(best, true);
  }

  /** Typeset a candidate; glide everything that moved, and the landing slot with it. */
  function showCandidate(index, animate) {
    const candidate = drag.candidates[index];
    const were = animate ? positions() : null;
    drag.current = index;
    render(candidate.root, new Map(candidate.ids.map((id) => [id, 'mq-landing'])));
    drag.landing = rectOf(candidate.ids.map((id) => findNode(candidate.root, id)).filter(Boolean));
    placeBox(landBox, drag.landing, 3);
    landBox.classList.add('on');
    if (were) glideFrom(were, 150);
  }

  /** Let go: the piece settles into its landing place (or back home), then the state is kept. */
  function endDrag(keep) {
    if (!drag || drag.settling) return;
    const d = drag;
    d.settling = true;
    clearTimeout(d.tiltTimer);
    stopListening();
    if (!keep && d.current !== d.same) showCandidate(d.same, true);
    const candidate = d.candidates[d.current];

    const finish = () => {
      d.ghost.remove();
      landBox.classList.remove('on');
      el.classList.remove('dragging');
      document.body.classList.remove('mq-dragging');
      drag = null;
      if (!keep || candidate.same) { render(); return; }
      edit(() => {
        state.root = candidate.root;
        state.anchor = null;
        const row = findRow(state.root, candidate.caret.rowId) ?? state.root;
        state.caret = { row, i: Math.min(candidate.caret.i, row.nodes.length) };
        return true;
      }, { glide: 'never' });
    };

    if (reducedMotion.matches) { finish(); return; }
    const now = centre(d.ghost.getBoundingClientRect());
    const home = centre(d.landing);
    d.ghost.style.rotate = '0deg';
    d.ghost.classList.remove('lifted', 'far');
    const settle = d.ghost.animate(
      [{ translate: '0 0' }, { translate: `${home.x - now.x}px ${home.y - now.y}px` }],
      { duration: 150, easing: EASE, fill: 'forwards' },
    );
    settle.finished.then(finish, finish);
  }

  render();
  // Overlays are measured, so re-measure whenever the editor is laid out afresh
  // (first attached to the page, window resized, fonts arrived).
  new ResizeObserver(() => { if (!drag) drawOverlay(); }).observe(el);
  ready = true;

  return {
    el,
    input,
    /** The answer in linear syntax. */
    get value() { return toLinear(state.root); },
    get isEmpty() { return isEmpty(state); },
    get hasEmptySlot() { return hasEmptySlot(state); },
    /** Which kind of box the caret is in: 'exponent', 'denominator' …, or null on the main line. */
    get context() {
      const row = state.caret.row;
      const owner = row.parent;
      if (!owner) return null;
      if (owner.k === 'frac') return owner.rows[0] === row ? 'numerator' : 'denominator';
      if (owner.k === 'paren') return owner.open === '|' ? 'bars' : owner.open === '⟨' ? 'vector' : 'parentheses';
      return CONTEXT[owner.k] ?? null;
    },

    setValue(text) {
      setContent(state, text);
      undoStack = [];
      redoStack = [];
      render();
    },
    /** Type as if on the keyboard (used by the key dock). */
    type(text) { return edit(() => typeText(state, text)); },
    /** Type at the very end of the answer. */
    typeAtEnd(text) {
      return edit(() => {
        state.anchor = null;
        state.caret = { row: state.root, i: state.root.nodes.length };
        return typeText(state, text);
      });
    },
    /** Replace the whole answer, undoably. */
    replace(text) { return edit(() => { setContent(state, text); return true; }, { glide: 'never' }); },
    /** Step out of the box the caret is in (what Space does). */
    stepOut() {
      if (readOnly) return;
      typeChar(state, ' ');
      render();
    },

    setReadOnly(value) {
      readOnly = Boolean(value);
      input.disabled = readOnly;
      el.classList.toggle('readonly', readOnly);
      if (readOnly) { el.classList.remove('focused'); setHover(null); }
      drawOverlay();
    },
    focus() { input.focus({ preventScroll: false }); },
    /** Recompute overlays after the layout around the editor changed. */
    refresh: drawOverlay,
  };
}
