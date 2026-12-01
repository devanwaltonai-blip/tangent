// App shell: one window, four views, no framework.

import { h, clear, icon } from './ui/dom.js';
import { homeView } from './views/home.js';
import { workView } from './views/work.js';
import { authorView } from './views/author.js';
import { gradeView } from './views/grade.js';

const views = { home: homeView, work: workView, author: authorView, grade: gradeView };
const viewEl = document.getElementById('view');
const barEl = document.getElementById('bar');
const toastsEl = document.getElementById('toasts');

const app = {
  host: window.host,
  boot: null,
  profile: null,
  draft: null,     // instructor's open source {path, text}, kept while moving between views
  current: null,
  dispose: null,
  onFiles: null,   // a view may claim dropped files
  onOpen: null,    // what Ctrl+O does in the current view

  async show(name, params = {}) {
    const dispose = this.dispose;
    this.dispose = null;
    this.onFiles = null;
    this.onOpen = null;
    await dispose?.();
    clear(viewEl);
    clear(barEl);
    clear(toastsEl);
    viewEl.scrollTop = 0;
    barEl.classList.remove('scrolled');
    this.current = name;
    this.dispose = (await views[name](this, params, viewEl)) ?? null;
  },

  /** Fill the title bar: optional back button, a title, and actions on the right. */
  setBar({ back, title, actions = [] }) {
    clear(barEl);
    if (back) barEl.append(h('button', { class: 'btn quiet icon', type: 'button', title: 'Back', 'aria-label': 'Back', onclick: back }, icon('back')));
    barEl.append(h('div', { class: 'bar-title' }, title ?? ''));
    barEl.append(h('div', { class: 'bar-spacer' }));
    barEl.append(h('div', { class: 'bar-actions' }, actions));
  },

  toast(text, action) {
    const el = h('div', { class: 'toast', role: 'status' }, h('span', null, text));
    // Leave the way it came in, then go. (The timer is the fallback when
    // animations are off and no "animationend" will arrive.)
    const dismiss = () => {
      if (!el.isConnected || el.classList.contains('leaving')) return;
      el.classList.add('leaving');
      el.addEventListener('animationend', () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 260);
    };
    if (action) el.append(h('button', { type: 'button', onclick: () => { action.run(); dismiss(); } }, action.label));
    toastsEl.append(el);
    setTimeout(dismiss, action ? 9000 : 5000);
  },

  /**
   * A small modal. Resolves with onConfirm's result, or null when dismissed.
   * onConfirm may return false to keep the dialog open (e.g. failed validation).
   */
  dialog({ title, body, confirm = 'OK', cancel = 'Cancel', onConfirm = () => true }) {
    return new Promise((resolve) => {
      let result = null;
      const form = h('form', { method: 'dialog' },
        h('h2', null, title),
        body,
        h('div', { class: 'dialog-actions' },
          cancel ? h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, cancel) : null,
          h('button', { class: 'btn primary', type: 'submit' }, confirm)));
      const dialog = h('dialog', null, form);
      // Focus starts on the first input if there is one, otherwise on the main action.
      (form.querySelector('input') ?? form.querySelector('button[type=submit]')).setAttribute('autofocus', '');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const value = await onConfirm(form);
        if (value === false) return;
        result = value ?? true;
        dialog.close();
      });
      dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
      document.body.append(dialog);
      dialog.showModal();
    });
  },

  /** Ask who the student is. Their id seeds randomized problems, so it comes first. */
  async askProfile({ editing = false } = {}) {
    const name = h('input', { name: 'name', type: 'text', autocomplete: 'off', required: true, value: this.profile?.name ?? '' });
    const id = h('input', { name: 'id', type: 'text', autocomplete: 'off', required: true, spellcheck: 'false', value: this.profile?.id ?? '' });
    const saved = await this.dialog({
      title: editing ? 'Your details' : 'Before you start',
      confirm: editing ? 'Save' : 'Continue',
      body: [
        h('p', null, 'These go on the PDF you hand in, and stay on this computer.'),
        h('label', { class: 'form-row' }, h('span', null, 'Name'), name),
        h('label', { class: 'form-row' }, h('span', null, 'School email or student ID'), id),
      ],
      onConfirm: () => {
        if (!name.value.trim() || !id.value.trim()) return false;
        return { name: name.value.trim(), id: id.value.trim() };
      },
    });
    if (!saved) return null;
    this.profile = saved;
    await this.host.saveProfile(saved);
    return saved;
  },

  async openAssignment(pkg) {
    if (!this.profile && !(await this.askProfile())) return;
    await this.show('work', { pkg });
  },

  fail(error) {
    console.error(error);
    this.toast(String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  },
};

viewEl.addEventListener('scroll', () => barEl.classList.toggle('scrolled', viewEl.scrollTop > 4), { passive: true });

// Files can be dropped anywhere in the window.
let dragDepth = 0;
window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', async (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const files = [...(event.dataTransfer?.files ?? [])];
  if (!files.length) return;
  try {
    if (app.onFiles && (await app.onFiles(files))) return;
    const file = files[0];
    if (/\.hwx$/i.test(file.name)) await app.openAssignment(await app.host.importAssignment(await file.text()));
    else if (/\.(hw|txt)$/i.test(file.name)) { app.draft = { path: null, text: await file.text() }; await app.show('author'); }
    else app.toast('Drop a .hwx assignment here to start working on it.');
  } catch (error) {
    app.fail(error);
  }
});

window.addEventListener('unhandledrejection', (event) => app.fail(event.reason));

// Ctrl+O opens whatever "open" means on the current screen.
window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'o' || !app.onOpen) return;
  if (document.querySelector('dialog[open]')) return;
  event.preventDefault();
  Promise.resolve(app.onOpen()).catch((error) => app.fail(error));
});

/** An assignment file opened from outside the app (double-clicked in a folder). */
async function openFromOutside(result) {
  if (!result) return;
  if (result.error) app.toast(result.error);
  else await app.openAssignment(result.pkg);
}

app.boot = await app.host.boot();
app.profile = app.boot.profile;
document.documentElement.dataset.platform = app.boot.platform;
await app.show('home');
app.host.onAssignmentOpened((result) => openFromOutside(result).catch((error) => app.fail(error)));
await openFromOutside(app.boot.opened);
