// Renders everything the project page uses: the overview, four short loops, and their poster frames.
//   node render.mjs            all of it
//   node render.mjs Overview   just the named compositions
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = (name) => path.join(here, 'out', name);
const JOBS = [
  { id: 'Overview', file: 'tangent-overview.mp4', crf: 18, poster: 15.2 },
  { id: 'ClipType', file: 'clip-type.mp4', crf: 23, muted: true, poster: 8.5 },
  { id: 'ClipDrag', file: 'clip-drag.mp4', crf: 23, muted: true, poster: 2.6 },
  { id: 'ClipAuthor', file: 'clip-author.mp4', crf: 23, muted: true, poster: 4.2 },
  { id: 'ClipGrade', file: 'clip-grade.mp4', crf: 23, muted: true, poster: 4.6 },
];
const only = process.argv.slice(2);
const serveUrl = await bundle({ entryPoint: path.join(here, 'src', 'index.jsx') });
for (const job of JOBS.filter((j) => !only.length || only.includes(j.id))) {
  const composition = await selectComposition({ serveUrl, id: job.id });
  const started = Date.now();
  await renderMedia({
    composition, serveUrl, codec: 'h264', crf: job.crf, muted: Boolean(job.muted),
    imageFormat: 'jpeg', jpegQuality: 95, pixelFormat: 'yuv420p',
    outputLocation: out(job.file),
  });
  await renderStill({
    composition, serveUrl, frame: Math.round(job.poster * composition.fps),
    output: out(job.file.replace('.mp4', '.jpg')), imageFormat: 'jpeg', jpegQuality: 88,
  });
  console.log(`${job.file}: ${composition.durationInFrames} frames in ${Math.round((Date.now() - started) / 1000)} s`);
}
