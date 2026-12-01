// Instructor: write an assignment as plain text, see it typeset as you type.

import { h, clear, icon, prose, mathFrom, fragment, formatDate, plural } from '../ui/dom.js';
import { compileSource, toPackage, drawParams } from '../../core/source.js';
import { instructorTabs, registerAssignment } from '../ui/instructor.js';

const STARTER = `title: Problem Set 1
course: Calculus I
due: 2027-07-12
attempts: 3
feedback: instant

---
points: 2
Differentiate $f(x) = x^2 sin(x)$.

answer: f'(x) = 2x sin(x) + x^2 cos(x)

---
points: 2
params: a = 2..9
Every student gets a different number here.

$$int(a x^3, x)$$

answer: a x^4/4 + C

---
points: 1
Evaluate $lim((1 - cos(x))/x^2, x, 0)$.

answer: 1/2
`;

const baseName = (p) => (p ? p.split(/[\\/]/).pop() : 'Untitled.hw');

export async function authorView(app, _params, root) {
  const { host } = app;
  app.draft ??= { path: null, text: STARTER };
  const draft = app.draft;
  let model = compileSource(draft.text);
  let timer = 0;

  const textarea = h('textarea', { spellcheck: 'false', 'aria-label': 'Assignment source', wrap: 'soft' });
  textarea.value = draft.text;
  const status = h('div', { class: 'author-status' });
  const preview = h('div', { class: 'column' });
  const publishButton = h('button', { class: 'btn primary', type: 'button', onclick: () => publish().catch((e) => app.fail(e)) }, 'Publish…');

  const errors = () => model.diagnostics.filter((d) => d.level === 'error');

  function setBar() {
    app.setBar({
      back: () => app.show('home'),
      title: [instructorTabs(app, 'write'), h('span', { class: 'bar-file' }, baseName(draft.path))],
      actions: [
        h('button', { class: 'btn quiet', type: 'button', onclick: () => openFile().catch((e) => app.fail(e)) }, 'Open…'),
        h('button', { class: 'btn quiet', type: 'button', onclick: () => saveFile().catch((e) => app.fail(e)) }, 'Save'),
        publishButton,
      ],
    });
  }

  /** Put the caret on a line of the source and bring it into view. */
  function goToLine(line) {
    const lines = textarea.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
    textarea.scrollTop = Math.max(0, (line - 4) * lineHeight);
  }

  /** The answer, shown in the same kind of box a student writes it in. */
  function keyRow(part, values) {
    const options = [
      part.opts.kind,
      part.opts.tol !== undefined ? `within ${part.opts.tol * 100}%` : null,
      part.opts.domain ? `checked on ${part.opts.domain[0]}…${part.opts.domain[1]}` : null,
    ].filter(Boolean);
    return h('div', { class: 'key-row' },
      part.label ? [mathFrom(part.label, values), fragment('<math><mo>=</mo></math>')] : null,
      h('div', { class: 'key-box' },
        mathFrom(part.key, values),
        h('span', { class: 'key-note' }, options.map((o) => h('span', null, o)), h('span', { class: 'key-tag' }, 'Answer key'))));
  }

  function choiceKey(part, values) {
    return h('div', { class: 'choice-list key-choice' }, part.options.map((option, i) =>
      h('div', { class: `choice-opt${i === part.correct ? ' is-key' : ''}` },
        h('span', { class: 'key-radio' }, i === part.correct ? icon('check') : null),
        h('span', null, prose(option, values).flatMap((p) => [...p.childNodes])),
        i === part.correct ? h('span', { class: 'key-tag' }, 'Answer key') : null)));
  }

  function render() {
    const points = model.problems.reduce((s, p) => s + p.points, 0);
    const bad = errors().length;
    clear(status).append(
      h('span', null, `${plural(model.problems.length, 'problem')} · ${plural(points, 'point')}`),
      h('span', null, model.meta.feedback === 'instant'
        ? `Instant feedback · ${model.meta.attempts ? plural(model.meta.attempts, 'attempt') : 'unlimited attempts'}`
        : 'Deferred feedback · answer key stays with you'),
      bad ? h('span', { class: 'bad' }, `${plural(bad, 'problem')} to fix`) : h('span', { class: 'ok' }, 'Ready to publish'));
    publishButton.disabled = bad > 0 || model.problems.length === 0;

    clear(preview);
    if (model.diagnostics.length) {
      preview.append(h('ul', { class: 'issues', 'aria-label': 'Problems in the source' }, model.diagnostics.map((d) =>
        h('li', { dataset: { level: d.level } },
          h('span', { class: 'issue-dot', 'aria-hidden': 'true' }),
          h('button', { class: 'issue-line', type: 'button', title: 'Go to this line', onclick: () => goToLine(d.line) }, `Line ${d.line}`),
          h('span', { class: 'issue-text' }, d.message)))));
    }

    const sheet = h('article', { class: 'sheet' },
      h('header', { class: 'sheet-head' },
        h('div', { class: 'overline' }, model.meta.course || 'Assignment'),
        h('h1', { class: 'sheet-title' }, model.meta.title),
        h('div', { class: 'sheet-meta' }, model.meta.due ? h('span', null, `Due ${formatDate(model.meta.due)}`) : null, h('span', null, 'Preview, with the answer key filled in'))));

    model.problems.forEach((problem, index) => {
      // Show one concrete draw of the randomized parameters, as a student would see it.
      const values = drawParams(problem.params, 'preview');
      const body = h('div', { class: 'problem-body' }, h('span', { class: 'problem-points' }, plural(problem.points, 'pt')));
      for (const part of problem.parts) {
        if (part.kind === 'text') body.append(...prose(part.text, values));
        else if (part.kind === 'choice') body.append(choiceKey(part, values));
        else body.append(keyRow(part, values));
      }
      if (problem.params.length) {
        body.append(h('div', { class: 'params-note' }, 'Randomized per student: ' + problem.params
          .map((p) => `${p.name} ∈ {${p.values.length > 6 ? `${p.values[0]}, …, ${p.values[p.values.length - 1]}` : p.values.join(', ')}}`)
          .join('; ') + `. Shown here with ${Object.entries(values).map(([k, v]) => `${k} = ${v}`).join(', ')}.`));
      }
      sheet.append(h('section', { class: 'problem' }, h('div', { class: 'problem-num' }, `${index + 1}.`), body));
    });
    preview.append(sheet);
  }

  textarea.addEventListener('input', () => {
    draft.text = textarea.value;
    clearTimeout(timer);
    timer = setTimeout(() => { model = compileSource(draft.text); render(); }, 140);
  });
  textarea.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveFile().catch((e) => app.fail(e));
    }
  });

  function load(path, text) {
    draft.path = path;
    draft.text = text;
    textarea.value = text;
    model = compileSource(text);
    setBar();
    render();
  }

  async function openFile() {
    const file = await host.pickSource();
    if (file) load(file.path, file.text);
  }

  async function saveFile() {
    const res = await host.saveSource({ path: draft.path, text: draft.text, suggestedName: `${model.meta.id}.hw` });
    if (!res?.path) return;
    draft.path = res.path;
    setBar();
    app.toast(`Saved ${baseName(res.path)}`);
  }

  async function publish() {
    const res = await host.publish({ suggestedName: `${model.meta.id}.hwx`, pkg: toPackage(model) });
    if (!res?.path) return;
    // The gradebook keeps the key, so submissions can be graded without this file open.
    await registerAssignment(host, toPackage(model, { withKey: true }));
    app.toast(
      (res.hasKey
        ? 'Published. Give students this file.'
        : 'Published without an answer key. Give students this file.') + ' Its key is now in your gradebook.',
      { label: 'Show in folder', run: () => host.reveal(res.path) });
  }

  app.onFiles = async (files) => {
    const file = files.find((f) => /\.(hw|txt)$/i.test(f.name));
    if (!file) return false;
    load(null, await file.text());
    return true;
  };
  app.onOpen = openFile;

  root.append(h('div', { class: 'author' },
    h('div', { class: 'author-source' }, textarea, status),
    h('div', { class: 'author-preview' }, preview)));
  setBar();
  render();

  return () => clearTimeout(timer);
}
