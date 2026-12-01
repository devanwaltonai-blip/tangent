// End-to-end smoke test: drives the real app through the whole loop
//
//   student opens assignment → answers → exports PDF
//   instructor publishes → re-grades that PDF → exports the Canvas CSV
//
// and writes screenshots plus the produced files to an output folder.
//
//   npm run smoke                 (output in the OS temp folder)
//   SMOKE_OUT=some/dir npm run smoke
//
// It uses a throw-away profile directory and answers file dialogs itself, so it
// never touches real student data.

import { app, dialog, nativeTheme, BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Never leave an error dialog waiting on screen: report and quit.
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (error) => {
    console.log(`FATAL ${event}: ${error?.stack ?? error}`);
    app.exit(2);
  });
}

// Each run gets its own new folder; nothing is ever deleted.
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(path.resolve(process.env.SMOKE_OUT ?? path.join(os.tmpdir(), 'tangent-smoke')), stamp);
const started = performance.now();
await fs.mkdir(out, { recursive: true });
app.setPath('userData', path.join(out, 'profile'));

// File dialogs are answered automatically.
let nextOpen = [];
dialog.showSaveDialog = async (_win, options) => ({ canceled: false, filePath: path.join(out, path.basename(options.defaultPath)) });
let openDialogs = 0;
dialog.showOpenDialog = async () => { openDialogs++; return { canceled: nextOpen.length === 0, filePaths: nextOpen }; };

const log = (label, value) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const expect = (condition, message) => {
  if (!condition) failures.push(message);
  log(condition ? '  ok' : '  FAIL', message);
};

// Electron holds back `ready` until this module's top-level awaits finish, so
// the app is loaded here and the test itself runs from the ready callback.
// Keep rendering even if another window covers this one while the test runs.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const marks = { 'script start': started };
await import('../src/main/main.js');
marks['app code loaded'] = performance.now();
if (process.env.SMOKE_THEME) nativeTheme.themeSource = process.env.SMOKE_THEME;
app.whenReady().then(run);

async function run() {
marks['electron ready'] = performance.now();
let win;
for (let i = 0; i < 200 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(10);
const wc = win.webContents;
marks['window created'] = performance.now();
// Behave as the focused window even when the person running this is busy in
// another one: focus and blur events then fire as they would for a real user.
try {
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
} catch (error) {
  log('note', `focus emulation unavailable: ${error.message}`);
}
wc.once('dom-ready', () => { marks['document parsed'] = performance.now(); });
win.once('ready-to-show', () => { marks['first paint'] = performance.now(); });
wc.on('console-message', (event) => { if (event.level === 'error' || event.level === 'warning') log('  console', event.message); });

const js = (body) => wc.executeJavaScript(`(async () => { ${body} })()`, true);
const until = async (expr, what, timeout = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await js(`${HELPERS} return Boolean(${expr})`).catch(() => false)) return;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const toast = (text, timeout) =>
  until(`$$('.toast').some((t) => t.textContent.includes(${JSON.stringify(text)}))`, `toast "${text}"`, timeout);
const clearToasts = () => js(`document.querySelectorAll('.toast').forEach((t) => t.remove());`);
const footprint = async () => {
  const metrics = app.getAppMetrics().map((m) => ({
    type: m.type + (m.serviceName ? `:${m.serviceName.split('.').pop()}` : ''),
    workingSetMB: Math.round(m.memory.workingSetSize / 1024),
    privateMB: m.memory.privateBytes ? Math.round(m.memory.privateBytes / 1024) : null,
  }));
  log('processes', metrics);
  log('memory', {
    processes: metrics.length,
    privateMB: metrics.reduce((s, m) => s + (m.privateMB ?? 0), 0),
    workingSetMB: metrics.reduce((s, m) => s + m.workingSetMB, 0),
  });
};
const shot = async (name) => {
  await sleep(180);
  await fs.writeFile(path.join(out, `${name}.png`), (await wc.capturePage()).toPNG());
};

// Page-side helpers.
const HELPERS = `
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const type = (input, text) => { input.focus(); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const key = (input, k, more = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const enter = (input) => key(input, 'Enter');
  // Put an answer into a math editor the way a paste would: select all, paste linear text.
  const answer = (input, text) => {
    input.focus();
    key(input, 'a', { ctrlKey: true });
    const data = new DataTransfer();
    data.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };
  const editors = (n) => [...$$('.problem')[n - 1].querySelectorAll('.mq')];
  const clickText = (sel, text) => $$(sel).find((b) => b.textContent.includes(text)).click();
`;
const page = (body) => js(HELPERS + body);

try {
  await until(`document.querySelector('.home')`, 'home view');
  marks['home interactive'] = performance.now();
  log('startup (ms since process start)', Object.fromEntries(
    Object.entries(marks).sort((x, y) => x[1] - y[1]).map(([k, v]) => [k, Math.round(v)])));

  // Fonts: the math font must be the real STIX Two Math, with its MATH table.
  const fonts = await page(`
    await document.fonts.ready;
    return { math: document.fonts.check('20px "STIX Two Math"'), text: document.fonts.check('20px "STIX Two Text"'),
             loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family + ' ' + f.weight + ' ' + f.style) };`);
  log('fonts', fonts);
  expect(fonts.math && fonts.text, 'STIX Two Math and STIX Two Text are loaded');
  await shot('01-home');

  const logoLook = () => page(`const img = document.querySelector('.brand-logo');
    if (!img) return null;
    await img.decode().catch(() => {});
    const box = img.getBoundingClientRect();
    return { loaded: img.naturalWidth > 0, width: Math.round(box.width), height: Math.round(box.height),
             filter: getComputedStyle(img).filter, file: img.currentSrc.split('/').pop() };`);
  // The brand line is optional: it is whatever assets/brand/brand.json says, or nothing.
  const brandFile = await fs.readFile(path.join(ROOT, 'assets', 'brand', 'brand.json'), 'utf8').then(JSON.parse).catch(() => null);
  const logoLight = await logoLook();
  log('brand logo (light theme)', logoLight);
  if (logoLight && process.env.SMOKE_THEME !== 'dark') {
    expect(logoLight.loaded && logoLight.height === 34 && (brandFile?.logoTone !== 'light' || /invert/.test(logoLight.filter)),
      'the brand logo loads, and a white one is shown dark on the light theme');
  }
  const homeLook = await page(`return {
    brand: document.querySelector('.brand')?.textContent ?? null,
    logo: Boolean(document.querySelector('.brand-logo')),
    entrance: getComputedStyle(document.querySelector('#view > *')).animationName,
    button: document.querySelector('.home-foot .btn')?.textContent };`);
  log('home', homeLook);
  expect(homeLook.brand === (brandFile?.line || null),
    brandFile?.line ? 'the home screen carries the line from assets/brand' : 'with no brand file, the home screen carries no brand line');
  expect(homeLook.entrance === 'view-in' && homeLook.button === 'Instructor tools', 'screens settle in; Instructor tools is a button');
  const before = openDialogs;
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'o', modifiers: ['control'] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'o', modifiers: ['control'] });
  await sleep(150);
  expect(openDialogs === before + 1, 'Ctrl+O opens the file chooser from the home screen');

  // --- Student ---------------------------------------------------------------
  log('student', 'open the Calculus I sample');
  await page(`clickText('.row-item', 'Limits and Derivatives');`);
  await until(`document.querySelector('dialog[open]')`, 'profile dialog');
  await shot('02-profile');
  await page(`
    const d = document.querySelector('dialog');
    d.querySelector('[name=name]').value = 'Ada Lovelace';
    d.querySelector('[name=id]').value = 'ada_lovelace@student.example.edu';
    d.querySelector('button[type=submit]').click();`);
  await until(`document.querySelector('.sheet .problem')`, 'assignment');

  // SMOKE_FOOTPRINT=1: just measure the app sitting on an open assignment.
  if (process.env.SMOKE_FOOTPRINT) {
    await page(`answer($$('.mq-input')[3], '3x^2 sin(x) + x^3 cos(x)');`);
    await sleep(5000);
    await footprint();
    app.exit(0);
    return;
  }
  await shot('03-assignment');

  // An empty answer box says what an answer to that kind of question looks like.
  const hints = await page(`const m = editors(1)[0];
    m.querySelector('.mq-input').focus();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const shown = getComputedStyle(m, '::before').content;
    document.activeElement.blur();
    return { limit: m.dataset.hint, shown, derivative: editors(4)[0].dataset.hint, number: editors(7)[0].dataset.hint,
             rail: $$('.rail-item').length, railShown: getComputedStyle(document.querySelector('.rail')).display };`);
  log('hints', hints);
  expect(/inf, or DNE/.test(hints.limit) && hints.shown.includes('DNE'), 'a limit’s empty box suggests “a number, inf, or DNE” once you are in it');
  expect(/makes a fraction/.test(hints.derivative) && /exact or decimal/.test(hints.number), 'other kinds of answer get their own hint');
  expect(hints.rail === 9 && hints.railShown !== 'none', 'a rail of the nine problems sits at the window’s edge');

  // Stretchy radicals and big operators prove the font's MATH table is in use.
  const layout = await page(`
    const probe = document.createElement('div');
    probe.innerHTML = '<math display="block"><msqrt><mfrac><mfrac><mi>a</mi><mi>b</mi></mfrac><mfrac><mi>c</mi><mi>d</mi></mfrac></mfrac></msqrt></math><math display="block"><msqrt><mi>x</mi></msqrt></math>';
    document.body.append(probe);
    const [tall, short] = [...probe.querySelectorAll('msqrt')].map((m) => m.getBoundingClientRect().height);
    const family = getComputedStyle(probe.querySelector('math')).fontFamily;
    probe.remove();
    return { tall, short, family };`);
  log('math layout', layout);
  expect(layout.tall > layout.short * 2, 'radical stretches around a tall fraction');

  // Which value did this student draw for the randomized limit?
  const a = await page(`return $$('.problem')[1].querySelector('.display math').textContent.match(/sin\\D*(\\d)/)?.[1];`);
  log('student', `randomized parameter a = ${a}`);
  expect(/^[2-9]$/.test(a ?? ''), 'randomized problem shows a number, not the letter a');

  // Type an answer into field k of problem n and press Enter.
  const inProblem = (n, k, text) => page(`
    const i = editors(${n})[${k}].querySelector('.mq-input'); answer(i, ${JSON.stringify(text)}); enter(i);`);
  await inProblem(1, 0, '6');
  await inProblem(2, 0, a);
  await inProblem(3, 0, 'DNE');
  await inProblem(4, 0, '3x^2 sin(x) - x^3 cos(x)'); // wrong sign: one attempt used
  await inProblem(4, 0, '3x^2 sin(x +');              // typo: must not use an attempt
  await shot('04-typo-not-counted');
  await inProblem(4, 0, 'x^2(3sin x + x cos x)');     // equivalent form: correct on attempt 2
  await inProblem(5, 0, '1 - 2/(x-1)^2');
  await inProblem(7, 0, '0.25');
  await inProblem(8, 0, '3t^2 - 12t + 9');
  await inProblem(8, 1, '1');                         // wrong
  await page(`$$('.problem')[8].querySelectorAll('input[type=radio]')[1].click();
              $$('.problem')[8].querySelector('.choice .btn').click();`);

  // --- The structural editor, driven with real keyboard and mouse events -------
  const tree = await import('../src/core/mathtree.js');
  const { parse } = await import('../src/core/parse.js');
  const { compile } = await import('../src/core/evaluate.js');
  const valueAt = (text, x) => compile(parse(text))({ x });
  const pressKey = (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const editorValue = (n, k = 0) => page(`return editors(${n})[${k}].dataset.value;`);

  win.focus();
  wc.focus();
  await page(`editors(6)[0].querySelector('.mq-input').focus();`);
  await sleep(100);
  const keystrokes = '2*4x e^(4x^2';
  for (const ch of keystrokes) wc.sendInputEvent({ type: 'char', keyCode: ch });
  await sleep(150);
  await page(`$$('.problem')[5].scrollIntoView({ block: 'center' });`);
  await shot('05-typing-with-dock');
  const chipState = () => page(`const c = document.querySelector('.dock-chip'); return { shown: Boolean(c) && !c.hidden, text: c?.textContent ?? '' };`);
  const chip = await chipState();
  expect(chip.shown && /Leave exponent/.test(chip.text), `inside an exponent, a chip above the dock says so and offers the way out (“${chip.text}”)`);

  await page(`$$('#dock .key').at(-1).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));`);
  await shot('05a-how-to-type');
  expect(await page(`return Boolean(document.querySelector('.cheats')) && document.activeElement.classList.contains('mq-input');`),
    'the help panel opens without taking focus from the answer');
  await page(`$$('#dock .key').at(-1).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));`);

  const typedValue = await editorValue(6);
  const model = tree.createState();
  tree.typeText(model, keystrokes);
  log('editor', { keystrokes, value: typedValue });
  expect(typedValue === tree.toLinear(model.root), 'real keystrokes build the same structure as the model');
  const shape = await page(`const m = editors(6)[0].querySelector('.mq-math');
    return { nestedExponent: Boolean(m.querySelector('msup msup')), caret: getComputedStyle(editors(6)[0].querySelector('.mq-caret')).display,
             caretHeight: Math.round(editors(6)[0].querySelector('.mq-caret').getBoundingClientRect().height),
             rowHeight: Math.round(m.querySelector('math > mrow > .mq-strut').getBoundingClientRect().height) };`);
  log('editor shape', shape);
  expect(shape.nestedExponent, 'x^2 inside e^(…) is a real nested exponent on screen');
  expect(shape.caret === 'block' && shape.caretHeight < shape.rowHeight, 'the caret is drawn small, up in the inner exponent');

  // The chip steps out of the inner exponent, → out of the outer one; Backspace steps back in.
  await page(`document.querySelector('.dock-chip').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));`);
  pressKey('Right');
  await sleep(80);
  expect(!(await chipState()).shown, 'back on the main line, the chip is gone');
  for (const ch of '+1') wc.sendInputEvent({ type: 'char', keyCode: ch });
  await sleep(80);
  const afterArrows = await editorValue(6);
  expect(Math.abs(valueAt(afterArrows, 0.3) - valueAt('2*4x e^(4x^2) + 1', 0.3)) < 1e-9, `the chip, then →, leaves both exponents (${afterArrows})`);
  pressKey('Backspace'); pressKey('Backspace');
  await sleep(80);
  pressKey('z', ['control']);
  await sleep(80);
  expect((await editorValue(6)).endsWith('+ 1') === false && (await editorValue(6)).includes('+'), `undo restores one step (${await editorValue(6)})`);
  pressKey('Backspace');
  await sleep(80);
  expect(await editorValue(6) === typedValue, 'backspace returns to what was typed');

  // Can the engine slide MathML boxes? (used to glide pieces during a drag)
  const slides = await page(`const m = editors(6)[0].querySelector('.mq-math mi[data-n]');
    const a = m.getBoundingClientRect().left; m.style.transform = 'translateX(10px)';
    const b = m.getBoundingClientRect().left; m.style.transform = ''; return Math.round(b - a);`);
  log('editor', `a transform moves a MathML box by ${slides}px`);

  // Grab the factor x at the baseline and carry it to the front.
  const grab = await page(`const row = editors(6)[0].querySelector('.mq-math math > mrow');
    const x = [...row.children].find((c) => c.matches('mi[data-n]') && c.textContent === 'x').getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return { x: Math.round(x.left + x.width / 2), y: Math.round(x.top + x.height / 2), left: Math.round(r.left) };`);
  // Pointing at it shows what would be picked up, before anything is pressed.
  wc.sendInputEvent({ type: 'mouseMove', x: grab.x, y: grab.y });
  await sleep(160);
  const pointing = await page(`const m = editors(6)[0]; const box = m.querySelector('.mq-hoverbox').getBoundingClientRect();
    return { on: m.querySelector('.mq-hoverbox').classList.contains('on'), cursor: getComputedStyle(m).cursor, width: Math.round(box.width) };`);
  log('hover', pointing);
  expect(pointing.on && pointing.cursor === 'grab' && pointing.width > 8 && pointing.width < 40,
    'pointing at a piece lights up just that piece and shows a hand');
  await shot('05c-hover-shows-the-piece');

  const dragTo = async (toX) => {
    wc.sendInputEvent({ type: 'mouseDown', x: grab.x, y: grab.y, button: 'left', clickCount: 1 });
    for (const x of [grab.x - 8, grab.x - 30, Math.round((grab.x + toX) / 2), toX + 8, toX]) {
      wc.sendInputEvent({ type: 'mouseMove', x, y: grab.y - 2, button: 'left', modifiers: ['leftButtonDown'] });
      await sleep(60);
    }
  };
  await dragTo(grab.left - 6);
  await sleep(220);
  const carrying = await page(`const g = document.querySelector('.mq-ghost'); return {
    ghost: g?.textContent ?? null, lifted: Boolean(g?.classList.contains('lifted')),
    slot: editors(6)[0].querySelector('.mq-landbox').classList.contains('on'),
    landing: editors(6)[0].querySelectorAll('.mq-landing').length, preview: editors(6)[0].dataset.value };`);
  log('drag', carrying);
  await shot('05b-dragging-a-factor');
  wc.sendInputEvent({ type: 'mouseUp', x: grab.left - 6, y: grab.y - 2, button: 'left', clickCount: 1 });
  await sleep(40);
  const settling = await page(`return Boolean(document.querySelector('.mq-ghost'));`);
  await sleep(320);
  const dropped = await editorValue(6);
  expect(carrying.ghost === 'x' && carrying.landing > 0, 'the grabbed factor floats while its landing place is shown');
  expect(carrying.lifted && carrying.slot && settling, 'the piece lifts off the line, a slot marks where it will land, and it settles in after release');
  expect(dropped !== typedValue && dropped.startsWith('x'), `dropping keeps the previewed arrangement (${dropped})`);
  expect(Math.abs(valueAt(dropped, 0.3) - valueAt(typedValue, 0.3)) < 1e-9, 'moving a factor within its product did not change the value');
  expect(await page(`return !document.querySelector('.mq-ghost');`), 'the floating piece is gone after the drop');
  pressKey('z', ['control']);
  await sleep(80);
  expect(await editorValue(6) === typedValue, 'one undo puts the factor back');

  // With "reduce motion" on, the same drag works and nothing animates.
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await dragTo(grab.left - 6);
  wc.sendInputEvent({ type: 'mouseUp', x: grab.left - 6, y: grab.y - 2, button: 'left', clickCount: 1 });
  await sleep(40);
  const calm = await page(`return { value: editors(6)[0].dataset.value, ghost: Boolean(document.querySelector('.mq-ghost')),
    moving: document.getAnimations().filter((a) => a.playState === 'running' && !String(a.animationName ?? '').includes('blink')).length };`);
  expect(calm.value === dropped && !calm.ghost && calm.moving === 0, 'with reduced motion the piece is simply placed: same result, no animation');
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
  pressKey('z', ['control']);
  await sleep(80);

  // Forming a structure moves the pieces that are already there; plain typing does not.
  await sleep(250);
  const motion = await page(`const m = editors(6)[0]; const input = m.querySelector('.mq-input'); const math = m.querySelector('.mq-math');
    const send = (text) => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
    key(input, 'End'); send('y');
    const plain = math.getAnimations({ subtree: true }).length;
    key(input, 'a', { ctrlKey: true }); send('/');
    const structural = math.getAnimations({ subtree: true }).length;
    key(input, 'z', { ctrlKey: true }); key(input, 'z', { ctrlKey: true });
    return { plain, structural, value: m.dataset.value };`);
  log('motion', motion);
  expect(motion.plain === 0 && motion.structural > 0 && motion.value === typedValue,
    'typing a letter is instant; wrapping the answer in a fraction glides its pieces into the numerator');

  // How long does a keystroke take, start to typeset?
  await sleep(250);
  const latency = await page(`const m = editors(6)[0]; const input = m.querySelector('.mq-input');
    const send = (text) => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
    key(input, 'End');
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) send('+x');
    const typing = (performance.now() - t0) / 80;
    const t1 = performance.now();
    for (let i = 0; i < 80; i++) key(input, 'Backspace');
    const deleting = (performance.now() - t1) / 80;
    return { typingMs: Number(typing.toFixed(2)), deletingMs: Number(deleting.toFixed(2)), value: m.dataset.value };`);
  log('keystroke cost (ms each, including layout)', latency);
  expect(latency.value === typedValue && latency.typingMs < 8, `a keystroke is typeset in ${latency.typingMs} ms, well inside one frame`);

  // A wrong answer shakes its head; a right one draws its check mark.
  await inProblem(8, 1, '2');
  const wrong = await page(`const f = $$('.problem')[7].querySelectorAll('.mf')[1];
    return { shake: f.querySelector('.mf-entry').classList.contains('shake'), note: f.querySelector('.mf-note').textContent };`);
  expect(wrong.shake && /1 attempt left/.test(wrong.note), `a wrong answer is acknowledged without fuss (“${wrong.note}”)`);
  const a6 = await page(`return $$('.problem')[5].querySelector('p math').textContent.match(/e\\D*(\\d)/)?.[1];`);
  await inProblem(6, 0, `2*${a6} x e^(${a6} x^2)`);
  const right = await page(`const f = $$('.problem')[5].querySelector('.mf');
    return { status: f.dataset.status, fresh: f.classList.contains('fresh'), rail: $$('.rail-item')[5].dataset.state };`);
  expect(right.status === 'correct' && right.fresh && right.rail === 'done', 'a right answer draws its check mark, and the rail marks the problem done');

  const state = await page(`return {
    meter: document.querySelector('.meter span').textContent,
    statuses: $$('.mf').map((m) => m.dataset.status || 'open'),
    notes: $$('.mf-note').map((n) => n.textContent).filter(Boolean),
    dock: !document.getElementById('dock').hidden && document.getElementById('dock').children.length,
  };`);
  log('student state', state);
  expect(state.dock > 8, 'contextual dock is visible while a field has focus');
  expect(state.notes.some((n) => /attempt 2/.test(n)), 'typo did not consume an attempt (correct on attempt 2)');

  await page(`document.activeElement.blur(); document.getElementById('view').scrollTop = 0;`);
  await shot('06-progress');

  log('student', 'export for Canvas');
  await page(`clickText('.bar .btn', 'Export for Canvas');`);
  await until(`document.querySelector('dialog[open]')`, 'export dialog');
  await shot('07-export-dialog');
  await page(`document.querySelector('dialog button[type=submit]').click();`);
  await toast('Upload this PDF', 20000);

  const pdfName = (await fs.readdir(out)).find((n) => n.endsWith('.pdf'));
  expect(Boolean(pdfName), `PDF written (${pdfName})`);
  const pdfPath = path.join(out, pdfName);
  const pdf = await fs.readFile(pdfPath);
  const { extractRecord } = await import('../src/main/pdf.js');
  const { verify } = await import('../src/main/seal.js');
  const record = extractRecord(pdf);
  expect(Boolean(record?.submission), 'submission record is embedded in the PDF');
  expect(record && verify(record.submission, record.signature), 'embedded record carries a valid signature');
  expect(pdf.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-6).toString().includes('%%EOF'), 'file is still a well-formed PDF envelope');
  log('pdf', { bytes: pdf.length, claimed: record?.submission.claimed, fields: Object.keys(record?.submission.answers ?? {}).length });
  // `pdf` is kept for later: a submission for the built-in sample, which is a
  // different assignment from the one the instructor publishes below.

  // --- Instructor ------------------------------------------------------------
  log('instructor', 'open the source, publish, grade');
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home again');
  await shot('08-home-with-progress');

  const sampleSource = path.join(ROOT, 'samples', 'calc1-limits-derivatives.hw');
  nextOpen = [sampleSource];
  await page(`clickText('.home-foot .btn', 'Instructor tools');`);
  await until(`document.querySelector('.author textarea')`, 'author view');
  await shot('09-author-starter');
  await page(`clickText('.bar .btn', 'Open');`);
  await until(`document.querySelector('.author textarea').value.includes('Limits and Derivatives')`, 'source loaded');
  await shot('10-author-sample');

  // A deliberately broken edit shows diagnostics, then is undone.
  await page(`const t = document.querySelector('.author textarea'); window.__src = t.value;
              type(t, t.value.replace('answer: 6', 'answer: 6 +'));`);
  await until(`document.querySelector('.issues li')`, 'diagnostic');
  await shot('11-author-diagnostic');
  const jumped = await page(`const t = document.querySelector('.author textarea');
    $$('.issue-line').find((b) => b.textContent === 'Line 13').click();
    return { selected: t.value.slice(t.selectionStart, t.selectionEnd), focused: document.activeElement === t };`);
  expect(jumped.selected === 'answer: 6 +' && jumped.focused, 'clicking a problem’s line number selects that line in the source');
  await page(`type(document.querySelector('.author textarea'), window.__src);`);
  await until(`!document.querySelector('.issues li')`, 'diagnostic cleared');

  // Publishing from the instructor's file gives a different assignment id than
  // the built-in sample, exactly like a real course would.
  await clearToasts();
  await page(`clickText('.bar .btn', 'Publish');`);
  await toast('Published');
  const hwx = (await fs.readdir(out)).find((n) => n.endsWith('.hwx'));
  const published = JSON.parse(await fs.readFile(path.join(out, hwx), 'utf8'));
  expect(Boolean(published.sealed) && !published.key, 'published file has a sealed key, no plain key');
  expect(!JSON.stringify(published).includes('3x^2 sin(x) + x^3 cos(x)'), 'answer text is not readable in the published file');

  // Student side again, with the published file: answer, export.
  const imported = await page(`const pkg = await window.host.importAssignment(${JSON.stringify(JSON.stringify(published))}); return { id: pkg.id, hasKey: Boolean(pkg.key) };`);
  expect(imported.hasKey, 'app can open the sealed key of a published assignment');
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  await page(`$$('.row-item').find((b) => b.textContent.includes('Limits and Derivatives') && b.textContent.includes('Not started')).click();`);
  await until(`document.querySelector('.sheet .problem')`, 'published assignment');
  const a2 = await page(`return $$('.problem')[1].querySelector('.display math').textContent.match(/sin\\D*(\\d)/)?.[1];`);
  await inProblem(1, 0, '6');
  await inProblem(2, 0, a2);
  await inProblem(3, 0, 'DNE');
  await inProblem(4, 0, '3x^2 sin(x) + x^3 cos(x)');
  await inProblem(5, 0, '(x^2 - 2x - 1)/(x - 1)^2');
  await inProblem(8, 0, '3(t - 1)(t - 3)');
  await inProblem(8, 1, '3');
  await clearToasts();
  await page(`clickText('.bar .btn', 'Export for Canvas');`);
  await until(`document.querySelector('dialog[open]')`, 'export dialog');
  await page(`document.querySelector('dialog button[type=submit]').click();`);
  await toast('Upload this PDF', 20000);

  // --- A small class hands the assignment in ---------------------------------
  // Ada's real export is the template; classmates are the same PDF with other
  // answers, signed the way the app signs, and zipped the way an LMS zips.
  const base = await fs.readFile(path.join(out, pdfName));
  const { embedRecord } = await import('../src/main/pdf.js');
  const { sign } = await import('../src/main/seal.js');
  const { makeZip } = await import('../test/helpers/zip.js');
  const adaRecord = extractRecord(base);
  const classmate = (name, id, changes, when) => {
    const submission = structuredClone(adaRecord.submission);
    submission.student = { name, id };
    submission.claimed = null;
    submission.exportedAt = when;
    for (const [field, a] of Object.entries(changes)) submission.answers[field] = { a, n: 1 };
    return embedRecord(base, { submission, signature: sign(submission) });
  };
  // Hand-edited: a new name and an inflated score, but the old signature.
  const edited = structuredClone(adaRecord);
  edited.submission.student = { name: 'Alan Turing', id: '01234567' };
  edited.submission.claimed = { score: 13, max: 13 };

  const zipPath = path.join(out, 'submissions.zip');
  await fs.writeFile(zipPath, makeZip([
    { name: 'submissions/lovelaceada_LATE_48213_9920311_ProblemSet3.pdf', data: base },
    { name: 'submissions/turingalan_48377_9920355_ProblemSet3.pdf', data: embedRecord(base, edited) },
    { name: 'submissions/hoppergrace_48400_9920400_ProblemSet3.pdf', data: classmate('Grace Hopper', 'grace_hopper@student.example.edu', { p4a: '3x^2 cos(x)' }, '2027-07-11T10:00:00.000Z') },
    { name: 'submissions/noetheremmy_48500_9920500_ProblemSet3.pdf', data: classmate('Emmy Noether', 'emmy@home.example', { p4a: 'cos(x)*3x^2' }, '2027-07-11T10:05:00.000Z') },
    { name: 'submissions/gausscarl_48600_9920600_ProblemSet3.pdf', data: classmate('Carl Gauss', 'gauss@example.edu', { p4a: '3 x^2 cos x' }, '2027-07-11T10:10:00.000Z') },
    { name: 'submissions/germainsophie_48700_9920700_scan.pdf', data: pdf.subarray(0, pdf.lastIndexOf('/Type /TangentSubmission') - 20) },
    { name: 'submissions/kovalevskayasofia_48800_9920800_other.pdf', data: pdf, store: true }, // the built-in sample: a different assignment
    { name: 'submissions/readme.txt', data: 'not a submission' },
  ]));

  // What the LMS exports as its gradebook: the roster, and the shape grades go back in.
  const rosterLines = [
    'Student,ID,SIS User ID,SIS Login ID,Section,Quiz 1 (88001),Problem Set 3 — Limits and Derivatives (88002)',
    'Points Possible,,,,,10,13',
    '"Lovelace, Ada",48213,U100,ada_lovelace@student.example.edu,MATH 1310-201,9,',
    '"Turing, Alan",48377,01234567,alan_turing@student.example.edu,MATH 1310-201,7,',
    '"Hopper, Grace",48400,U102,grace_hopper@student.example.edu,MATH 1310-201,10,',
    '"Noether, Emmy",48500,U103,emmy_noether@student.example.edu,MATH 1310-201,8,',
    '"Germain, Sophie",48700,U104,sophie_germain@student.example.edu,MATH 1310-201,6,',
  ];
  const rosterPath = path.join(out, 'lms-gradebook-export.csv');
  await fs.writeFile(rosterPath, rosterLines.join('\r\n') + '\r\n');

  // --- Gradebook ---------------------------------------------------------------
  log('instructor', 'gradebook: drop the zip, add the roster, review, export');
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  await page(`clickText('.home-foot .btn', 'Instructor tools');`);
  await until(`document.querySelector('.author textarea')`, 'author view');
  await page(`clickText('.seg-item', 'Gradebook');`);
  await until(`document.querySelector('.gb-table')`, 'gradebook');
  expect(await page(`return $$('.gb-colhead').length === 1 && Boolean(document.querySelector('.gb-drop'));`),
    'publishing put the assignment and its key in the gradebook');
  await shot('12-gradebook-before');

  nextOpen = [zipPath];
  await clearToasts();
  await page(`clickText('.bar .btn', 'Add submissions');`);
  await toast('Filed');
  const filed = await page(`return $$('.toast').map((t) => t.textContent).join(' ');`);
  log('gradebook', filed);
  expect(/Filed 6 submissions/.test(filed), 'the LMS zip is read in place: six PDFs filed themselves (five for this assignment)');
  expect(/1 file had no answers/.test(filed) && /Waiting for the key/.test(filed), 'a scan and a file for another assignment are set aside, not lost');

  nextOpen = [rosterPath];
  await clearToasts();
  await page(`clickText('.gb-setup .link', 'Add the gradebook export');`);
  await toast('on the roster');
  await shot('13-gradebook');
  const readGrid = () => page(`return $$('.gb-table tbody tr').map((tr) => ({
    name: tr.cells[0].innerText.replace(/\\s+/g, ' ').trim(), score: tr.cells[1].innerText.replace(/\\s+/g, ' ').trim(), note: tr.cells[1].title }));`);
  const grid = await readGrid();
  log('gradebook grid', grid.map((r) => `${r.name}: ${r.score}`));
  const rowOf = (rows, name) => rows.find((r) => r.name.startsWith(name));
  expect(grid.length === 6 && rowOf(grid, 'Lovelace, Ada').score === '9', 'Ada re-grades to 9, matched to her roster row by the id in the LMS file name');
  expect(/Edited outside the app/.test(rowOf(grid, 'Turing').note) && /PDF shows 13/.test(rowOf(grid, 'Turing').note), 'the hand-edited file is flagged and its inflated score ignored');
  expect(rowOf(grid, 'Germain, Sophie').score === '—', 'a student on the roster who handed in nothing shows as missing');
  expect(rowOf(grid, 'Gauss, Carl').name.includes('not on the roster'), 'someone outside the class is shown, and marked');
  expect(await page(`return $$('.gb-notice').some((n) => /waiting/.test(n.textContent)) && $$('.gb-notice').some((n) => /Gauss, Carl/.test(n.textContent));`),
    'the gradebook says what is waiting for a key and who will be left out');

  // Review answers in groups; give one group half credit.
  await page(`document.querySelector('.gb-colhead').click();`);
  await until(`document.querySelector('.gb-review')`, 'answer review');
  const readGroups = () => page(`return [...$$('.gb-field')[3].querySelectorAll('.gb-group')].map((g) => ({
    kind: g.dataset.kind, count: Number(g.querySelector('.gb-who b').textContent), who: g.querySelector('.gb-who').title.replace(/\\n/g, '; '),
    tags: [...g.querySelectorAll('.gb-tag')].map((t) => t.textContent).join(', '),
    credit: g.querySelector('.seg-item[aria-pressed="true"]')?.textContent ?? null }));`);
  const groups = await readGroups();
  log('review of problem 4', groups);
  expect(groups[0].kind === 'correct' && groups[0].count === 2, 'two students are correct (in two different forms)');
  expect(groups[1].kind === 'wrong' && groups[1].count === 3 && /3 spellings/.test(groups[1].tags),
    'three students who typed the same wrong derivative three different ways are one group');
  await page(`$$('.gb-field')[3].querySelectorAll('.gb-group')[1].querySelectorAll('.seg-item')[1].click();`);
  await until(`$$('.gb-field')[3].querySelectorAll('.gb-group')[1].querySelector('.seg-item[aria-pressed="true"]')?.textContent === '½'`, 'credit to apply');
  await page(`$$('.gb-field')[3].scrollIntoView({ block: 'center' });`);
  await shot('13b-review-answer-groups');
  await page(`document.querySelector('.gb-back').click();`);
  await until(`document.querySelector('.gb-table')`, 'gradebook');
  const after = await readGrid();
  log('gradebook grid after credit', after.map((r) => `${r.name}: ${r.score}`));
  const gained = (name) => parseFloat(rowOf(after, name).score) - parseFloat(rowOf(grid, name).score);
  expect(gained('Hopper') === 1 && gained('Noether') === 1 && gained('Gauss') === 1 && gained('Lovelace') === 0,
    'one click gave all three half of the 2 points, and nobody else');

  await clearToasts();
  await page(`clickText('.bar .btn', 'Export grades');`);
  await toast('own layout');
  const exportNote = await page(`return $$('.toast').map((t) => t.textContent).join(' ');`);
  const csvName = (await fs.readdir(out)).find((n) => n.endsWith('Tangent scores.csv'));
  const csv = (await fs.readFile(path.join(out, csvName), 'utf8')).trim().split('\r\n');
  log('exported', '\n' + csv.join('\n'));
  expect(csv[0] === rosterLines[0] && csv.length === rosterLines.length, 'the export is the LMS’s own file: same columns, same rows, existing column reused');
  expect(rowOf(after, 'Hopper').score === '7*', 'a score that includes given credit is marked, and still reads as the number it is');
  expect(csv[2] === `${rosterLines[2]}9` && csv[4] === `${rosterLines[4]}${parseFloat(rowOf(after, 'Hopper').score)}`, 'scores are filled into each student’s own row');
  expect(csv[6] === rosterLines[6] && !csv.join('\n').includes('Gauss'), 'missing work is left blank; the student not on the roster is left out');
  expect(/Gauss, Carl/.test(exportNote), 'and the export says who was left out');

  // The gradebook is still there after leaving and coming back.
  await page(`clickText('.seg-item', 'Write');`);
  await until(`document.querySelector('.author textarea')`, 'write');
  await page(`clickText('.seg-item', 'Gradebook');`);
  await until(`document.querySelector('.gb-table tbody tr')`, 'gradebook again');
  expect((await readGrid()).length === 6 && Boolean(await page(`return $$('.gb-setup').some((n) => /lms-gradebook-export.csv/.test(n.textContent));`)),
    'the gradebook, roster and credit rules persist');

  // Dragging the same zip into the window takes the other route in (bytes from
  // the page instead of a path from a dialog) and must not file anything twice.
  const zipBase64 = (await fs.readFile(zipPath)).toString('base64');
  await clearToasts();
  await page(`const bytes = Uint8Array.from(atob(${JSON.stringify(zipBase64)}), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'submissions.zip', { type: 'application/zip' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));`);
  await toast('older copy');
  const dropNote = await page(`return $$('.toast').map((t) => t.textContent).join(' ');`);
  log('gradebook', `dropped again: ${dropNote}`);
  expect(/6 files were an older copy/.test(dropNote) && (await readGrid()).length === 6, 'a zip dragged into the window is read the same way, and nothing is filed twice');

  // --- Dark mode ---------------------------------------------------------------
  nativeTheme.themeSource = 'dark';
  await page(`document.querySelector('.gb-colhead').click();`);
  await until(`document.querySelector('.gb-review')`, 'answer review');
  await shot('14b-review-dark');
  await page(`clickText('.seg-item', 'Write');`);
  await until(`document.querySelector('.author textarea')`, 'author');
  await shot('14-author-dark');
  await page(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home')`, 'home');
  const logoDark = await logoLook();
  log('brand logo (dark theme)', logoDark);
  if (logoDark && brandFile?.logoTone === 'light') {
    expect(logoDark.loaded && logoDark.filter === 'none', 'on the dark theme the same logo file is shown as it is, in white');
  }
  await shot('14c-home-dark');
  await page(`$$('.row-item')[0].click();`);
  await until(`document.querySelector('.sheet .problem')`, 'assignment');
  await page(`$$('.mq-input').find((i) => !i.disabled)?.focus();`);
  await shot('15-assignment-dark');
  nativeTheme.themeSource = process.env.SMOKE_THEME ?? 'light';

  // --- Calculus II and III notation ------------------------------------------
  for (const [n, title] of [[16, 'Integration and Series'], [18, 'Vectors and Partial']]) {
    await page(`document.querySelector('.bar .btn.icon').click();`);
    await until(`document.querySelector('.home')`, 'home');
    await page(`clickText('.row-item', ${JSON.stringify(title)});`);
    await until(`document.querySelector('.sheet .problem')`, title);
    await shot(`${n}-${title.split(' ')[0].toLowerCase()}-top`);
    await page(`$$('.problem')[4].scrollIntoView({ block: 'start' });`);
    await shot(`${n + 1}-${title.split(' ')[0].toLowerCase()}-more`);
  }
  // A vector answer and an antiderivative missing its constant.
  await page(`$$('.problem')[0].scrollIntoView({ block: 'start' });`);
  const calc3 = inProblem;
  await calc3(1, 0, '<7, 2, -6>');
  await calc3(1, 1, 'sqrt(1 + 4 + 4)');
  await calc3(2, 0, '<-sin t, cos t>');
  // Put a field at the very bottom edge, then focus it: the dock must not cover it.
  await page(`document.activeElement.blur();`);
  await sleep(200);
  win.focus();
  wc.focus();
  await page(`
    const view = document.getElementById('view');
    const field = $$('.problem')[1].querySelector('.mf');
    view.scrollTop += field.getBoundingClientRect().bottom - window.innerHeight;
    field.querySelector('.mq-input').focus();`);
  await sleep(700);
  const gap = await page(`
    const field = $$('.problem')[1].querySelector('.mf').getBoundingClientRect();
    return Math.round(document.getElementById('dock').getBoundingClientRect().top - field.bottom);`);
  expect(gap >= 0, `focused field is scrolled clear of the key dock (gap ${gap}px)`);
  await shot('20-vectors-answered');
  const hiddenCheck = await page(`
    const b = $$('.problem')[5].querySelector('.choice .btn'); return getComputedStyle(b).display;`);
  expect(hiddenCheck === 'none', 'multiple-choice Check button stays hidden until an option is chosen');
  const vectorNote = await page(`return $$('.problem')[1].querySelector('.mf-note').textContent;`);
  expect(/3 components/.test(vectorNote), `a 2-component answer to a 3-vector asks for 3 components ("${vectorNote}")`);

  await sleep(1500);
  await footprint();

  // --- Footprint ---------------------------------------------------------------
} catch (error) {
  failures.push(error.message);
  log('ERROR', error.stack ?? String(error));
  await shot('error').catch(() => {});
}

log('result', failures.length ? `FAILED — ${failures.join(' | ')}` : 'all checks passed');
log('output', out);
app.exit(failures.length ? 1 : 0);
}
