// Local persistence: a handful of small JSON files in the user's app-data folder.
// No database, no background service, nothing leaves the machine.

import fs from 'node:fs/promises';
import path from 'node:path';

const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function createStore(dir) {
  const file = (...parts) => path.join(dir, ...parts);
  const safe = (id) => {
    if (!ID.test(String(id))) throw new Error('Invalid assignment id.');
    return String(id);
  };

  async function readJson(p, fallback = null) {
    try {
      return JSON.parse(await fs.readFile(p, 'utf8'));
    } catch {
      return fallback;
    }
  }

  // Writes to one file are queued and atomic (write to a temp file, then rename),
  // so a crash or two quick saves can never leave half a file behind.
  const queues = new Map();
  function writeJson(p, data) {
    const job = (queues.get(p) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(p), { recursive: true });
        const tmp = `${p}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(data));
        await fs.rename(tmp, p);
      });
    queues.set(p, job);
    return job;
  }

  return {
    profile: () => readJson(file('profile.json')),
    saveProfile: (profile) => writeJson(file('profile.json'), profile),

    assignment: (id) => readJson(file('library', `${safe(id)}.json`)),
    saveAssignment: (pkg) => writeJson(file('library', `${safe(pkg.id)}.json`), pkg),

    progress: (id) => readJson(file('progress', `${safe(id)}.json`)),
    saveProgress: (id, data) => writeJson(file('progress', `${safe(id)}.json`), data),

    // The instructor's gradebook: keys, submissions, roster and credit rules.
    gradebook: () => readJson(file('instructor', 'gradebook.json')),
    saveGradebook: (data) => writeJson(file('instructor', 'gradebook.json'), data),

    async remove(id) {
      await Promise.allSettled([
        fs.rm(file('library', `${safe(id)}.json`), { force: true }),
        fs.rm(file('progress', `${safe(id)}.json`), { force: true }),
      ]);
    },

    /** Assignments the student has opened, most recently touched first. */
    async recents() {
      let names = [];
      try {
        names = (await fs.readdir(file('library'))).filter((n) => n.endsWith('.json'));
      } catch {
        return [];
      }
      const rows = await Promise.all(names.map(async (name) => {
        const id = name.slice(0, -5);
        if (!ID.test(id)) return null;
        const [pkg, progress] = await Promise.all([readJson(file('library', name)), readJson(file('progress', name))]);
        if (!pkg?.meta) return null;
        return {
          id,
          title: pkg.meta.title,
          course: pkg.meta.course,
          due: pkg.meta.due,
          feedback: pkg.meta.feedback,
          summary: progress?.summary ?? null,
          updatedAt: progress?.updatedAt ?? pkg.addedAt ?? 0,
        };
      }));
      return rows.filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
    },
  };
}
