// Renders single frames of the video for checking: node stills.mjs 3.5 10.5 …  (seconds)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';

const here = path.dirname(fileURLToPath(import.meta.url));
const scale = Number(process.env.SCALE ?? 0.5);
const serveUrl = await bundle({ entryPoint: path.join(here, 'src', 'index.jsx') });
const composition = await selectComposition({ serveUrl, id: 'Overview' });
for (const seconds of process.argv.slice(2).map(Number)) {
  const frame = Math.min(composition.durationInFrames - 1, Math.round(seconds * composition.fps));
  const output = path.join(here, 'out', 'check', `t${seconds.toFixed(1).padStart(4, '0')}.jpg`);
  await renderStill({ composition, serveUrl, frame, output, scale, imageFormat: 'jpeg', jpegQuality: 88 });
  console.log(output);
}
