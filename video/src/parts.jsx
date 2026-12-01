// Typography and small drawn pieces shared by the scenes.

import React from 'react';
import { C, F, HEIGHT, WIDTH, clamp01, easeInOut, lerp, rise } from './lib.js';

/** Fades and lifts its children into place at `at`. */
export const Rise = ({ t, at, dur = 0.55, lift = 18, style, children }) => {
  const p = rise(t, at, dur);
  return <div style={{ opacity: p, transform: `translateY(${(1 - p) * lift}px)`, ...style }}>{children}</div>;
};

/** The words beside the app: a small label, a headline, then whatever the scene adds. */
export const Copy = ({ t, at, kicker, title, children }) => (
  <div style={{ position: 'absolute', left: 96, top: 0, width: 440, height: HEIGHT, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
    <Rise t={t} at={at}>
      <div style={{ font: `600 17px ${F.ui}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: C.faint, display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: C.accent }} />
        {kicker}
      </div>
    </Rise>
    <Rise t={t} at={at + 0.1}>
      <h1 style={{ font: `400 64px/1.06 ${F.text}`, letterSpacing: '-0.012em', color: C.ink, margin: '22px 0 0' }}>{title}</h1>
    </Rise>
    {children}
  </div>
);

export const Lead = ({ t, at, children, style }) => (
  <Rise t={t} at={at} style={{ font: `400 27px/1.42 ${F.text}`, color: C.muted, marginTop: 26, ...style }}>{children}</Rise>
);

/** A line that is quiet until its moment, then reads at full strength. */
export const Point = ({ t, at, children, first }) => {
  const p = rise(t, at, 0.5);
  return (
    <div style={{ borderTop: first ? 'none' : `1px solid ${C.rule}`, padding: '17px 0', font: `400 26px/1.35 ${F.text}`, color: C.ink, opacity: lerp(0, 1, p), transform: `translateY(${(1 - p) * 12}px)` }}>
      {children}
    </div>
  );
};

export const Keycap = ({ children, strong, shown = 1, wide }) => (
  <span style={{
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: wide ? 0 : 42, height: 46, padding: wide ? '0 14px' : 0,
    borderRadius: 9, font: `500 23px ${F.mono}`,
    color: strong ? C.accent : C.ink, background: strong ? C.accentWash : C.raised,
    boxShadow: `0 0 0 1px ${strong ? 'rgb(35 72 196 / 45%)' : C.ruleStrong}, 0 2px 0 ${strong ? 'rgb(35 72 196 / 28%)' : C.ruleStrong}`,
    opacity: shown, transform: `translateY(${(1 - shown) * 8}px) scale(${lerp(0.92, 1, shown)})`,
  }}>{children}</span>
);

/** The app's mark: a curve, the line that touches it, and the point where they meet. */
export const Mark = ({ size = 120, draw = 1, color = C.ink }) => {
  const curve = clamp01(draw / 0.6);
  const line = clamp01((draw - 0.35) / 0.45);
  const dot = clamp01((draw - 0.75) / 0.25);
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" fill="none" stroke={color} strokeLinecap="round">
      <path d="M3 28C9 28 12 8 17 8s8 20 14 20" strokeWidth="2" opacity={curve > 0 ? 1 : 0} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - easeInOut(curve)} />
      <path d="M4 20 23 3" strokeWidth="1.4" opacity={0.55 * (line > 0 ? 1 : 0)} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - easeInOut(line)} />
      <circle cx="12.2" cy="12.7" r={2.1 * easeInOut(dot)} fill={color} stroke="none" />
    </svg>
  );
};

/** A check mark that draws itself, as the app's does. */
export const Check = ({ size = 34, draw = 1 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={C.ok} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12.5l4.5 4.5L19 7.5" opacity={draw > 0 ? 1 : 0} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - easeInOut(draw)} />
  </svg>
);

/** Paper, a faint ruled grid, and one slow curve with its tangent sliding along it. */
export const Backdrop = ({ t, curve = 0 }) => {
  const baseline = 900;
  const y = (x) => baseline + 96 * Math.sin(x / 300 + 0.4) + 30 * Math.sin(x / 130);
  const slope = (x) => (96 / 300) * Math.cos(x / 300 + 0.4) + (30 / 130) * Math.cos(x / 130);
  let d = '';
  for (let x = -40; x <= WIDTH + 40; x += 16) d += `${x === -40 ? 'M' : 'L'}${x} ${y(x).toFixed(1)}`;
  // The point of tangency drifts along the curve: once for the title, once for the close.
  const px = t < 30 ? 330 + 38 * t : 1080 + 38 * (t - 51.5);
  const m = slope(px);
  const reach = 330 / Math.hypot(1, m);
  return (
    <div style={{ position: 'absolute', inset: 0, background: C.backdrop }}>
      {/* The browser gives <math> its own font; give it the app's. */}
      <style>{`math { font-family: ${F.math}; }`}</style>
      <div style={{ position: 'absolute', inset: 0, backgroundImage: `linear-gradient(${C.ruleStrong} 1px, transparent 1px), linear-gradient(90deg, ${C.ruleStrong} 1px, transparent 1px)`, backgroundSize: '60px 60px', opacity: 0.2 }} />
      <div style={{ position: 'absolute', inset: 0, background: `radial-gradient(1200px 760px at 50% 46%, ${C.paper} 0%, rgb(251 250 247 / 0%) 100%)` }} />
      {curve > 0 ? (
        <svg width={WIDTH} height={HEIGHT} style={{ position: 'absolute', inset: 0, opacity: curve }} fill="none" strokeLinecap="round">
          <path d={d} stroke={C.ruleStrong} strokeWidth="2.5" />
          <path d={`M${px - reach} ${y(px) - m * reach}L${px + reach} ${y(px) + m * reach}`} stroke={C.accent} strokeWidth="2" opacity="0.5" />
          <circle cx={px} cy={y(px)} r="7" fill={C.accent} />
        </svg>
      ) : null}
    </div>
  );
};

/** MathML made by the app's own typesetter (see make-math.mjs). */
export const Formula = ({ html, size = 40, style }) => (
  <span style={{ fontFamily: F.math, fontSize: size, lineHeight: 1.2, ...style }} dangerouslySetInnerHTML={{ __html: html }} />
);
