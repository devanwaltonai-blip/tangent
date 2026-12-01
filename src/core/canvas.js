// Canvas LMS glue: read the file names Canvas produces, write the CSV it imports.
//
// Nothing here talks to Canvas. The app only produces files an instructor
// uploads through Canvas's own Gradebook → Import, so no API key, LTI
// registration or server is involved.

/**
 * Canvas names bulk-downloaded submissions
 *   <sortablename>_<userId>_<attachmentId>_<original file name>
 * and inserts LATE_ after the name for late work. The user id is the value of
 * the "ID" column in the gradebook export, so it identifies the student exactly.
 */
export function parseCanvasFileName(fileName) {
  const m = /^(.+?)_(LATE_)?(\d+)_(\d+)_(.+)$/i.exec(String(fileName));
  if (!m) return null;
  return { sortableName: m[1], late: Boolean(m[2]), userId: m[3], attachmentId: m[4], original: m[5] };
}

const cell = (value) => {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** "Ada Lovelace" -> "Lovelace, Ada" (Canvas's sortable form). */
export function sortableName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2 || name.includes(',')) return String(name ?? '').trim();
  return `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}`;
}

/**
 * Build a CSV in Canvas's gradebook import layout, one column per assignment.
 * This is the fallback for when the instructor has not given the gradebook
 * their LMS's own export to fill in (see gradebook.js, exportGrades).
 *
 * Canvas matches rows to students by the ID columns. We fill "ID" when the
 * file came from a Canvas bulk download, and otherwise fall back to what the
 * student typed: all digits is treated as a SIS user id, anything else as a
 * SIS login id.
 *
 * @param {{title: string, max: number}[]} assignments column headers; Canvas offers to create or match each on import
 * @param {{name: string, canvasUserId?: string, studentId?: string, scores: (number|string)[]}[]} rows
 */
export function toGradebookCsv(assignments, rows) {
  const lines = [
    ['Student', 'ID', 'SIS User ID', 'SIS Login ID', 'Section', ...assignments.map((a) => a.title)],
    ['Points Possible', '', '', '', '', ...assignments.map((a) => a.max)],
  ];
  for (const row of rows) {
    const typed = String(row.studentId ?? '').trim();
    const numeric = /^\d+$/.test(typed);
    lines.push([
      sortableName(row.name),
      row.canvasUserId ?? '',
      numeric ? typed : '',
      numeric ? '' : typed,
      '',
      ...row.scores,
    ]);
  }
  return lines.map((cells) => cells.map(cell).join(',')).join('\r\n') + '\r\n';
}
