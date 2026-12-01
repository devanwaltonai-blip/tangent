// Records the footage for the overview video by driving the real app.
//
//   npx electron video/capture.js            (from the repository root)
//   CAPTURE_OUT=some/dir npx electron video/capture.js
//
// Each "take" is a folder of frames plus a manifest entry saying when every
// frame, mouse position, key press and named moment happened, so the video can
// replay it in true time and line moments up with the narration.
//
// Like the smoke test, it uses a throw-away profile and answers file dialogs
// itself, so it never touches real student data. The class that hands work in
// is made of mathematicians.

import { app, dialog, nativeImage, nativeTheme, BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.env.CAPTURE_OUT ?? path.join(ROOT, 'video', 'public', 'rec'));

// The window is recorded at twice its size, so close-ups stay sharp.
const W = 1120;
const H = 680;
const ZOOM = 2;
const QUALITY = 92;

for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (error) => {
    console.log(`FATAL ${event}: ${error?.stack ?? error}`);
    app.exit(2);
  });
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const work = path.join(os.tmpdir(), 'tangent-capture', stamp);
await fs.mkdir(work, { recursive: true });
await fs.mkdir(OUT, { recursive: true });
app.setPath('userData', path.join(work, 'profile'));

let nextOpen = [];
dialog.showSaveDialog = async (_win, options) => ({ canceled: false, filePath: path.join(work, path.basename(options.defaultPath)) });
dialog.showOpenDialog = async () => ({ canceled: nextOpen.length === 0, filePaths: nextOpen });

const log = (label, value) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Keep drawing while the window sits where nobody is looking at it.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

await import('../src/main/main.js');
nativeTheme.themeSource = 'light';
app.whenReady().then(run);

async function run() {
let win;
for (let i = 0; i < 200 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(10);
const wc = win.webContents;
wc.debugger.attach('1.3');
await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
wc.on('console-message', (event) => { if (event.level === 'error') log('  console', event.message); });

const js = (body) => wc.executeJavaScript(`(async () => { ${body} })()`, true);
const HELPERS = `
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const type = (input, text) => { input.focus(); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const key = (input, k, more = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const enter = (input) => key(input, 'Enter');
  const answer = (input, text) => {
    input.focus();
    key(input, 'a', { ctrlKey: true });
    const data = new DataTransfer();
    data.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };
  const editors = (n) => [...$$('.problem')[n - 1].querySelectorAll('.mq')];
  const byText = (sel, text) => $$(sel).find((b) => b.textContent.includes(text));
  const clickText = (sel, text) => byText(sel, text).click();
  const box = (el) => { const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
`;
const page = (body) => js(HELPERS + body);
const until = async (expr, what, timeout = 10000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await page(`return Boolean(${expr})`).catch(() => false)) return;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const toast = (text, timeout) =>
  until(`$$('.toast').some((t) => t.textContent.includes(${JSON.stringify(text)}))`, `toast "${text}"`, timeout);
const clearToasts = () => page(`document.querySelectorAll('.toast').forEach((t) => t.remove());`);
const rect = (expr) => page(`return box(${expr});`);
const middle = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

// --- The recorder --------------------------------------------------------------
// Frames come from the compositor as it draws them. The newest one is written
// about thirty times a second, stamped with the moment it was taken.
const manifest = { width: W, height: H, zoom: ZOOM, takes: {}, stills: {} };
let take = null;
let pending = null;
let lastKept = 0;
// Every other frame of a 60 Hz display is kept as it arrives. (A timer cannot
// pace this: Windows timers tick every 15.6 ms, so "33 ms" would become 47.)
wc.beginFrameSubscription(false, (image) => {
  if (!take) return;
  const t = performance.now();
  if (t - lastKept >= 30) { lastKept = t; pending = null; keep(image); } else pending = image;
});
const now = () => Math.round(performance.now() - take.t0);
// Encoding a frame takes longer than a frame lasts, so while a take is running
// the pixels are only copied and packed (on the thread pool); they become JPEGs
// once the take is over.
const keep = (image) => {
  const { width, height } = image.getSize();
  const frame = { t: now(), file: `${take.name}/${String(take.frames.length).padStart(4, '0')}.jpg` };
  take.frames.push(frame);
  const raw = image.toBitmap();
  take.packed.push(new Promise((resolve, reject) => {
    zlib.deflateRaw(raw, { level: 1 }, (error, data) => (error ? reject(error) : resolve({ frame, data, width, height })));
  }));
};
// The frame that ends a movement may be one of the skipped ones: pick it up once things go quiet.
setInterval(() => {
  if (!take || !pending || performance.now() - lastKept < 40) return;
  const image = pending;
  pending = null;
  lastKept = performance.now();
  keep(image);
}, 15);

const pointer = { x: W - 120, y: H - 90, down: false };
const logPointer = () => { if (take) take.cursor.push({ t: now(), x: Math.round(pointer.x * 10) / 10, y: Math.round(pointer.y * 10) / 10, d: pointer.down ? 1 : 0 }); };

async function start(name) {
  await fs.mkdir(path.join(OUT, name), { recursive: true });
  const first = await wc.capturePage();
  pending = null;
  take = { name, t0: performance.now(), frames: [], packed: [], marks: {}, cursor: [], keys: [], rects: {} };
  keep(first);
  logPointer();
}
const mark = (name) => { take.marks[name] = now(); };
async function stop() {
  await sleep(150);
  if (pending) { keep(pending); pending = null; }
  const done = take;
  take = null;
  const duration = Math.round(performance.now() - done.t0);
  for (const packing of done.packed) {
    const { frame, data, width, height } = await packing;
    const image = nativeImage.createFromBitmap(zlib.inflateRawSync(data), { width, height });
    await fs.writeFile(path.join(OUT, frame.file), image.toJPEG(QUALITY));
  }
  manifest.takes[done.name] = { duration, frames: done.frames, marks: done.marks, cursor: done.cursor, keys: done.keys, rects: done.rects };
  log('take', `${done.name}: ${done.frames.length} frames, ${(duration / 1000).toFixed(1)} s`);
}
async function still(name) {
  await sleep(260);
  await fs.mkdir(path.join(OUT, 'stills'), { recursive: true });
  const image = await wc.capturePage();
  await fs.writeFile(path.join(OUT, 'stills', `${name}.png`), image.toPNG());
  manifest.stills[name] = `stills/${name}.png`;
}

// --- Hands -----------------------------------------------------------------------
// Positions are in the page's own pixels; the window is zoomed, so input is scaled.
const send = (type, more = {}) => wc.sendInputEvent({
  type, x: Math.round(pointer.x * ZOOM), y: Math.round(pointer.y * ZOOM),
  ...(pointer.down ? { button: 'left', modifiers: ['leftButtonDown'] } : {}), ...more,
});
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - ((-2 * p + 2) ** 3) / 2);
async function moveTo(x, y, ms = 500, arc = 0) {
  const from = { x: pointer.x, y: pointer.y };
  const t0 = performance.now();
  for (;;) {
    const p = Math.min(1, (performance.now() - t0) / ms);
    const e = ease(p);
    pointer.x = from.x + (x - from.x) * e;
    pointer.y = from.y + (y - from.y) * e + arc * Math.sin(Math.PI * e);
    send('mouseMove');
    logPointer();
    if (p >= 1) break;
    await sleep(14);
  }
}
async function press() { pointer.down = true; wc.sendInputEvent({ type: 'mouseDown', x: Math.round(pointer.x * ZOOM), y: Math.round(pointer.y * ZOOM), button: 'left', clickCount: 1 }); logPointer(); }
async function release() { pointer.down = false; wc.sendInputEvent({ type: 'mouseUp', x: Math.round(pointer.x * ZOOM), y: Math.round(pointer.y * ZOOM), button: 'left', clickCount: 1 }); logPointer(); }
async function click() { await press(); await sleep(80); await release(); }
async function clickAt(r, ms = 560) { const m = middle(r); await moveTo(m.x, m.y, ms); await sleep(140); await click(); }
function tap(ch, label = ch) {
  wc.sendInputEvent({ type: 'char', keyCode: ch });
  if (take) take.keys.push({ t: now(), k: label });
}
function pressKey(keyCode, label = keyCode) {
  wc.sendInputEvent({ type: 'keyDown', keyCode });
  wc.sendInputEvent({ type: 'keyUp', keyCode });
  if (take) take.keys.push({ t: now(), k: label });
}
async function typeKeys(text, gap = 150) {
  for (const ch of text) { tap(ch); await sleep(gap); }
}

try {
  await until(`document.querySelector('.home')`, 'home view');
  // The public build carries no school line; make sure the footage has none either.
  await wc.insertCSS('.brand { display: none !important; }');
  win.setPosition(Number(process.env.CAPTURE_X ?? 40), 0);
  win.setContentSize(W * ZOOM, H * ZOOM);
  wc.setZoomFactor(ZOOM);
  await sleep(600);
  await page(`await document.fonts.ready;`);
  const viewport = await page(`return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio };`);
  log('viewport', viewport);
  manifest.width = viewport.w;
  manifest.height = viewport.h;
  await still('home-first-run');

  // --- Instructor: write (and type one problem live) ------------------------------
  const sampleSource = path.join(ROOT, 'samples', 'calc1-limits-derivatives.hw');
  nextOpen = [sampleSource];
  await page(`clickText('.home-foot .btn', 'Instructor tools');`);
  await until(`document.querySelector('.author textarea')`, 'author view');
  await page(`clickText('.bar .btn', 'Open');`);
  await until(`document.querySelector('.author textarea').value.includes('Limits and Derivatives')`, 'source loaded');
  // Take the second problem out; it is typed back in on camera.
  const typed = await page(`const t = document.querySelector('.author textarea');
    const full = t.value;
    const from = full.indexOf('---\\npoints: 1\\nparams: a = 2..9');
    const to = full.indexOf('---', from + 3);
    window.__full = full;
    type(t, full.slice(0, from) + full.slice(to));
    t.setSelectionRange(from, from);
    t.scrollTop = 0;
    return { block: full.slice(from, to), from, crlf: full.includes('\\r') };`);
  log('author', { typing: typed.block.length, from: typed.from, crlf: typed.crlf });
  await until(`$$('.author-preview .problem').length === 8`, 'preview without the problem');
  await sleep(500);

  pointer.x = 700; pointer.y = 430;
  await start('author');
  await sleep(500);
  mark('typing');
  for (const ch of typed.block) {
    wc.insertText(ch);
    await sleep(ch === '\n' ? 80 : 15 + Math.round(Math.random() * 16));
  }
  mark('typed');
  await until(`$$('.author-preview .problem').length === 9 && !document.querySelector('.issues li')`, 'preview with the new problem');
  const same = await page(`return document.querySelector('.author textarea').value === window.__full;`);
  log('author', `source matches the sample again: ${same}`);
  await sleep(900);
  take.rects.params = await page(`const t = document.querySelector('.author textarea'); const cs = getComputedStyle(t);
    const lineHeight = parseFloat(cs.lineHeight); const line = t.value.slice(0, t.value.indexOf('params: a = 2..9')).split('\\n').length - 1;
    const b = t.getBoundingClientRect();
    return { x: b.left + parseFloat(cs.paddingLeft) - 6, y: b.top + parseFloat(cs.paddingTop) + line * lineHeight - t.scrollTop, w: 150, h: lineHeight };`);
  take.rects.note = await rect(`$$('.author-preview .params-note')[0]`);
  take.rects.problem = await rect(`$$('.author-preview .problem')[1]`);
  mark('publish');
  await clickAt(await rect(`byText('.bar .btn', 'Publish')`));
  await toast('Published');
  mark('published');
  await sleep(1900);
  await stop();
  await clearToasts();
  await still('author');

  const hwx = (await fs.readdir(work)).find((n) => n.endsWith('.hwx'));
  const published = JSON.parse(await fs.readFile(path.join(work, hwx), 'utf8'));

  // --- Student: open the published file --------------------------------------------
  await page(`await window.host.importAssignment(${JSON.stringify(JSON.stringify(published))});`);
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  await page(`clickText('.row-item', 'Not started');`);
  await until(`document.querySelector('dialog[open]')`, 'profile dialog');
  await page(`
    const d = document.querySelector('dialog');
    d.querySelector('[name=name]').value = 'Ada Lovelace';
    d.querySelector('[name=id]').value = 'ada_lovelace@student.example.edu';
    d.querySelector('button[type=submit]').click();`);
  await until(`document.querySelector('.sheet .problem')`, 'assignment');
  const inProblem = (n, k, text) => page(`
    const i = editors(${n})[${k}].querySelector('.mq-input'); answer(i, ${JSON.stringify(text)}); enter(i);`);
  const { instantiate } = await import('../src/core/grade.js');
  const ADA = 'ada_lovelace@student.example.edu';
  const drawn = (id) => { const v = instantiate(published, id); return { a2: v.p2.a, a6: v.p6.a }; };
  const sixth = (a6) => `2*${a6} x e^(${a6} x^2)`;
  await inProblem(1, 0, '6');
  await inProblem(2, 0, String(drawn(ADA).a2));
  await inProblem(3, 0, 'DNE');
  await clearToasts();

  // --- Take: typing a fraction and an exponent --------------------------------------
  await page(`document.activeElement.blur(); $$('.problem')[4].scrollIntoView({ block: 'center' });`);
  await sleep(500);
  pointer.x = W - 150; pointer.y = H - 120;
  await start('type');
  take.rects.problem = await rect(`$$('.problem')[4]`);
  take.rects.field = await rect(`editors(5)[0]`);
  await sleep(400);
  mark('click');
  await moveTo(take.rects.field.x + 70, take.rects.field.y + take.rects.field.h / 2, 620);
  await sleep(120);
  await click();
  await sleep(200);
  if (!(await page(`return document.activeElement?.classList.contains('mq-input');`))) {
    log('note', 'the click did not focus the field; focusing it directly');
    await page(`editors(5)[0].querySelector('.mq-input').focus();`);
  }
  await sleep(1500);
  mark('typing');
  await typeKeys('1-2', 190);
  await sleep(1500);
  mark('slash');
  tap('/');
  await sleep(650);
  await typeKeys('(x-1)', 165);
  await sleep(1500);
  mark('caret');
  tap('^');
  await sleep(620);
  tap('2');
  await sleep(700);
  take.rects.dock = await rect(`document.getElementById('dock')`);
  take.rects.chip = await page(`const c = document.querySelector('.dock-chip'); return c && !c.hidden ? box(c) : null;`);
  mark('keys');
  await sleep(3000);
  mark('enter');
  pressKey('Enter', '⏎');
  await sleep(2500);
  const typedValue = await page(`const m = editors(5)[0]; return { value: m.dataset.value, status: m.closest('.mf').dataset.status };`);
  log('type', typedValue);
  await stop();

  // --- Take: picking the math up -----------------------------------------------------
  await page(`document.activeElement.blur(); $$('.problem')[3].scrollIntoView({ block: 'center' });`);
  await sleep(300);
  await page(`const i = editors(4)[0].querySelector('.mq-input'); answer(i, 'cos(x) x^3 + 3x^2 sin(x)');`);
  await sleep(500);
  const pieces = () => page(`const row = editors(4)[0].querySelector('.mq-math math > mrow');
    return { row: box(row), value: editors(4)[0].dataset.value,
      kids: [...row.children].filter((c) => c.dataset.n).map((c) => ({ text: c.textContent, ...box(c) })) };`);
  let p = await pieces();
  log('drag', { start: p.value, kids: p.kids.map((k) => k.text).join(' ') });
  pointer.x = p.row.x + p.row.w + 230; pointer.y = p.row.y + 140;
  await start('drag');
  take.rects.problem = await rect(`$$('.problem')[3]`);
  take.rects.field = await rect(`editors(4)[0]`);
  take.rects.row = p.row;
  await sleep(500);

  // 1. A whole term, taken by its sign, goes to the front.
  const plus = p.kids.find((k) => k.text === '+');
  mark('hover-term');
  await moveTo(plus.x + plus.w / 2, plus.y + plus.h / 2, 600);
  await sleep(700);
  mark('grab-term');
  await press();
  await sleep(260);
  await moveTo(p.row.x - 12, plus.y + plus.h / 2 - 6, 1050, -22);
  await sleep(500);
  mark('drop-term');
  await release();
  await sleep(1400);
  p = await pieces();
  log('drag', { afterTerm: p.value, kids: p.kids.map((k) => k.text).join(' ') });

  // 2. One factor, cos(x), goes behind x³.
  const cos = p.kids.find((k) => k.text === 'c');
  mark('hover-factor');
  await moveTo(cos.x + cos.w / 2 + 14, cos.y + cos.h / 2, 560);
  await sleep(700);
  mark('grab-factor');
  await press();
  await sleep(260);
  await moveTo(p.row.x + p.row.w + 18, cos.y + cos.h / 2 - 6, 950, -20);
  await sleep(500);
  mark('drop-factor');
  await release();
  await sleep(1500);
  p = await pieces();
  log('drag', { afterFactor: p.value });
  mark('enter');
  await page(`editors(4)[0].querySelector('.mq-input').focus();`);
  pressKey('Enter', '⏎');
  await sleep(2400);
  log('drag', await page(`const m = editors(4)[0]; return { value: m.dataset.value, status: m.closest('.mf').dataset.status };`));
  await stop();

  // The rest of the set, off camera.
  await inProblem(6, 0, sixth(drawn(ADA).a6));
  await inProblem(7, 0, '1/4');
  await inProblem(8, 0, '3(t - 1)(t - 3)');
  await inProblem(8, 1, '3');
  await page(`$$('.problem')[8].querySelectorAll('input[type=radio]')[1].click();
              $$('.problem')[8].querySelector('.choice .btn').click();`);
  await sleep(300);
  log('student', await page(`return document.querySelector('.meter span')?.textContent ?? '';`));
  await clearToasts();
  await page(`document.activeElement.blur(); document.getElementById('view').scrollTop = 0;`);
  await sleep(400);
  await still('work');
  await page(`$$('.problem')[3].scrollIntoView({ block: 'start' }); document.getElementById('view').scrollTop -= 24;`);
  await still('work-answers');
  await page(`document.getElementById('view').scrollTop = 0;`);
  await sleep(300);

  // --- Take: one PDF to hand in --------------------------------------------------------
  pointer.x = 620; pointer.y = 420;
  await start('export');
  await sleep(450);
  mark('click');
  await clickAt(await rect(`byText('.bar .btn', 'Export for Canvas')`), 640);
  await until(`document.querySelector('dialog[open]')`, 'export dialog');
  mark('dialog');
  await sleep(1100);
  take.rects.dialog = await rect(`document.querySelector('dialog[open]')`);
  await clickAt(await rect(`document.querySelector('dialog[open] button[type=submit]')`), 560);
  mark('confirm');
  await toast('Upload this PDF', 25000);
  mark('exported');
  await sleep(2000);
  await stop();
  await clearToasts();

  const pdfName = (await fs.readdir(work)).find((n) => n.endsWith('.pdf'));
  log('export', pdfName);

  // --- A small class hands the assignment in ---------------------------------------------
  const base = await fs.readFile(path.join(work, pdfName));
  const { embedRecord, extractRecord } = await import('../src/main/pdf.js');
  const { sign } = await import('../src/main/seal.js');
  const { makeZip } = await import('../test/helpers/zip.js');
  const adaRecord = extractRecord(base);
  const classmate = (name, id, changes, when) => {
    const submission = structuredClone(adaRecord.submission);
    submission.student = { name, id };
    submission.claimed = null;
    submission.exportedAt = when;
    const mine = drawn(id);
    submission.answers.p2a = { a: String(mine.a2), n: 1 };
    submission.answers.p6a = { a: sixth(mine.a6), n: 1 };
    for (const [field, value] of Object.entries(changes)) submission.answers[field] = { a: value, n: 1 };
    return embedRecord(base, { submission, signature: sign(submission) });
  };
  const zipPath = path.join(work, 'submissions.zip');
  await fs.writeFile(zipPath, makeZip([
    { name: 'submissions/lovelaceada_48213_9920311_ProblemSet3.pdf', data: base },
    { name: 'submissions/turingalan_48377_9920355_ProblemSet3.pdf', data: classmate('Alan Turing', 'alan_turing@student.example.edu', { p8b: '1' }, '2027-07-11T09:40:00.000Z') },
    { name: 'submissions/hoppergrace_48400_9920400_ProblemSet3.pdf', data: classmate('Grace Hopper', 'grace_hopper@student.example.edu', { p4a: '3x^2 cos(x)' }, '2027-07-11T10:00:00.000Z') },
    { name: 'submissions/noetheremmy_48500_9920500_ProblemSet3.pdf', data: classmate('Emmy Noether', 'emmy_noether@student.example.edu', { p4a: 'cos(x)*3x^2' }, '2027-07-11T10:05:00.000Z') },
    { name: 'submissions/germainsophie_48700_9920700_ProblemSet3.pdf', data: classmate('Sophie Germain', 'sophie_germain@student.example.edu', { p4a: '3 x^2 cos x', p3a: '0' }, '2027-07-11T10:10:00.000Z') },
    { name: 'submissions/gausscarl_48600_9920600_ProblemSet3.pdf', data: classmate('Carl Gauss', 'carl_gauss@student.example.edu', { p5a: '(x^2 - 2x - 1)/(x - 1)^2' }, '2027-07-11T10:20:00.000Z') },
  ]));
  const rosterPath = path.join(work, 'gradebook-export.csv');
  await fs.writeFile(rosterPath, [
    'Student,ID,SIS User ID,SIS Login ID,Section,Quiz 1 (88001),Problem Set 3 — Limits and Derivatives (88002)',
    'Points Possible,,,,,10,13',
    '"Lovelace, Ada",48213,U100,ada_lovelace@student.example.edu,MATH 101-201,9,',
    '"Turing, Alan",48377,U101,alan_turing@student.example.edu,MATH 101-201,7,',
    '"Hopper, Grace",48400,U102,grace_hopper@student.example.edu,MATH 101-201,10,',
    '"Noether, Emmy",48500,U103,emmy_noether@student.example.edu,MATH 101-201,8,',
    '"Germain, Sophie",48700,U104,sophie_germain@student.example.edu,MATH 101-201,6,',
    '"Gauss, Carl",48600,U105,carl_gauss@student.example.edu,MATH 101-201,9,',
  ].join('\r\n') + '\r\n');

  // --- Take: submissions file themselves ----------------------------------------------------
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  await still('home');
  await page(`clickText('.home-foot .btn', 'Instructor tools');`);
  await until(`document.querySelector('.author textarea')`, 'author view');
  await page(`clickText('.seg-item', 'Gradebook');`);
  await until(`document.querySelector('.gb-table')`, 'gradebook');
  // The roster first, off camera, so the class is already listed when the work arrives.
  nextOpen = [rosterPath];
  await page(`clickText('.gb-setup .link', 'Add the gradebook export');`);
  await toast('on the roster');
  await sleep(300);
  await clearToasts();
  await sleep(500);

  pointer.x = 520; pointer.y = 470;
  nextOpen = [zipPath];
  await start('grade-add');
  await sleep(500);
  mark('click');
  await clickAt(await rect(`byText('.bar .btn', 'Add submissions')`), 620);
  await toast('Filed');
  mark('filed');
  log('gradebook', await page(`return $$('.toast').map((t) => t.textContent).join(' ');`));
  await sleep(2200);
  take.rects.table = await rect(`document.querySelector('.gb-table')`);
  await stop();
  await clearToasts();
  await sleep(300);
  await still('gradebook-before-credit');

  // --- Take: credit for a whole group ------------------------------------------------------------
  await page(`document.querySelector('.gb-colhead').click();`);
  await until(`document.querySelector('.gb-review')`, 'answer review');
  await page(`$$('.gb-field')[3].scrollIntoView({ block: 'center' });`);
  await sleep(600);
  log('review', await page(`return [...$$('.gb-field')[3].querySelectorAll('.gb-group')].map((g) => g.dataset.kind + ':' + g.querySelector('.gb-who').textContent.replace(/\\s+/g, ' ').trim());`));
  pointer.x = 560; pointer.y = 560;
  await start('grade-credit');
  take.rects.field = await rect(`$$('.gb-field')[3]`);
  take.rects.group = await rect(`$$('.gb-field')[3].querySelectorAll('.gb-group')[1]`);
  await sleep(500);
  mark('click');
  await clickAt(await rect(`$$('.gb-field')[3].querySelectorAll('.gb-group')[1].querySelectorAll('.seg-item')[1]`), 700);
  await until(`$$('.gb-field')[3].querySelectorAll('.gb-group')[1].querySelector('.seg-item[aria-pressed="true"]')?.textContent === '½'`, 'credit to apply');
  mark('credited');
  await sleep(1900);
  await stop();
  await still('review');

  // --- Take: scores go back in the gradebook's own file ---------------------------------------------
  await page(`document.querySelector('.gb-back').click();`);
  await until(`document.querySelector('.gb-table')`, 'gradebook');
  await sleep(500);
  await still('gradebook');
  pointer.x = 600; pointer.y = 500;
  await start('grade-export');
  take.rects.table = await rect(`document.querySelector('.gb-table')`);
  await sleep(500);
  mark('click');
  await clickAt(await rect(`byText('.bar .btn', 'Export grades')`), 640);
  await toast('own layout');
  mark('exported');
  log('gradebook', await page(`return $$('.toast').map((t) => t.textContent).join(' ');`));
  await sleep(2200);
  await stop();
  await clearToasts();
  const csvName = (await fs.readdir(work)).find((n) => n.endsWith('.csv') && n !== 'gradebook-export.csv');
  if (csvName) log('exported csv', '\n' + (await fs.readFile(path.join(work, csvName), 'utf8')).trim());

  // --- Dark mode, for the page ------------------------------------------------------------------------
  nativeTheme.themeSource = 'dark';
  await sleep(500);
  await still('gradebook-dark');
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  await page(`$$('.row-item')[0].click();`);
  await until(`document.querySelector('.sheet .problem')`, 'assignment');
  await page(`$$('.problem')[3].scrollIntoView({ block: 'start' }); document.getElementById('view').scrollTop -= 24;`);
  await sleep(300);
  await still('work-dark');
  nativeTheme.themeSource = 'light';

  await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest));
  log('result', 'recorded');
  log('output', OUT);
  app.exit(0);
} catch (error) {
  log('ERROR', error.stack ?? String(error));
  await fs.writeFile(path.join(OUT, 'error.png'), (await wc.capturePage()).toPNG()).catch(() => {});
  await fs.writeFile(path.join(OUT, 'manifest.partial.json'), JSON.stringify(manifest)).catch(() => {});
  app.exit(1);
}
}
