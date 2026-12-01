// The student's workspace: one assignment, laid out like a page.

import { h, clear, icon, fragment, prose, mathFrom, formatDate, plural } from '../ui/dom.js';
import { createMathField } from '../ui/mathfield.js';
import { tryParse, freeVariables } from '../../core/parse.js';
import { instantiate, gradeField, buildSubmission } from '../../core/grade.js';

const round2 = (x) => Math.round(x * 100) / 100;
const fieldsOf = (problem) => problem.parts.filter((p) => p.kind !== 'text');
const hasAnswer = (s) => s && s.a !== null && s.a !== undefined && String(s.a).trim() !== '';

export async function workView(app, { pkg }, root) {
  const { host } = app;
  const instant = Boolean(pkg.key);
  const limit = pkg.meta.attempts; // 0 = unlimited

  const saved = await host.loadProgress(pkg.id);
  const state = saved ?? { student: { ...app.profile }, fields: {}, startedAt: Date.now() };
  const values = instantiate(pkg, state.student.id);
  const slot = (id) => (state.fields[id] ??= { text: '', a: null, n: 0, status: '' });

  // --- Saving ---------------------------------------------------------------
  let saveTimer = 0;
  let dirty = false;
  const save = () => {
    clearTimeout(saveTimer);
    if (!dirty) return Promise.resolve();
    dirty = false;
    return host.saveProgress(pkg.id, { ...state, updatedAt: Date.now(), summary: summarize() });
  };
  const touch = () => {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 350);
    updateMeter();
  };

  // --- Scoring ----------------------------------------------------------------
  const attemptsFor = (part) => (part.kind === 'choice' ? 1 : limit);
  const isLocked = (part) => {
    const s = state.fields[part.id];
    if (!s || !instant) return false;
    const max = attemptsFor(part);
    return s.status === 'correct' || (max > 0 && s.n >= max);
  };

  function summarize() {
    let done = 0, total = 0, score = 0, max = 0;
    for (const problem of pkg.problems) {
      const parts = fieldsOf(problem);
      let correct = 0;
      for (const part of parts) {
        total++;
        const s = state.fields[part.id];
        if (instant ? isLocked(part) : hasAnswer(s)) done++;
        if (s?.status === 'correct') correct++;
      }
      score += parts.length ? (problem.points * correct) / parts.length : 0;
      max += problem.points;
    }
    return { done, total, score: round2(score), max: round2(max) };
  }

  // --- Title bar ----------------------------------------------------------------
  const meterText = h('span');
  const meterFill = h('div', { class: 'meter-fill' });
  const exportButton = h('button', { class: 'btn', type: 'button', onclick: () => exportForCanvas().catch((e) => app.fail(e)) }, icon('export'), 'Export for Canvas');

  function updateMeter() {
    const s = summarize();
    meterText.textContent = instant ? `${s.score} / ${s.max} pts` : `${s.done} of ${s.total} answered`;
    meterFill.style.width = `${Math.round(100 * (instant ? s.score / (s.max || 1) : s.done / (s.total || 1)))}%`;
    exportButton.classList.toggle('primary', Object.values(state.fields).some(hasAnswer));
  }

  app.setBar({
    back: () => app.show('home'),
    title: [pkg.meta.course ? `${pkg.meta.course} · ` : '', h('strong', null, pkg.meta.title)],
    actions: [h('div', { class: 'meter' }, meterText, h('div', { class: 'meter-track' }, meterFill)), exportButton],
  });

  // --- The page -------------------------------------------------------------------
  const controls = []; // every field in reading order, for "next field" focus
  const problemEls = new Map();

  const railItems = new Map();

  /** Where a problem stands: done, spent (out of attempts), started, or untouched. */
  const markProblem = (problem) => {
    const parts = fieldsOf(problem);
    const done = instant
      ? parts.length > 0 && parts.every((p) => state.fields[p.id]?.status === 'correct')
      : parts.length > 0 && parts.every((p) => hasAnswer(state.fields[p.id]));
    const spent = instant && !done && parts.every((p) => isLocked(p));
    const started = parts.some((p) => {
      const s = state.fields[p.id];
      return s && (s.n > 0 || String(s.text ?? '').trim() !== '');
    });
    problemEls.get(problem.id).dataset.done = String(instant && done);
    const item = railItems.get(problem.id);
    if (item) item.dataset.state = done ? 'done' : spent ? 'spent' : started ? 'started' : '';
  };

  const focusNext = (after) => {
    const from = controls.findIndex((c) => c.part === after);
    const next = controls.slice(from + 1).find((c) => !isLocked(c.part));
    next?.focus();
  };

  function attemptsNote(part, message) {
    const max = attemptsFor(part);
    const s = slot(part.id);
    const lead = message || 'Not quite.';
    if (!max) return `${lead} Try again.`;
    const left = max - s.n;
    return left > 0 ? `${lead} ${plural(left, 'attempt')} left.` : `${lead} No attempts left.`;
  }

  function mathPart(problem, part) {
    const s = slot(part.id);
    const field = createMathField({
      label: part.label ? mathFrom(part.label, values[problem.id]) : null,
      hint: part.hint,
      value: s.text || (typeof s.a === 'string' ? s.a : ''),
      ariaLabel: `Answer to problem ${problem.id.slice(1)}`,
      checkable: instant,
      onInput(text) {
        s.text = text;
        if (!instant) {
          s.a = text;
          softValidate(text);
        }
        markProblem(problem);
        touch();
      },
      onSubmit(text) {
        if (!instant) { focusNext(part); return; }
        if (isLocked(part)) return;
        if (text === s.a) return; // the same answer again is not a new attempt
        const res = gradeField(pkg, part.id, values[problem.id], text);
        if (res.status === 'empty') return;
        if (res.status === 'invalid') { field.setNote(res.message, 'warn'); return; } // not an attempt
        s.n += 1;
        s.a = text;
        s.status = res.status;
        paint(res.message, true);
        markProblem(problem);
        touch();
        if (res.status === 'correct') focusNext(part);
      },
    });

    // Without a key on this machine we can still catch slips of the keyboard.
    function softValidate(text) {
      const { ast, error } = tryParse(text);
      if (error || !ast) return;
      const allowed = new Set(part.hint?.vars ?? []);
      if (part.hint?.antiderivative) allowed.add('C');
      const stray = [...freeVariables(ast)].filter((v) => !allowed.has(v));
      field.setNote(stray.length ? `“${stray[0]}” isn’t part of this problem.` : '', stray.length ? 'warn' : '');
    }

    /** Show where this answer stands. `fresh` means it was just checked, so acknowledge it. */
    function paint(message = '', fresh = false) {
      if (!instant) return;
      if (s.status === 'correct') field.setResult('correct', s.n === 1 ? 'Correct.' : `Correct on attempt ${s.n}.`, 'ok', { fresh });
      else if (isLocked(part)) field.setResult('locked', attemptsNote(part, message), 'bad', { fresh });
      else if (s.status === 'incorrect' && s.text === s.a) field.setResult('incorrect', attemptsNote(part, message), 'bad', { fresh });
    }

    paint();
    controls.push({ part, focus: () => field.focus() });
    return field.el;
  }

  function choicePart(problem, part) {
    const s = slot(part.id);
    const name = `choice-${part.id}`;
    const note = h('span', { class: 'mf-note', role: 'status' });
    const check = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Check');
    const inputs = part.options.map((option, i) => h('input', { type: 'radio', name, value: String(i), checked: Number(s.text === '' ? -1 : s.text) === i }));
    const el = h('div', { class: 'choice' },
      h('fieldset', { class: 'choice-list', 'aria-label': `Answer to problem ${problem.id.slice(1)}` },
        part.options.map((option, i) => h('label', { class: 'choice-opt' }, inputs[i], h('span', null, prose(option, values[problem.id]).flatMap((p) => [...p.childNodes]))))),
      h('div', { class: 'choice-foot' }, check, note));

    function paint() {
      if (!instant) return;
      if (s.status === 'correct') { el.dataset.status = 'correct'; note.textContent = 'Correct.'; note.dataset.tone = 'ok'; }
      else if (isLocked(part)) { el.dataset.status = 'locked'; note.textContent = 'Not quite. One attempt on multiple choice.'; note.dataset.tone = 'bad'; }
      check.hidden = isLocked(part) || s.text === '';
    }

    el.addEventListener('change', (event) => {
      s.text = event.target.value;
      if (!instant) s.a = Number(s.text);
      paint();
      markProblem(problem);
      touch();
    });
    check.addEventListener('click', () => {
      if (isLocked(part) || s.text === '') return;
      const res = gradeField(pkg, part.id, values[problem.id], Number(s.text));
      s.n += 1;
      s.a = Number(s.text);
      s.status = res.status;
      paint();
      markProblem(problem);
      touch();
    });

    paint();
    controls.push({ part, focus: () => (inputs.find((i) => i.checked) ?? inputs[0]).focus() });
    return el;
  }

  const sheet = h('article', { class: 'sheet' },
    h('header', { class: 'sheet-head' },
      h('div', { class: 'overline' }, pkg.meta.course || 'Assignment'),
      h('h1', { class: 'sheet-title' }, pkg.meta.title),
      h('div', { class: 'sheet-meta' },
        h('span', null, state.student.name),
        pkg.meta.due ? h('span', null, `Due ${formatDate(pkg.meta.due)}`) : null,
        h('span', null, instant
          ? (limit ? `${plural(limit, 'attempt')} per answer` : 'Unlimited attempts')
          : 'Graded after you hand it in'))));

  pkg.problems.forEach((problem, index) => {
    const body = h('div', { class: 'problem-body' },
      h('span', { class: 'problem-points' }, plural(problem.points, 'pt')));
    for (const part of problem.parts) {
      if (part.kind === 'text') body.append(...prose(part.text, values[problem.id]));
      else if (part.kind === 'choice') body.append(choicePart(problem, part));
      else body.append(mathPart(problem, part));
    }
    const el = h('section', { class: 'problem', dataset: { id: problem.id } }, h('div', { class: 'problem-num' }, `${index + 1}.`), body);
    problemEls.set(problem.id, el);
    sheet.append(el);
  });

  // A rail of problem numbers at the window's edge: where you are, what is
  // done, and one click to anywhere.
  const rail = h('nav', { class: 'rail', 'aria-label': 'Problems' }, pkg.problems.map((problem, index) => {
    const item = h('button', {
      class: 'rail-item', type: 'button', title: `Problem ${index + 1}`, 'aria-label': `Go to problem ${index + 1}`,
      onclick: () => problemEls.get(problem.id).scrollIntoView({ behavior: 'smooth', block: 'start' }),
    }, String(index + 1));
    railItems.set(problem.id, item);
    return item;
  }));
  pkg.problems.forEach(markProblem);

  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const [id, item] of railItems) item.toggleAttribute('aria-current', id === entry.target.dataset.id);
    }
  }, { root, rootMargin: '-15% 0px -70% 0px' });
  for (const el of problemEls.values()) watcher.observe(el);

  root.append(h('div', { class: 'column' }, sheet), rail);
  updateMeter();

  // --- Export ---------------------------------------------------------------------
  async function exportForCanvas() {
    await save();
    const summary = summarize();
    const all = pkg.problems.flatMap(fieldsOf);
    // Typed since the last check (or never checked): the export can't count it.
    const pending = (p) => {
      const s = state.fields[p.id];
      return instant && s && !isLocked(p) && p.kind === 'answer' && s.text.trim() !== '' && s.text !== s.a;
    };
    const unchecked = all.filter(pending).length;
    const unanswered = all.filter((p) => !hasAnswer(state.fields[p.id]) && !pending(p)).length;

    const go = await app.dialog({
      title: 'Export for Canvas',
      confirm: 'Save PDF…',
      body: [
        h('p', null, 'This saves one PDF with your answers. Upload it to the assignment in Canvas.'),
        h('ul', { class: 'facts' },
          h('li', null, h('span', null, 'Student'), h('span', null, `${state.student.name} · ${state.student.id}`)),
          instant
            ? h('li', null, h('span', null, 'Score'), h('span', { class: 'big' }, `${summary.score} / ${summary.max}`))
            : h('li', null, h('span', null, 'Answered'), h('span', { class: 'big' }, `${summary.done} of ${summary.total}`)),
          unanswered ? h('li', { class: 'warn' }, h('span', null, 'Not answered'), h('span', null, plural(unanswered, 'answer'))) : null,
          unchecked ? h('li', { class: 'warn' }, h('span', null, 'Typed but not checked'), h('span', null, `${plural(unchecked, 'answer')} won’t count`)) : null),
      ],
    });
    if (!go) return;

    const answers = {};
    for (const part of pkg.problems.flatMap(fieldsOf)) {
      const s = state.fields[part.id];
      answers[part.id] = { a: hasAnswer(s) ? s.a : null, n: s?.n ?? 0 };
    }
    const submission = buildSubmission({
      pkg,
      student: state.student,
      answers,
      claimed: instant ? { score: summary.score, max: summary.max } : null,
      appVersion: app.boot.version,
    });

    const { code } = await host.signSubmission(submission);
    buildPrintSheet({ pkg, state, values, instant, summary, submission, code });
    // Printing lays the page out itself; it only needs the fonts. (Don't wait
    // for an animation frame here: a covered window doesn't produce any.)
    await document.fonts.ready;

    const last = state.student.name.trim().split(/\s+/).pop() || 'submission';
    const result = await host.exportSubmission({ suggestedName: `${pkg.meta.title} - ${last}.pdf`, submission });
    clear(document.getElementById('print'));
    if (result?.path) {
      app.toast('Saved. Upload this PDF to the assignment in Canvas.', { label: 'Show in folder', run: () => host.reveal(result.path) });
    }
  }

  return () => { // leaving the view: stop watching, flush pending changes
    watcher.disconnect();
    return save();
  };
}

/** Fill #print with the page that becomes the PDF. */
function buildPrintSheet({ pkg, state, values, instant, summary, submission, code }) {
  const root = clear(document.getElementById('print'));
  const exported = new Date(submission.exportedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  root.append(h('header', { class: 'ps-head' },
    h('div', null,
      h('div', { class: 'ps-course' }, pkg.meta.course || 'Assignment'),
      h('h1', { class: 'ps-title' }, pkg.meta.title),
      h('div', { class: 'ps-student' }, `${state.student.name} · ${state.student.id}`),
      h('div', { class: 'ps-meta' }, [
        `Exported ${exported}`,
        pkg.meta.due ? `due ${formatDate(pkg.meta.due)}` : null,
        `version ${pkg.rev}`,
        `code ${code}`,
      ].filter(Boolean).join('  ·  '))),
    h('div', { class: 'ps-score' }, instant
      ? [h('b', null, `${summary.score} / ${summary.max}`), h('span', null, 'auto-checked score')]
      : [h('b', null, `${summary.done} / ${summary.total}`), h('span', null, 'answered · not yet graded')])));

  pkg.problems.forEach((problem, index) => {
    const body = h('div');
    let correct = 0;
    const parts = fieldsOf(problem);
    for (const part of problem.parts) {
      if (part.kind === 'text') { body.append(...prose(part.text, values[problem.id])); continue; }
      const s = state.fields[part.id];
      const answered = hasAnswer(s);
      const status = !answered ? 'none' : instant ? (s.status === 'correct' ? 'correct' : 'incorrect') : 'given';
      if (status === 'correct') correct++;
      const verdict = { none: 'No answer', correct: 'Correct', incorrect: 'Incorrect', given: '' }[status];
      const attempts = instant && answered ? ` · ${plural(s.n, 'attempt')}` : '';

      const row = h('div', { class: 'ps-answer', dataset: { s: status } });
      if (part.kind === 'choice') {
        row.append(h('span', null, answered ? part.options[s.a] : '—'));
      } else {
        if (part.label) row.append(mathFrom(part.label, values[problem.id]), fragment('<math><mo>=</mo></math>'));
        row.append(answered ? mathFrom(String(s.a)) : h('span', null, '—'));
      }
      row.append(h('span', { class: 'ps-verdict' }, verdict + attempts));
      if (part.kind === 'answer' && answered) row.append(h('span', { class: 'ps-raw' }, `typed: ${s.a}`));
      body.append(row);
    }
    const earned = instant && parts.length ? round2((problem.points * correct) / parts.length) : null;
    root.append(h('section', { class: 'ps-problem' },
      h('div', { class: 'ps-num' }, `${index + 1}.`),
      body,
      h('div', { class: 'ps-earned' }, earned === null ? `— / ${problem.points}` : `${earned} / ${problem.points}`)));
  });

  root.append(h('footer', { class: 'ps-foot' },
    `Generated by Tangent ${submission.app}. A machine-readable copy of these answers is embedded in this file, so an instructor can re-grade it against the answer key automatically. ` +
    (instant ? 'The score shown was computed on the student’s computer and is confirmed when re-graded.' : 'This assignment is graded by the instructor after submission.')));
}
