// Check a packaged build (the files an installer lays down), from the outside.
//
//   npm run check-dist -- <path to Tangent.exe> [output folder] [assignment.hwx]
//
// It launches the real executable with a throw-away profile, talks to it over
// the Chrome DevTools Protocol, and confirms the app inside the archive really
// starts, loads its fonts, opens an assignment, checks an answer, and (when a
// .hwx path is given) opens that file as a double-click would.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [exe, outArg, hwx] = process.argv.slice(2);
if (!exe) {
  console.error('usage: node scripts/check-packaged.js <Tangent.exe> [output folder] [assignment.hwx]');
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(path.resolve(outArg ?? path.join(os.tmpdir(), 'tangent-packaged-check')), stamp);
const profile = path.join(out, 'profile');
await fs.mkdir(profile, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 400);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const expect = (ok, message) => {
  if (!ok) failures.push(message);
  console.log(`${ok ? '  ok' : '  FAIL'}: ${message}`);
};

const started = Date.now();
const child = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...(hwx ? [path.resolve(hwx)] : [])], { stdio: 'ignore' });
let exited = null;
child.on('exit', (code) => { exited = code; });

async function target() {
  for (let i = 0; i < 150; i++) {
    if (exited !== null) throw new Error(`the app exited early with code ${exited}`);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.startsWith('app://tangent/'));
      if (page) return page;
    } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error('the app never exposed a page');
}

try {
  const page = await target();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('could not connect to the page')); });
  let nextId = 0;
  const waiting = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async (body) => {
    const reply = await send('Runtime.evaluate', { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? 'page error');
    return reply.result?.result?.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 100; i++) {
      if (await js(`return Boolean(${expr})`).catch(() => false)) return;
      await sleep(80);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const shot = async (name) => {
    await sleep(350); // let focus rings and other short transitions settle
    const reply = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), sleep(5000)]);
    if (reply?.result?.data) await fs.writeFile(path.join(out, `${name}.png`), Buffer.from(reply.result.data, 'base64'));
  };
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  await until(hwx ? `document.querySelector('dialog[open], .sheet .problem')` : `document.querySelector('.home')`, 'the first screen');
  console.log(`startup: ${Date.now() - started} ms from launch to first screen (includes connecting)`);

  const info = await js(`await document.fonts.ready; const boot = await window.host.boot(); return {
    url: location.href, version: boot.version, samples: boot.samples.length, profile: boot.profile, recents: boot.recents.length,
    math: document.fonts.check('20px "STIX Two Math"'), text: document.fonts.check('20px "STIX Two Text"'),
    node: typeof process, require: typeof require };`);
  console.log(`info: ${JSON.stringify(info)}`);
  expect(info.url === 'app://tangent/renderer/index.html', 'the page is served from inside the package');
  expect(info.samples === 3, 'the three sample assignments are bundled');
  expect(info.math && info.text, 'STIX Two Math and STIX Two Text load from the package');
  expect(info.node === 'undefined' && info.require === 'undefined', 'the page has no access to Node');

  // Only write to the profile once we know it is the throw-away one.
  const isolated = (await fs.readdir(profile)).length > 0;
  expect(isolated && info.profile === null && (hwx ? info.recents <= 1 : info.recents === 0), 'the build is using the throw-away profile, not real data');
  if (!isolated) throw new Error('refusing to continue against a real profile');

  if (hwx) {
    await until(`document.querySelector('dialog[open]')`, 'the profile prompt for the opened file');
    expect(true, 'passing a .hwx on the command line opens it (what a double-click does)');
  } else {
    await shot('packaged-home');
    await js(`[...document.querySelectorAll('.row-item')].find((b) => b.textContent.includes('Limits and Derivatives')).click();`);
    await until(`document.querySelector('dialog[open]')`, 'the profile prompt');
  }
  await js(`const d = document.querySelector('dialog');
    d.querySelector('[name=name]').value = 'Ada Lovelace';
    d.querySelector('[name=id]').value = 'ada@example.edu';
    d.querySelector('button[type=submit]').click();`);
  await until(`document.querySelector('.sheet .problem')`, 'the assignment');

  // Type a fraction with real key events and check it.
  await js(`document.querySelectorAll('.mq-input')[0].focus();`);
  for (const ch of '12/2') await send('Input.dispatchKeyEvent', { type: 'char', text: ch });
  await sleep(150);
  const typed = await js(`const m = document.querySelector('.mq'); return { value: m.dataset.value, fraction: Boolean(m.querySelector('mfrac')) };`);
  expect(typed.value === '12/2' && typed.fraction, `typing 12/2 builds a fraction (${typed.value})`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(`document.querySelector('.mf').dataset.status`, 'a verdict');
  const verdict = await js(`return { status: document.querySelector('.mf').dataset.status, title: document.querySelector('.sheet-title').textContent, meter: document.querySelector('.meter span').textContent };`);
  console.log(`assignment: ${JSON.stringify(verdict)}`);
  expect(verdict.status === 'correct', 'the first limit accepts 12/2 as 6: checking works in the packaged build');
  await shot(hwx ? 'packaged-opened-file' : 'packaged-assignment');

  // The instructor side is in the package too.
  await js(`document.querySelector('.bar .btn.icon').click();`);
  await until(`document.querySelector('.home-foot .btn')`, 'home');
  await js(`document.querySelector('.home-foot .btn').click();`);
  await until(`document.querySelector('.author textarea')`, 'the Write screen');
  await js(`[...document.querySelectorAll('.seg-item')].find((b) => b.textContent === 'Gradebook').click();`);
  await until(`document.querySelector('.gb-empty, .gb-table')`, 'the gradebook');
  const book = await js(`return { empty: Boolean(document.querySelector('.gb-empty')), stored: await window.host.loadGradebook() };`);
  expect(book.empty && book.stored === null, 'Instructor tools opens Write and an empty Gradebook in the packaged build');
  await shot('packaged-gradebook');
  ws.close();
} catch (error) {
  failures.push(error.message);
  console.log(`ERROR: ${error.stack ?? error}`);
} finally {
  child.kill();
}

console.log(`result: ${failures.length ? `FAILED — ${failures.join(' | ')}` : 'all checks passed'}`);
console.log(`output: ${out}`);
process.exit(failures.length ? 1 : 0);
