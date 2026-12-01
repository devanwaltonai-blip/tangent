// The recorded app, replayed in true time inside a window-shaped panel.
//
// A scene gives it "cues": at this moment of the video, be at that moment of
// that take. Between cues the recording simply plays, so every animation in it
// is the app's own. The camera, the mouse pointer and any highlights live in
// the app's own pixel coordinates and move with the picture.

import React from 'react';
import { Img, staticFile } from 'remotion';
import manifest from '../public/rec/manifest.json';
import { C, F, clamp01, easeInOut, lerp, span } from './lib.js';

export const APP = { w: manifest.width, h: manifest.height };
export const TAKES = manifest.takes;
export const PANEL = { x: 590, y: 0, w: 1250, h: Math.round(1250 * manifest.height / manifest.width) };
PANEL.y = Math.round((1080 - PANEL.h) / 2);

/** Which cue is in charge at video time t. */
const cueIndex = (cues, t) => {
  let i = 0;
  while (i + 1 < cues.length && cues[i + 1].at <= t) i++;
  return i;
};
/** Milliseconds into the take at video time t. */
export function takeTime(cues, t, index = cueIndex(cues, t)) {
  const cue = cues[index];
  let ms = cue.from + Math.max(0, t - cue.at) * 1000 * (cue.speed ?? 1);
  const next = cues[index + 1];
  if (next && next.take === cue.take && next.from > cue.from) ms = Math.min(ms, next.from);
  return Math.min(ms, cue.until ?? TAKES[cue.take].duration);
}
/** The video time at which a moment of a take is on screen. */
export function videoTime(cues, take, ms) {
  let found = null;
  for (const cue of cues) if (cue.take === take && cue.from <= ms) found = cue;
  return found ? found.at + (ms - found.from) / 1000 / (found.speed ?? 1) : Infinity;
}

const frameAt = (take, ms) => {
  const frames = TAKES[take].frames;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= ms) lo = mid; else hi = mid - 1;
  }
  return frames[lo].file;
};

const pointerAt = (take, ms) => {
  const samples = TAKES[take].cursor;
  if (!samples.length) return null;
  let i = 0;
  while (i + 1 < samples.length && samples[i + 1].t <= ms) i++;
  const a = samples[i];
  const b = samples[i + 1];
  if (!b || ms <= a.t) return { x: a.x, y: a.y, down: a.d === 1 };
  const p = clamp01((ms - a.t) / Math.max(1, b.t - a.t));
  return { x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), down: a.d === 1 };
};
const pressTimes = (take) => {
  const samples = TAKES[take].cursor;
  return samples.filter((s, i) => s.d === 1 && (i === 0 || samples[i - 1].d === 0));
};

/** Where the camera is at time t. Each key: start moving at `at`, for `dur` seconds, to (x, y) at zoom s. */
export function cameraAt(keys, t) {
  let now = keys[0];
  for (let i = 1; i < keys.length; i++) {
    const key = keys[i];
    if (t < key.at) break;
    const p = easeInOut((t - key.at) / (key.dur ?? 0.9));
    now = { x: lerp(now.x, key.x, p), y: lerp(now.y, key.y, p), s: lerp(now.s, key.s, p) };
  }
  return now;
}

const Pointer = ({ take, ms, opacity }) => {
  const at = pointerAt(take, ms);
  if (!at || opacity <= 0) return null;
  return (
    <>
      {pressTimes(take).map((press) => {
        const age = (ms - press.t) / 460;
        if (age < 0 || age > 1) return null;
        const r = lerp(5, 24, easeInOut(age));
        return <div key={press.t} style={{ position: 'absolute', left: press.x - r, top: press.y - r, width: 2 * r, height: 2 * r, borderRadius: '50%', border: `1.5px solid ${C.accent}`, opacity: (1 - age) * 0.7 * opacity }} />;
      })}
      <svg width="22" height="26" viewBox="0 0 22 26" style={{ position: 'absolute', left: at.x - 3, top: at.y - 2, opacity, transform: `scale(${at.down ? 0.86 : 1})`, transformOrigin: '3px 2px', filter: 'drop-shadow(0 1px 1.5px rgb(0 0 0 / 28%))' }}>
        <path d="M3 2 L3 19.5 L7.4 15.6 L10.4 22.6 L13.2 21.4 L10.2 14.6 L16.2 14.6 Z" fill={C.ink} stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    </>
  );
};

/** Minimise, maximise, close: the corner the recording leaves empty for the system's buttons. */
const WindowButtons = () => (
  <svg width="138" height="44" viewBox="0 0 138 44" style={{ position: 'absolute', right: 0, top: 0 }} fill="none" stroke={C.muted} strokeWidth="1">
    <path d="M18 22.5h10" />
    <rect x="64.5" y="17.5" width="9" height="9" />
    <path d="M110.5 17.5l9 9m0-9l-9 9" />
  </svg>
);

/** A soft outline around part of the app. */
const Highlight = ({ rect, opacity, pad = 6, radius = 10 }) => (opacity <= 0 || !rect ? null : (
  <div style={{
    position: 'absolute', left: rect.x - pad, top: rect.y - pad, width: rect.w + 2 * pad, height: rect.h + 2 * pad,
    borderRadius: radius, border: `1.5px solid ${C.accent}`, background: 'rgb(35 72 196 / 6%)',
    boxShadow: '0 0 0 4px rgb(35 72 196 / 10%)', opacity,
    transform: `scale(${lerp(1.04, 1, opacity)})`,
  }} />
));

/**
 * @param t          video time, seconds
 * @param cues       [{at, take, from, speed?, until?}], ordered by `at`
 * @param camera     [{at, dur?, x, y, s}], the first one is where it starts
 * @param highlights [{rect, from, to, pad?, radius?}]
 * @param pointer    [[from, to], …] spans of video time when the mouse is shown
 */
export const Footage = ({ t, cues, camera, highlights = [], pointer = [], opacity = 1, children }) => {
  const index = cueIndex(cues, t);
  const cue = cues[index];
  const ms = takeTime(cues, t, index);
  const previous = cues[index - 1];
  const dissolve = previous && previous.take !== cue.take ? clamp01((t - cue.at) / 0.28) : 1;
  const view = cameraAt(camera, t);
  const scale = (PANEL.w / APP.w) * view.s;
  const tx = Math.min(0, Math.max(PANEL.w - APP.w * scale, PANEL.w / 2 - view.x * scale));
  const ty = Math.min(0, Math.max(PANEL.h - APP.h * scale, PANEL.h / 2 - view.y * scale));
  const pointerOpacity = Math.max(0, ...pointer.map(([from, to]) => span(t, from, to, 0.2)));
  const picture = { position: 'absolute', left: 0, top: 0, width: APP.w, height: APP.h };
  return (
    <div style={{
      position: 'absolute', left: PANEL.x, top: PANEL.y, width: PANEL.w, height: PANEL.h, opacity,
      borderRadius: 16, overflow: 'hidden', background: C.paper,
      boxShadow: `0 0 0 1px ${C.ruleStrong}, 0 2px 6px rgb(40 30 10 / 8%), 0 34px 90px rgb(40 30 10 / 20%)`,
    }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: APP.w, height: APP.h, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${scale})` }}>
        {dissolve < 1 ? <Img src={staticFile(`rec/${frameAt(previous.take, takeTime(cues, cue.at, index - 1))}`)} style={picture} /> : null}
        <Img src={staticFile(`rec/${frameAt(cue.take, ms)}`)} style={{ ...picture, opacity: dissolve }} />
        <WindowButtons />
        {highlights.map((h, i) => <Highlight key={i} rect={h.rect} pad={h.pad} radius={h.radius} opacity={span(t, h.from, h.to, 0.28)} />)}
        <Pointer take={cue.take} ms={ms} opacity={pointerOpacity * dissolve} />
      </div>
      {children}
    </div>
  );
};

/** The same panel, holding something drawn for the video instead of footage. */
export const Sheet = ({ opacity = 1, children }) => (
  <div style={{
    position: 'absolute', left: PANEL.x, top: PANEL.y, width: PANEL.w, height: PANEL.h, opacity,
    borderRadius: 16, overflow: 'hidden', background: C.paper,
    boxShadow: `0 0 0 1px ${C.ruleStrong}, 0 2px 6px rgb(40 30 10 / 8%), 0 34px 90px rgb(40 30 10 / 20%)`,
    fontFamily: F.text, color: C.ink,
  }}>
    {children}
  </div>
);
