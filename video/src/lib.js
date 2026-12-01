// Shared pieces: the app's own colours and typefaces, the clock, and easing.

import { continueRender, delayRender, staticFile } from 'remotion';

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const DURATION = 60.5; // seconds

// The narration starts a little after the picture does.
export const VO_FILE = 'vo/narration.mp3';
export const VO_OFFSET = 0.9;
/** A moment in the narration, as a moment in the video. */
export const vo = (seconds) => seconds + VO_OFFSET;

// The app's palette (src/renderer/styles.css).
export const C = {
  paper: '#fbfaf7',
  raised: '#ffffff',
  wash: '#f3f0e9',
  backdrop: '#efebe2',
  rule: '#e6e1d6',
  ruleStrong: '#cfc9bb',
  ink: '#1c1b19',
  muted: '#6b665d',
  faint: '#9d978b',
  accent: '#2348c4',
  accentWash: '#e9eefc',
  ok: '#17754a',
  okWash: '#e6f4ec',
};

export const F = {
  text: '"STIX Two Text", Georgia, serif',
  math: '"STIX Two Math", "Cambria Math", math',
  ui: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  mono: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
};

// The same four font files the app ships.
const FACES = [
  ['STIX Two Math', 'fonts/STIXTwoMath-Regular.woff2', {}],
  ['STIX Two Text', 'fonts/STIXTwoText-400-normal.woff2', { weight: '400', style: 'normal' }],
  ['STIX Two Text', 'fonts/STIXTwoText-400-italic.woff2', { weight: '400', style: 'italic' }],
  ['STIX Two Text', 'fonts/STIXTwoText-700-normal.woff2', { weight: '700', style: 'normal' }],
];
if (typeof document !== 'undefined') {
  const handle = delayRender('Loading STIX Two');
  Promise.all(FACES.map(([family, file, descriptors]) => {
    const face = new FontFace(family, `url(${staticFile(file)}) format("woff2")`, descriptors);
    return face.load().then(() => document.fonts.add(face));
  })).then(() => continueRender(handle), (error) => { console.error(error); continueRender(handle); });
}

export const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const lerp = (a, b, p) => a + (b - a) * p;
/** Fast out, gentle landing: the app's own curve, near enough. */
export const easeOut = (p) => 1 - (1 - clamp01(p)) ** 3;
export const easeInOut = (p) => {
  const q = clamp01(p);
  return q < 0.5 ? 4 * q * q * q : 1 - ((-2 * q + 2) ** 3) / 2;
};
/** 0 before `at`, 1 once `duration` seconds have passed. */
export const rise = (t, at, duration = 0.55) => easeOut((t - at) / duration);
/** 1 inside [from, to], fading at both ends. */
export const span = (t, from, to, fade = 0.3) => clamp01((t - from) / fade) * clamp01((to - t) / fade);
