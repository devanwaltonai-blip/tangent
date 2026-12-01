// Instructor: the gradebook.
//
// One screen for the whole class. Drop in whatever the LMS gave you (its zip of
// submissions, or loose PDFs); each file knows which assignment and student it
// belongs to and is graded against the key kept here. Open an assignment to
// review answers in groups and give partial credit to a whole group at once.
// When grades should go back, export fills in the LMS's own gradebook file.

import { h, clear, icon, prose, mathFrom, fragment, formatDate, plural } from '../ui/dom.js';
import { compileSource, toPackage } from '../../core/source.js';
import {
  addAssignment, removeAssignment, addSubmissions, setRoster, setCredit,
  computeGradebook, reviewAssignment, exportGrades, rosterStudents,
} from '../../core/gradebook.js';
import { instructorTabs, loadGradebook } from '../ui/instructor.js';

const CREDIT_STEPS = [[0, '0'], [0.5, '½'], [1, '1']];

function listNames(members, limit = 3) {
  const names = members.map((m) => m.name);
  return names.length <= limit ? names.join('; ') : `${names.slice(0, limit).join('; ')} +${names.length - limit} more`;
}

export async function gradeView(app, params, root) {
  const { host } = app;
  const gb = await loadGradebook(host);
  let book = computeGradebook(gb);
  let reviewing = params.review && gb.assignments[params.review] ? params.review : null;

  const body = h('div', { class: 'column wide' });
  const exportButton = h('button', { class: 'btn primary', type: 'button', onclick: () => exportForLms().catch((e) => app.fail(e)) }, icon('export'), 'Export grades');
  const guard = (run) => () => Promise.resolve().then(run).catch((error) => app.fail(error));

  app.setBar({
    back: () => app.show('home'),
    title: instructorTabs(app, 'gradebook'),
    actions: [
      h('button', { class: 'btn', type: 'button', onclick: guard(pickSubmissions) }, icon('plus'), 'Add submissions'),
      exportButton,
    ],
  });

  let flash = null; // the answer group whose credit was just set, to acknowledge it

  /** Something in the gradebook changed: save, recompute, redraw where the reader was. */
  async function changed() {
    await host.saveGradebook(gb);
    book = computeGradebook(gb);
    if (reviewing && !gb.assignments[reviewing]) reviewing = null;
    const top = root.scrollTop;
    render();
    root.scrollTop = top; // redrawing must not throw the page back to the top
  }

  /** Move between the grid and one assignment's review. */
  function go(assignmentId) {
    reviewing = assignmentId;
    render();
    root.scrollTop = 0;
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      body.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 150, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  }

  // --- Putting things in ---------------------------------------------------------

  async function fileSubmissions(results) {
    if (!results.length) return;
    const s = addSubmissions(gb, results);
    await changed();
    const parts = [];
    const filed = s.added + s.replaced;
    if (filed) parts.push(`Filed ${plural(filed, 'submission')}${s.replaced ? ` (${s.replaced} replaced an earlier one)` : ''}.`);
    if (s.older) parts.push(`${plural(s.older, 'file')} ${s.older === 1 ? 'was' : 'were'} an older copy of work already here.`);
    if (s.unreadable.length) parts.push(`${plural(s.unreadable.length, 'file')} had no answers inside.`);
    if (s.unknown.length) parts.push(`Waiting for the key to: ${s.unknown.join(', ')}.`);
    app.toast(parts.join(' ') || 'Nothing new in those files.');
  }

  async function pickSubmissions() {
    await fileSubmissions(await host.pickSubmissions());
  }

  async function addSource(text, name) {
    const model = compileSource(text);
    const errors = model.diagnostics.filter((d) => d.level === 'error');
    if (errors.length || model.problems.length === 0) {
      app.toast(`${name} has ${plural(errors.length || 1, 'problem')} to fix. Open it in Write to see them.`);
      return;
    }
    const outcome = addAssignment(gb, toPackage(model, { withKey: true }));
    await changed();
    app.toast({
      added: `Added ${model.meta.title}.`,
      updated: `Updated the key for ${model.meta.title}. Everything handed in was regraded.`,
      same: `${model.meta.title} is already here, unchanged.`,
    }[outcome]);
  }

  async function pickSource() {
    const file = await host.pickSource();
    if (file) await addSource(file.text, file.path.split(/[\\/]/).pop());
  }

  async function useRoster(fileName, text) {
    const count = setRoster(gb, fileName, text);
    await changed();
    app.toast(`${plural(count, 'student')} on the roster. Grades will be exported in this file’s layout.`);
  }

  async function pickRoster() {
    const file = await host.pickRoster();
    if (file) await useRoster(file.fileName, file.text);
  }

  async function exportForLms() {
    const out = exportGrades(gb, book);
    const base = gb.roster ? gb.roster.fileName.replace(/\.csv$/i, '') : 'grades';
    const res = await host.saveCsv({ suggestedName: `${base} with Tangent scores.csv`, text: out.text });
    if (!res?.path) return;
    const left = out.leftOut.length ? ` Not on the roster, so left out: ${out.leftOut.join('; ')}.` : '';
    app.toast(
      (out.shaped
        ? 'Saved in your LMS’s own layout. Import it where you exported the gradebook.'
        : 'Saved in Canvas’s gradebook layout. Add a roster to get your own LMS’s layout.') + left,
      { label: 'Show in folder', run: () => host.reveal(res.path) });
  }

  app.onFiles = async (files) => {
    const taken = [];
    const subs = files.filter((f) => /\.(pdf|zip)$/i.test(f.name));
    if (subs.length) {
      const payload = await Promise.all(subs.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      await fileSubmissions(await host.readSubmissions(payload));
      taken.push(...subs);
    }
    for (const f of files) {
      if (/\.csv$/i.test(f.name)) { await useRoster(f.name, await f.text()); taken.push(f); }
      else if (/\.(hw|txt)$/i.test(f.name)) { await addSource(await f.text(), f.name); taken.push(f); }
    }
    return taken.length > 0;
  };

  // --- Drawing ---------------------------------------------------------------------

  const notice = (text, action) => h('div', { class: 'gb-notice' }, h('span', null, text),
    action ? h('button', { class: 'btn small', type: 'button', onclick: guard(action.run) }, action.label) : null);

  /** If the source open in Write is ahead of (or missing from) the gradebook, offer it. */
  function draftNotice() {
    if (!app.draft) return null;
    const model = compileSource(app.draft.text);
    if (model.problems.length === 0 || model.diagnostics.some((d) => d.level === 'error')) return null;
    const pkg = toPackage(model, { withKey: true });
    const existing = gb.assignments[pkg.id];
    if (existing && existing.pkg.rev !== pkg.rev) {
      return notice(`The copy of ${model.meta.title} open in Write is a different version from the one in this gradebook.`,
        { label: 'Use it and regrade', run: () => addSource(app.draft.text, model.meta.title) });
    }
    if (!existing && app.draft.path) {
      return notice(`${model.meta.title} is open in Write but not in this gradebook.`,
        { label: 'Add it', run: () => addSource(app.draft.text, model.meta.title) });
    }
    return null;
  }

  function renderGrid() {
    const courses = [...new Set(book.assignments.map((a) => a.course).filter(Boolean))];
    const graded = book.students.some((s) => book.assignments.some((a) => s.cells[a.id]?.ok));
    exportButton.disabled = !graded;

    body.append(
      h('div', { class: 'overline' }, 'Gradebook'),
      h('h1', { class: 'sheet-title' }, courses.length === 1 ? courses[0] : 'All assignments'));

    // Setup line: what the gradebook knows, and the one thing to do next.
    const roster = gb.roster
      ? [h('span', null, `${plural(rosterStudents(gb.roster).length, 'student')} from ${gb.roster.fileName}`),
         h('button', { class: 'link', type: 'button', onclick: guard(pickRoster) }, 'Change')]
      : [h('span', null, 'No roster yet.'),
         h('button', { class: 'link', type: 'button', onclick: guard(pickRoster) }, 'Add the gradebook export from your LMS'),
         h('span', null, 'and grades go back in exactly its layout.')];
    body.append(h('div', { class: 'gb-setup' },
      h('div', { class: 'gb-setup-item' }, roster),
      h('div', { class: 'gb-setup-item' },
        h('span', null, plural(book.assignments.length, 'assignment')),
        h('button', { class: 'link', type: 'button', onclick: guard(pickSource) }, 'Add one from its source'))));

    const draft = draftNotice();
    if (draft) body.append(draft);
    for (const w of book.waiting) {
      body.append(notice(`${plural(w.count, 'submission')} for “${w.title}” ${w.count === 1 ? 'is' : 'are'} waiting: its answer key isn’t in this gradebook.`,
        { label: 'Add its source', run: pickSource }));
    }
    if (book.offRoster.length) {
      body.append(notice(`Not on the roster, so left out of the export: ${book.offRoster.map((s) => s.name).join('; ')}.`));
    }

    if (book.assignments.length === 0) {
      body.append(h('div', { class: 'gb-empty' },
        h('p', { class: 'tagline' }, 'Grade a whole class without opening your LMS’s grader.'),
        h('ol', { class: 'gb-steps' },
          h('li', null, h('b', null, 'Publish an assignment in Write.'), ' Its answer key is kept here automatically.'),
          h('li', null, h('b', null, 'Drop in what students handed in.'), ' The zip your LMS gives you for “download all submissions” works as it is; every PDF files itself under the right student and assignment.'),
          h('li', null, h('b', null, 'Review answers in groups.'), ' Everyone who made the same mistake is one row; give that row partial credit once.'),
          h('li', null, h('b', null, 'Export grades.'), ' Add your LMS’s gradebook export and scores go back in exactly that file.'))));
      return;
    }

    if (book.students.length === 0) {
      body.append(h('button', { class: 'drop gb-drop', type: 'button', onclick: guard(pickSubmissions) },
        icon('open'),
        h('div', null,
          h('b', null, 'Add what students handed in'),
          h('span', null, 'Drop the zip from your LMS’s “download all submissions” anywhere in this window, or choose it. Loose PDFs work too.'))));
    }

    const head = h('tr', null,
      h('th', null, 'Student'),
      book.assignments.map((a) => h('th', { class: 'gb-col' },
        h('button', { class: 'gb-colhead', type: 'button', title: 'Review answers', onclick: () => go(a.id) },
          h('span', { class: 'gb-coltitle' }, a.title),
          h('span', { class: 'gb-colmeta' }, `${a.max} pts · ${a.submitted} in`)))),
      h('th', { class: 'num' }, 'Total'));

    const rows = book.students.map((student) => h('tr', null,
      h('td', null,
        h('div', { class: 'name' }, student.name),
        student.onRoster || !gb.roster ? null : h('div', { class: 'sub' }, 'not on the roster')),
      book.assignments.map((a) => {
        const cell = student.cells[a.id];
        if (!cell) return h('td', { class: 'gb-cell missing' }, '—');
        const notes = [...cell.flags];
        if (cell.late) notes.push('Late');
        if (cell.adjusted) notes.push(`Auto-checked ${cell.automatic}; ${cell.score} with your credit`);
        return h('td', { class: 'gb-cell', title: notes.join('\n') || `${cell.entry.file}` },
          h('span', { class: cell.score >= cell.max ? 'full' : '' }, String(cell.score)),
          cell.adjusted ? h('span', { class: 'gb-badge', 'aria-label': 'includes credit you gave' }, '*') : null,
          cell.flags.length ? h('span', { class: 'gb-dot', 'aria-label': 'needs a look' }) : null);
      }),
      h('td', { class: 'num gb-total' }, `${student.total}`, h('small', null, ` / ${book.totalMax}`))));

    const table = h('table', { class: 'table gb-table' }, h('thead', null, head), h('tbody', null, rows));
    // With many assignments the table scrolls sideways rather than squeezing names away.
    table.style.minWidth = `${240 + 172 * book.assignments.length + 112}px`;
    body.append(h('div', { class: 'gb-scroll' }, table));
    const legend = [];
    if (book.students.some((s) => book.assignments.some((a) => s.cells[a.id]?.adjusted))) {
      legend.push(h('span', null, h('span', { class: 'gb-badge' }, '*'), ' includes credit you gave'));
    }
    if (book.students.some((s) => s.flagged)) {
      legend.push(h('span', null, h('span', { class: 'gb-dot' }), ' needs a look (hover the score for why)'));
    }
    if (legend.length) body.append(h('p', { class: 'gb-legend' }, legend));
  }

  function renderReview() {
    const assignment = book.assignments.find((a) => a.id === reviewing);
    const cells = book.students.map((s) => s.cells[assignment.id]).filter(Boolean);
    const mean = cells.length ? cells.reduce((s, c) => s + c.score, 0) / cells.length : 0;
    const missing = book.students.filter((s) => s.onRoster && !s.cells[assignment.id]).length;
    exportButton.disabled = !cells.length;

    body.append(
      h('button', { class: 'link gb-back', type: 'button', onclick: () => go(null) }, icon('back'), 'All assignments'),
      h('div', { class: 'overline' }, assignment.course || 'Assignment'),
      h('h1', { class: 'sheet-title' }, assignment.title),
      h('div', { class: 'grade-summary' },
        h('div', null, h('b', null, String(cells.length)), 'handed in'),
        gb.roster ? h('div', null, h('b', null, String(missing)), 'missing') : null,
        h('div', null, h('b', null, `${(Math.round(mean * 10) / 10).toFixed(1)} / ${assignment.max}`), 'mean score'),
        assignment.due ? h('div', null, h('b', null, formatDate(assignment.due, { month: 'short', day: 'numeric' })), 'due') : null));

    if (cells.length === 0) {
      body.append(h('p', { class: 'tagline' }, 'Nothing handed in for this one yet.'));
    }

    const review = reviewAssignment(gb, book, assignment.id);
    let lastProblem = null;
    const sheet = h('div', { class: 'sheet gb-review' });
    for (const row of review) {
      let section = lastProblem?.id === row.problem.id ? lastProblem.el : null;
      if (!section) {
        const promptNodes = row.problem.parts.filter((p) => p.kind === 'text').flatMap((p) => prose(p.text));
        section = h('section', { class: 'problem' },
          h('div', { class: 'problem-num' }, `${row.number}.`),
          h('div', { class: 'problem-body' }, h('span', { class: 'problem-points' }, plural(row.problem.points, 'pt')), h('div', { class: 'gb-prompt' }, promptNodes)));
        sheet.append(section);
        lastProblem = { id: row.problem.id, el: section };
      }
      const key = assignment.pkg.key[row.part.id];
      const share = row.answered ? row.correct / row.answered : 0;

      const groups = row.groups.map((g) => {
        let answer;
        if (g.kind === 'none') answer = h('span', { class: 'gb-quiet' }, 'No answer');
        else if (row.part.kind === 'choice') answer = h('span', null, g.sample);
        else if (g.kind === 'correct') answer = mathFrom(key.key);
        else answer = mathFrom(g.sample);

        const tags = [];
        if (g.kind === 'correct' && g.forms > 1) tags.push(`written ${g.forms} ways`);
        if (g.key === 'hint:constant') tags.push('right, but missing + C');
        if (g.key.startsWith('text:')) tags.push('couldn’t be read as math');
        if (g.kind === 'wrong' && g.forms > 1) tags.push(`${g.forms} spellings of the same thing`);

        let credit;
        if (g.kind === 'correct') credit = h('span', { class: 'gb-full' }, icon('check'), 'Full credit');
        else if (g.kind === 'none') credit = h('span', { class: 'gb-quiet' }, '—');
        else {
          credit = h('div', { class: 'seg small', role: 'group', 'aria-label': 'Credit for this answer' },
            CREDIT_STEPS.map(([value, label]) => h('button', {
              class: 'seg-item', type: 'button', 'aria-pressed': String(g.credit === value),
              title: value === 0 ? 'No credit' : value === 1 ? 'Full credit' : 'Half credit',
              onclick: guard(async () => {
                setCredit(gb, assignment.id, row.part.id, g.key, value);
                flash = { field: row.part.id, group: g.key };
                await changed();
              }),
            }, label)));
        }
        const justSet = flash && flash.field === row.part.id && flash.group === g.key;
        return h('div', { class: `gb-group${justSet ? ' flash' : ''}`, dataset: { kind: g.kind } },
          h('div', { class: 'gb-answer' }, answer, tags.map((t) => h('span', { class: 'gb-tag' }, t))),
          h('div', { class: 'gb-who', title: g.members.map((m) => m.name).join('\n') },
            h('b', null, String(g.count)), h('span', null, listNames(g.members))),
          h('div', { class: 'gb-credit' }, credit));
      });

      section.querySelector('.problem-body').append(h('div', { class: 'gb-field' },
        h('div', { class: 'gb-fieldhead' },
          row.part.label ? [mathFrom(row.part.label), fragment('<math><mo>=</mo></math>')] : (row.letter ? h('span', { class: 'gb-quiet' }, `(${row.letter})`) : null),
          h('span', { class: 'gb-share' },
            h('span', { class: 'meter-track' }, (() => { const fill = h('span', { class: 'meter-fill' }); fill.style.width = `${Math.round(share * 100)}%`; return fill; })()),
            row.answered ? `${row.correct} of ${row.answered} correct` : 'no answers yet')),
        groups));
    }
    body.append(sheet);

    body.append(h('div', { class: 'gb-foot' },
      h('button', { class: 'link', type: 'button', onclick: guard(async () => {
        const ok = await app.dialog({
          title: 'Remove from the gradebook?',
          confirm: 'Remove',
          body: h('p', null, `This removes ${assignment.title}, its answer key, the ${plural(cells.length, 'submission')} filed under it and any credit you set. The students’ PDFs themselves are not touched.`),
        });
        if (!ok) return;
        removeAssignment(gb, assignment.id);
        reviewing = null;
        await changed();
      }) }, 'Remove this assignment from the gradebook')));
  }

  function render() {
    clear(body);
    if (reviewing) renderReview(); else renderGrid();
    flash = null;
  }

  app.onOpen = pickSubmissions;

  root.append(body);
  render();
}
