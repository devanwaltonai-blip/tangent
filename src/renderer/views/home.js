// Home: open an assignment, pick up where you left off, or try a sample.

import { h, icon, logo, fragment, formatDate } from '../ui/dom.js';
import { compileSource, toPackage } from '../../core/source.js';

const headerValue = (text, key) => new RegExp(`^${key}:\\s*(.+)$`, 'mi').exec(text)?.[1].trim() ?? '';

/** How far along an assignment is, as text and as a fraction for the ring. */
function progressOf(row) {
  const s = row.summary;
  if (!s) return { text: 'Not started', fraction: 0, done: false };
  if (row.feedback === 'instant') return { text: `${s.score} / ${s.max} pts`, fraction: s.max ? s.score / s.max : 0, done: s.done === s.total };
  return { text: `${s.done} of ${s.total} answered`, fraction: s.total ? s.done / s.total : 0, done: s.done === s.total };
}

/** A small ring that fills as the work gets done. */
function ring(fraction, done) {
  const length = 2 * Math.PI * 6;
  const filled = Math.max(0, Math.min(1, fraction)) * length;
  return fragment(
    `<svg class="ring${done ? ' done' : ''}" viewBox="0 0 16 16" aria-hidden="true">` +
    '<circle class="ring-track" cx="8" cy="8" r="6"/>' +
    `<circle class="ring-fill" cx="8" cy="8" r="6" stroke-dasharray="${filled.toFixed(2)} ${length.toFixed(2)}" transform="rotate(-90 8 8)"/></svg>`,
  );
}

export async function homeView(app, _params, root) {
  const { host } = app;
  const recents = await host.recents();
  app.setBar({});

  const open = (run) => async () => {
    try {
      const pkg = await run();
      if (pkg) await app.openAssignment(pkg);
    } catch (error) {
      app.fail(error);
    }
  };
  const pick = open(() => host.pickAssignment());
  app.onOpen = pick; // Ctrl+O

  const openSample = (sample) => open(async () => {
    const model = compileSource(sample.text);
    model.meta.id = `sample-${model.meta.id}`;
    const pkg = toPackage(model);
    await host.putAssignment(pkg);
    return pkg;
  });

  const row = ({ course, title, side, done, lead, onclick }) => h('li', null,
    h('button', { class: 'row-item', type: 'button', onclick },
      lead ?? null,
      h('span', { class: 'row-main' }, course ? h('small', null, course) : null, title),
      h('span', { class: `row-side${done ? ' done' : ''}` }, side),
      icon('forward')));

  const samples = app.boot.samples.map((sample) => ({
    sample,
    course: headerValue(sample.text, 'course'),
    title: headerValue(sample.text, 'title'),
  }));

  const brand = app.boot.brand;
  const mod = app.boot.platform === 'darwin' ? '⌘' : 'Ctrl';

  const column = h('div', { class: 'column home' },
    h('h1', { class: 'wordmark' }, logo(), 'Tangent'),
    h('p', { class: 'tagline' }, 'Calculus homework that typesets itself as you type.'),

    h('button', { class: 'drop', type: 'button', onclick: pick },
      icon('open'),
      h('div', { class: 'drop-text' }, h('b', null, 'Open an assignment'), h('span', null, 'Choose the .hwx file from your course page, or drop it anywhere in this window.')),
      h('kbd', { class: 'drop-key' }, `${mod} O`)),

    recents.length ? [
      h('h2', { class: 'section-label' }, 'Continue'),
      h('ul', { class: 'rows' }, recents.map((r) => {
        const p = progressOf(r);
        const due = r.due ? ` · due ${formatDate(r.due, { month: 'short', day: 'numeric' })}` : '';
        return row({
          course: r.course, title: r.title, side: p.text + due, done: p.done,
          lead: ring(p.fraction, p.done),
          onclick: open(() => host.loadAssignment(r.id)),
        });
      })),
    ] : null,

    h('h2', { class: 'section-label' }, 'Try a sample'),
    h('ul', { class: 'rows' }, samples.map(({ sample, course, title }) =>
      row({ course, title, side: 'Sample', onclick: openSample(sample) }))),

    h('div', { class: 'home-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => app.show('author') }, icon('teach'), 'Instructor tools'),
      app.profile
        ? h('span', null, `${app.profile.name} · `, h('button', {
            class: 'link', type: 'button',
            onclick: async () => { if (await app.askProfile({ editing: true })) app.show('home'); },
          }, 'edit'))
        : h('span', null, `Tangent ${app.boot.version}`)),

    // Whose this is. The line and the logo come from assets/brand, so the school
    // can set its own wording and supply its own approved mark.
    brand?.line ? h('div', { class: 'brand' },
      brand.logo ? h('picture', null,
        brand.logoDark ? h('source', { srcset: brand.logoDark, media: '(prefers-color-scheme: dark)' }) : null,
        h('img', { class: 'brand-logo', src: brand.logo, alt: '', dataset: { tone: brand.logoDark ? 'color' : brand.tone } })) : null,
      h('span', null, brand.line)) : null);

  root.append(column);
}
