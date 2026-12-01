// Electron main process: one window, a tiny static file protocol, and the few
// privileged operations the page cannot do itself (files, dialogs, PDF).
// Everything mathematical runs in the page; this file stays thin on purpose.

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, shell } from 'electron';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStore } from './store.js';
import { seal, unseal, sign, verify, shortCode } from './seal.js';
import { embedRecord, extractRecord } from './pdf.js';
import { readZip } from './zip.js';
import { parseCanvasFileName } from '../core/canvas.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const ORIGIN = 'app://tangent';
const STATIC_ROOTS = {
  renderer: path.join(ROOT, 'src', 'renderer'),
  core: path.join(ROOT, 'src', 'core'),
  assets: path.join(ROOT, 'assets'),
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

const THEME = {
  light: { background: '#fbfaf7', symbol: '#1c1b19' },
  dark: { background: '#161513', symbol: '#ece9e2' },
};
const theme = () => (nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light);

// --- Footprint -------------------------------------------------------------
// The app is static text and math, so it draws in software. Measured on an
// open assignment, this one line takes total private memory from about 243 MB
// to about 148 MB (the GPU process alone drops from 111 MB to 19 MB). Other
// commonly suggested switches (V8 lite mode, disabling background features)
// made no measurable difference and are deliberately not used. See README.
app.disableHardwareAcceleration();

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

/** An assignment file passed on the command line (a double-click on a .hwx file). */
const assignmentArg = (argv) => argv.slice(1).find((a) => !a.startsWith('-') && /\.hwx$/i.test(a)) ?? null;

/** @type {BrowserWindow|null} */
let win = null;
let store;
let launchFile = assignmentArg(process.argv);
const writtenPaths = new Set(); // files this session saved, the only ones "Show in folder" may reveal

async function serveStatic(request) {
  const url = new URL(request.url);
  const match = /^\/(renderer|core|assets)\/(.+)$/.exec(decodeURIComponent(url.pathname));
  if (url.host !== 'tangent' || !match) return new Response(null, { status: 404 });
  const base = STATIC_ROOTS[match[1]];
  const file = path.resolve(base, match[2]);
  if (!file.startsWith(base + path.sep)) return new Response(null, { status: 403 });
  try {
    const body = await fs.readFile(file);
    const headers = { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' };
    if (file.endsWith('.html')) headers['content-security-policy'] = CSP;
    return new Response(body, { headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function createWindow() {
  const colors = theme();
  win = new BrowserWindow({
    width: 1120,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    show: false,
    backgroundColor: colors.background,
    title: 'Tangent',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? false : { color: colors.background, symbolColor: colors.symbol, height: 44 },
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      webgl: false,
      devTools: !app.isPackaged,
      v8CacheOptions: 'code',
    },
  });

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });

  // The page is a fixed local document: it never navigates and never opens windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  win.loadURL(`${ORIGIN}/renderer/index.html`);
}

nativeTheme.on('updated', () => {
  if (!win || process.platform === 'darwin') return;
  const colors = theme();
  win.setTitleBarOverlay({ color: colors.background, symbolColor: colors.symbol, height: 44 });
  win.setBackgroundColor(colors.background);
});

// --- IPC -------------------------------------------------------------------

/** Register a handler that only answers our own page. */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('Forbidden');
    return fn(event, ...args);
  });
}

/** Stored packages keep their key sealed; the page gets it opened. */
function open(pkg) {
  if (!pkg || pkg.format !== 'tangent-assignment' || !Array.isArray(pkg.problems)) {
    throw new Error('That file isn’t a Tangent assignment.');
  }
  const { sealed, ...rest } = pkg;
  if (sealed) rest.key = unseal(sealed);
  return rest;
}

function close(pkg) {
  const { key, sealed, ...rest } = pkg;
  if (key) rest.sealed = seal(key);
  return rest;
}

/**
 * Whose build this is: a line of text and, if the school has supplied one, its
 * logo. Both live in assets/brand so they can be changed without touching code.
 */
async function readBrand() {
  const dir = path.join(ROOT, 'assets', 'brand');
  try {
    const brand = JSON.parse(await fs.readFile(path.join(dir, 'brand.json'), 'utf8'));
    const files = await fs.readdir(dir);
    const find = (names) => {
      const name = names.find((n) => files.includes(n));
      return name ? `../assets/brand/${name}` : null;
    };
    return {
      line: String(brand.line ?? ''),
      logo: find(['logo.svg', 'logo.png']),
      logoDark: find(['logo-dark.svg', 'logo-dark.png']), // a separate file for dark mode, if supplied
      // What the logo file itself looks like: "light" (white, made for dark
      // backgrounds), "dark", or "color". The page flips a one-colour mark so it
      // reads on whichever theme is showing.
      tone: ['light', 'dark'].includes(brand.logoTone) ? brand.logoTone : 'color',
    };
  } catch {
    return null;
  }
}

async function readSamples() {
  const dir = path.join(ROOT, 'samples');
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.hw')).sort();
  return Promise.all(names.map(async (name) => ({ name, text: await fs.readFile(path.join(dir, name), 'utf8') })));
}

async function importAssignment(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file isn’t a Tangent assignment.');
  }
  const pkg = open(parsed);
  await store.saveAssignment({ ...close(pkg), addedAt: Date.now() });
  return pkg;
}

/** Read and import an assignment file; a problem becomes a message, not a crash. */
async function openAssignmentFile(filePath) {
  try {
    return { pkg: await importAssignment(await fs.readFile(filePath, 'utf8')) };
  } catch (error) {
    return { error: `Couldn’t open ${path.basename(filePath)}: ${error.message}` };
  }
}

const documents = (name) => path.join(app.getPath('documents'), name);
const fileName = (s, fallback) => String(s ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim().slice(0, 120) || fallback;

function registerIpc() {
  handle('boot', async () => {
    const file = launchFile;
    launchFile = null; // only the first page load opens it
    return {
      version: VERSION,
      platform: process.platform,
      profile: await store.profile(),
      recents: await store.recents(),
      samples: await readSamples(),
      brand: await readBrand(),
      opened: file ? await openAssignmentFile(file) : null,
    };
  });

  handle('profile:save', (_e, profile) => store.saveProfile({
    name: String(profile?.name ?? '').slice(0, 120),
    id: String(profile?.id ?? '').slice(0, 120),
  }));

  handle('recents', () => store.recents());

  // Assignments -------------------------------------------------------------
  handle('assignment:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Open assignment',
      properties: ['openFile'],
      filters: [{ name: 'Tangent assignment', extensions: ['hwx'] }],
    });
    if (canceled || !filePaths[0]) return null;
    return importAssignment(await fs.readFile(filePaths[0], 'utf8'));
  });

  handle('assignment:import', (_e, text) => importAssignment(String(text)));

  handle('assignment:load', async (_e, id) => {
    const pkg = await store.assignment(id);
    return pkg ? open(pkg) : null;
  });

  handle('assignment:put', async (_e, pkg) => {
    await store.saveAssignment({ ...close(open(pkg)), addedAt: Date.now() });
  });

  handle('assignment:remove', (_e, id) => store.remove(id));

  handle('progress:load', (_e, id) => store.progress(id));
  handle('progress:save', (_e, id, data) => store.saveProgress(id, data));

  // Export for Canvas -------------------------------------------------------
  handle('submission:sign', (_e, submission) => {
    const signature = sign(submission);
    return { signature, code: shortCode(signature) };
  });

  handle('submission:export', async (event, { suggestedName, submission }) => {
    const pdf = await event.sender.printToPDF({
      pageSize: 'Letter',
      printBackground: false, // ink on white paper, whatever theme the app is in
      generateTaggedPDF: true, // requested, but the output had no structure tree in testing (see README)
      margins: { top: 0.7, bottom: 0.8, left: 0.85, right: 0.85 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;font:8px sans-serif;color:#888;text-align:center">' +
        '<span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });

    let out = pdf;
    let embedded = true;
    try {
      out = embedRecord(pdf, { submission, signature: sign(submission) });
    } catch {
      embedded = false; // still a perfectly readable PDF; it just can't be batch-graded
    }

    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save submission',
      defaultPath: documents(fileName(suggestedName, 'submission.pdf')),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    await fs.writeFile(filePath, out);
    writtenPaths.add(filePath);
    return { path: filePath, embedded };
  });

  handle('reveal', (_e, filePath) => {
    if (writtenPaths.has(filePath)) shell.showItemInFolder(filePath);
  });

  // Instructor --------------------------------------------------------------
  handle('source:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Open assignment source',
      properties: ['openFile'],
      filters: [{ name: 'Assignment source', extensions: ['hw', 'txt'] }],
    });
    if (canceled || !filePaths[0]) return null;
    writtenPaths.add(filePaths[0]); // chosen by the user, so "Save" may write back to it
    return { path: filePaths[0], text: await fs.readFile(filePaths[0], 'utf8') };
  });

  handle('source:save', async (_e, { path: target, text, suggestedName }) => {
    let filePath = target && writtenPaths.has(target) ? target : null;
    if (!filePath) {
      const res = await dialog.showSaveDialog(win, {
        title: 'Save assignment source',
        defaultPath: target ?? documents(fileName(suggestedName, 'assignment.hw')),
        filters: [{ name: 'Assignment source', extensions: ['hw'] }],
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      filePath = res.filePath;
    }
    await fs.writeFile(filePath, String(text), 'utf8');
    writtenPaths.add(filePath);
    return { path: filePath };
  });

  handle('publish', async (_e, { suggestedName, pkg }) => {
    const sealedPkg = close(open(pkg));
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Publish assignment for students',
      defaultPath: documents(fileName(suggestedName, 'assignment.hwx')),
      filters: [{ name: 'Tangent assignment', extensions: ['hwx'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    await fs.writeFile(filePath, JSON.stringify(sealedPkg), 'utf8');
    writtenPaths.add(filePath);
    return { path: filePath, hasKey: Boolean(sealedPkg.sealed) };
  });

  handle('submissions:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Add submissions',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Submissions (the zip from your LMS, or PDFs)', extensions: ['zip', 'pdf'] }],
    });
    if (canceled) return [];
    const batches = await Promise.all(filePaths.map(async (filePath) => {
      try {
        return readSubmissions(path.basename(filePath), await fs.readFile(filePath));
      } catch (error) {
        return [{ file: path.basename(filePath), error: error.message }];
      }
    }));
    return batches.flat();
  });

  handle('submissions:read', (_e, files) =>
    (files ?? []).flatMap(({ name, bytes }) => readSubmissions(String(name), Buffer.from(bytes))));

  handle('gradebook:load', () => store.gradebook());
  handle('gradebook:save', (_e, data) => store.saveGradebook(data));

  handle('roster:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Add the gradebook exported from your LMS',
      properties: ['openFile'],
      filters: [{ name: 'Gradebook export', extensions: ['csv'] }],
    });
    if (canceled || !filePaths[0]) return null;
    return { fileName: path.basename(filePaths[0]), text: await fs.readFile(filePaths[0], 'utf8') };
  });

  handle('csv:save', async (_e, { suggestedName, text }) => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save grades for Canvas',
      defaultPath: documents(fileName(suggestedName, 'grades.csv')),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    await fs.writeFile(filePath, String(text), 'utf8');
    writtenPaths.add(filePath);
    return { path: filePath };
  });
}

/** A PDF is one submission; a zip (an LMS's "download all") is opened in place. */
function readSubmissions(name, buffer) {
  if (!/\.zip$/i.test(name)) return [parseSubmission(name, buffer)];
  let entries;
  try {
    entries = readZip(buffer, { filter: (entry) => /\.pdf$/i.test(entry) });
  } catch (error) {
    return [{ file: name, error: error.message }];
  }
  if (entries.length === 0) return [{ file: name, error: 'There are no PDFs in this zip.' }];
  return entries.map((entry) => {
    const file = entry.name.split(/[\\/]/).pop(); // Windows' own zips use backslashes
    return entry.error ? { file, error: entry.error } : parseSubmission(file, entry.data);
  });
}

function parseSubmission(name, buffer) {
  const canvas = parseCanvasFileName(name);
  const record = extractRecord(buffer);
  if (!record?.submission) return { file: name, canvas, error: 'No embedded answers (not exported by Tangent, or re-saved by another program).' };
  return { file: name, canvas, submission: record.submission, signed: verify(record.submission, record.signature) };
}

// --- Lifecycle ---------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Double-clicking another .hwx while the app is open lands here.
  app.on('second-instance', async (_event, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const file = assignmentArg(argv);
    if (file) win.webContents.send('assignment:opened', await openAssignmentFile(file));
  });

  app.whenReady().then(() => {
    store = createStore(path.join(app.getPath('userData'), 'data'));
    protocol.handle('app', serveStatic);
    registerIpc();

    // No menu bar on Windows/Linux; macOS keeps the standard app and Edit menus
    // so copy/paste and Cmd-Q behave as users expect.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null);

    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
