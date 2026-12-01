// Draw the app icon (build/icon.png, 512×512) from the same curve-and-tangent
// mark the app shows on its home screen. Run with:  npm run icon
//
// The packaging tool turns this PNG into the .ico / .icns each platform needs,
// so the icon has exactly one source and no binary design files.

import { app, BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 512;
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png');

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 512 512">
  <rect x="24" y="24" width="464" height="464" rx="104" fill="#2348c4"/>
  <g fill="none" stroke="#ffffff" stroke-linecap="round">
    <path d="M92 388 C 178 388, 200 132, 256 132 S 334 388, 420 388" stroke-width="30"/>
    <path d="M100 302 L 330 96" stroke-width="18" opacity=".6"/>
  </g>
  <circle cx="197" cy="215" r="28" fill="#ffffff"/>
</svg>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      width: SIZE, height: SIZE, show: false, frame: false, transparent: true,
      webPreferences: { offscreen: true, sandbox: true },
    });
    const html = `<body style="margin:0;background:transparent">${svg}</body>`;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = (await win.webContents.capturePage()).resize({ width: SIZE, height: SIZE, quality: 'best' });
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, image.toPNG());
    console.log(`wrote ${out} (${image.getSize().width}×${image.getSize().height})`);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
