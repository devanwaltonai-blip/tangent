// Pieces shared by the two instructor screens: Write and Gradebook.

import { h } from './dom.js';
import { reviveGradebook, addAssignment } from '../../core/gradebook.js';

/** The Write | Gradebook switch that sits in the title bar. */
export function instructorTabs(app, active) {
  const tab = (id, label, view) => h('button', {
    class: 'seg-item',
    type: 'button',
    role: 'tab',
    'aria-selected': String(active === id),
    onclick: () => { if (active !== id) app.show(view); },
  }, label);
  return h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Instructor tools' },
    tab('write', 'Write', 'author'),
    tab('gradebook', 'Gradebook', 'grade'));
}

export async function loadGradebook(host) {
  return reviveGradebook(await host.loadGradebook());
}

/**
 * Put an assignment and its key into the gradebook (publishing does this), so
 * submissions for it can be graded without finding its source file again.
 * @returns {Promise<'added'|'updated'|'same'>}
 */
export async function registerAssignment(host, pkg) {
  const gb = await loadGradebook(host);
  const outcome = addAssignment(gb, pkg);
  if (outcome !== 'same') await host.saveGradebook(gb);
  return outcome;
}
