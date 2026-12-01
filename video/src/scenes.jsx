// The seven scenes. Times are seconds of video; `vo(x)` turns a moment of the
// narration into one. Every cue points at a named moment of a recorded take.

import React from 'react';
import math from './math.json';
import { C, F, HEIGHT, WIDTH, clamp01, easeInOut, easeOut, lerp, rise, span, vo } from './lib.js';
import { Footage, Sheet, TAKES, videoTime } from './Footage.jsx';
import { Check, Copy, Formula, Keycap, Lead, Mark, Point, Rise } from './parts.jsx';

const marks = (take) => TAKES[take].marks;
const rects = (take) => TAKES[take].rects;

export const SCENES = {
  title: [0, 6.5],
  type: [6.3, 16.75],
  drag: [16.55, 23.85],
  check: [23.65, 34.15],
  author: [33.95, 41.25],
  grade: [41.05, 51.75],
  close: [51.55, 60.5],
};

// --- 1. Title -------------------------------------------------------------------

export const Title = ({ t }) => (
  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 34 }}>
      <Mark size={150} draw={clamp01((t - 0.25) / 1.3)} />
      <Rise t={t} at={0.85} dur={0.7} lift={24}>
        <div style={{ font: `400 168px/1 ${F.text}`, letterSpacing: '-0.02em', color: C.ink }}>Tangent</div>
      </Rise>
    </div>
    <Rise t={t} at={vo(1.7)} dur={0.8} style={{ marginTop: 38 }}>
      <div style={{ font: `italic 400 44px/1.2 ${F.text}`, color: C.muted }}>Calculus homework that feels like writing math.</div>
    </Rise>
  </div>
);

// --- 2. Typing --------------------------------------------------------------------

const typeCues = (() => {
  const m = marks('type');
  return [
    { at: 6.45, take: 'type', from: m.click - 220 },
    { at: vo(6.17) + 0.85, take: 'type', from: m.typing - 80 },
    { at: vo(8.18) + 0.2, take: 'type', from: m.slash - 110 },
    { at: vo(10.24) + 0.25, take: 'type', from: m.caret - 110 },
    { at: vo(13.0), take: 'type', from: m.keys + 150 },
    { at: vo(13.0) + 1.75, take: 'type', from: m.enter - 110 },
  ];
})();

export const Typing = ({ t }) => {
  const r = rects('type');
  const field = { x: 540, y: r.field.y + 40 };
  const keys = TAKES.type.keys.map((k) => ({ ...k, at: videoTime(typeCues, 'type', k.t) }));
  const row = (from, to) => keys.slice(from, to).map((k, i) => (
    <Keycap key={i} strong={k.k === '/' || k.k === '^'} shown={rise(t, k.at, 0.22)}>{k.k === '-' ? '−' : k.k}</Keycap>
  ));
  const note = (at, text) => (
    <span style={{ font: `italic 400 23px ${F.text}`, color: C.muted, marginLeft: 8, opacity: rise(t, at + 0.15, 0.5) }}>{text}</span>
  );
  const line = { display: 'flex', alignItems: 'center', gap: 9, height: 62 };
  return (
    <>
      <Copy t={t} at={6.45} kicker="Writing" title={<>Type it the way you&rsquo;d say it.</>}>
        <div style={{ marginTop: 34 }}>
          <div style={line}>{row(0, 3)}</div>
          <div style={line}>{row(3, 4)}{note(keys[3].at, 'builds a fraction')}</div>
          <div style={line}>{row(4, 9)}</div>
          <div style={line}>{row(9, 11)}{note(keys[9].at, 'lifts you into an exponent')}</div>
        </div>
        <Lead t={t} at={vo(13.0)} style={{ marginTop: 22 }}>The keys you need appear as you go.</Lead>
      </Copy>
      <Footage
        t={t}
        cues={typeCues}
        camera={[
          { x: 564, y: 330, s: 1 },
          { at: 6.75, dur: 1.1, x: field.x, y: field.y, s: 1.6 },
          { at: vo(13.0) - 0.35, dur: 0.9, x: 564, y: 520, s: 1.6 },
          { at: vo(13.0) + 1.45, dur: 0.7, x: field.x, y: field.y, s: 1.6 },
        ]}
        highlights={[
          { rect: r.chip, from: vo(13.0) + 0.1, to: vo(13.0) + 1.5, pad: 5, radius: 18 },
          { rect: r.dock, from: vo(13.0) + 0.3, to: vo(13.0) + 1.5, pad: 5, radius: 18 },
        ]}
        pointer={[[6.3, vo(6.17) + 0.8]]}
      />
    </>
  );
};

// --- 3. Dragging --------------------------------------------------------------------

const dragCues = (() => {
  const m = marks('drag');
  return [
    { at: 16.85, take: 'drag', from: m['hover-term'] - 120 },
    { at: vo(18.31) + 1.2, take: 'drag', from: m['hover-factor'] - 60 },
    // The take goes on to press Enter, which moves the app on to the next problem; the scene stops before that.
    { at: vo(18.31) + 1.85, take: 'drag', from: m['grab-factor'] - 140, speed: 1.2, until: m.enter - 40 },
  ];
})();

export const Dragging = ({ t }) => {
  const r = rects('drag');
  const m = marks('drag');
  const term = [videoTime(dragCues, 'drag', m['grab-term']), videoTime(dragCues, 'drag', m['drop-term']) + 0.5];
  const factor = [videoTime(dragCues, 'drag', m['grab-factor']), videoTime(dragCues, 'drag', m['drop-factor']) + 0.5];
  const tag = (label, [from, to]) => {
    const on = span(t, from, to, 0.22);
    return (
      <span style={{ font: `500 21px ${F.ui}`, padding: '8px 18px', borderRadius: 999, color: on > 0.5 ? C.accent : C.muted, background: on > 0.5 ? C.accentWash : 'transparent', boxShadow: `0 0 0 1px ${on > 0.5 ? 'rgb(35 72 196 / 40%)' : C.ruleStrong}` }}>{label}</span>
    );
  };
  return (
    <>
      <Copy t={t} at={16.8} kicker="Rearranging" title="Pick the math up.">
        <Lead t={t} at={vo(18.31) - 0.1}>Drag a term or a factor. The rest of the expression moves around it.</Lead>
        <Rise t={t} at={vo(18.31) + 0.1} style={{ display: 'flex', gap: 12, marginTop: 30 }}>
          {tag('a term', term)}
          {tag('a factor', factor)}
        </Rise>
      </Copy>
      <Footage
        t={t}
        cues={dragCues}
        camera={[
          { x: 545, y: r.field.y + 24, s: 1.4 },
          { at: 16.7, dur: 6.8, x: 540, y: r.field.y + 24, s: 1.58 },
        ]}
        pointer={[[16.55, 24]]}
      />
    </>
  );
};

// --- 4. Checking, then one PDF ---------------------------------------------------------

const exportCues = (() => {
  const m = marks('export');
  return [
    { at: vo(29.13) - 0.25, take: 'export', from: m.click - 170 },
    { at: vo(30.07) + 0.75, take: 'export', from: m.confirm - 800 },
    { at: vo(30.07) + 1.75, take: 'export', from: m.exported - 130 },
  ];
})();

export const Checking = ({ t }) => {
  const toFootage = clamp01((t - (vo(29.13) - 0.45)) / 0.4);
  const rows = [vo(23.24) + 0.35, vo(25.26) + 0.1, vo(26.59) + 0.15];
  const r = rects('export');
  return (
    <>
      <Copy t={t} at={23.9} kicker="Checking" title="Checked by what it means.">
        <Lead t={t} at={vo(26.59)}>Any equivalent form is correct.</Lead>
        <Lead t={t} at={vo(29.13)} style={{ color: C.ink, marginTop: 20 }}>When you&rsquo;re done: one PDF to hand in.</Lead>
      </Copy>
      <Sheet opacity={1 - toFootage}>
        <div style={{ padding: '64px 92px' }}>
          <Rise t={t} at={23.95}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 18, font: `400 33px ${F.text}` }}>
              <span style={{ color: C.faint }}>4.</span>
              <span>Differentiate <Formula html={math.prompt} size={36} />.</span>
            </div>
          </Rise>
          <div style={{ marginTop: 40, borderTop: `1px solid ${C.rule}` }}>
            {math.answers.map((html, i) => {
              const p = rise(t, rows[i], 0.5);
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 26, height: 142, borderBottom: `1px solid ${C.rule}`, opacity: p, transform: `translateY(${(1 - p) * 16}px)` }}>
                  <Formula html={math.label} size={40} style={{ color: C.muted }} />
                  <span style={{ font: `400 40px ${F.math}`, color: C.muted }}>=</span>
                  <Formula html={html} size={50} />
                  <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, font: `500 22px ${F.ui}`, color: C.ok }}>
                    <Check size={40} draw={clamp01((t - rows[i] - 0.4) / 0.35)} />
                    <span style={{ opacity: rise(t, rows[i] + 0.55, 0.3) }}>Correct</span>
                  </span>
                </div>
              );
            })}
          </div>
          <Rise t={t} at={vo(26.59) + 1.0} style={{ marginTop: 34, font: `italic 400 27px ${F.text}`, color: C.muted }}>
            Three ways to write it. One answer.
          </Rise>
        </div>
      </Sheet>
      {toFootage > 0 ? (
        <Footage
          t={t}
          opacity={toFootage}
          cues={exportCues}
          camera={[
            { x: 700, y: 250, s: 1.25 },
            { at: vo(30.07) - 0.15, dur: 0.8, x: r.dialog.x + r.dialog.w / 2, y: r.dialog.y + r.dialog.h / 2, s: 1.5 },
            { at: vo(30.07) + 1.7, dur: 0.8, x: 700, y: 200, s: 1.22 },
          ]}
          pointer={[[vo(29.13) - 0.3, vo(30.07) + 1.9]]}
        />
      ) : null}
    </>
  );
};

// --- 5. Writing an assignment -------------------------------------------------------------

const authorCues = (() => {
  const m = marks('author');
  return [
    { at: 34.3, take: 'author', from: m.typing - 250 },
    { at: vo(38.11) - 0.2, take: 'author', from: m.publish - 80 },
  ];
})();

export const Authoring = ({ t }) => {
  const r = rects('author');
  const typed = videoTime(authorCues, 'author', marks('author').typed);
  const numbers = Math.max(vo(36.3), typed + 0.1);
  return (
    <>
      <Copy t={t} at={34.15} kicker="For instructors" title="Assignments are plain text.">
        <div style={{ marginTop: 26 }}>
          <Point t={t} at={numbers} first>Different numbers for every student.</Point>
          <Point t={t} at={vo(38.11)}>One file to publish.</Point>
        </div>
      </Copy>
      <Footage
        t={t}
        cues={authorCues}
        camera={[
          { x: 564, y: 342, s: 1 },
                    { at: vo(38.11) - 0.2, dur: 1.0, x: 815, y: 190, s: 1.8 },
        ]}
        highlights={[
          { rect: r.params, from: numbers, to: vo(38.11) - 0.15, pad: 4, radius: 7 },
          { rect: r.note, from: numbers + 0.2, to: vo(38.11) - 0.15, pad: 5, radius: 7 },
        ]}
        pointer={[[vo(38.11) - 0.2, 41.3]]}
      />
    </>
  );
};

// --- 6. Grading ---------------------------------------------------------------------------

const gradeCues = (() => {
  const add = marks('grade-add');
  const credit = marks('grade-credit');
  const out = marks('grade-export');
  return [
    { at: vo(42.65) - 1.0, take: 'grade-add', from: add.click - 200 },
    { at: vo(44.0) - 0.05, take: 'grade-credit', from: credit.click - 250 },
    { at: vo(47.52) - 0.15, take: 'grade-export', from: out.click - 250 },
  ];
})();

export const Grading = ({ t }) => {
  const group = rects('grade-credit').group;
  const credited = videoTime(gradeCues, 'grade-credit', marks('grade-credit').credited);
  return (
    <>
      <Copy t={t} at={41.2} kicker="Grading" title="Grading stays in the app.">
        <div style={{ marginTop: 26 }}>
          <Point t={t} at={vo(42.65)} first>Submissions file themselves.</Point>
          <Point t={t} at={vo(44.0)}>Credit a whole group of matching answers at once.</Point>
          <Point t={t} at={vo(47.52)}>Scores go back in your gradebook&rsquo;s own format.</Point>
        </div>
      </Copy>
      <Footage
        t={t}
        cues={gradeCues}
        camera={[
          { x: 564, y: 330, s: 1 },
          { at: 41.2, dur: 2.6, x: 640, y: 300, s: 1.08 },
          { at: vo(44.0) - 0.05, dur: 0.01, x: 575, y: 330, s: 1.1 },
          { at: vo(44.0), dur: 1.2, x: 575, y: 330, s: 1.22 },
          { at: vo(47.52) - 0.15, dur: 0.01, x: 590, y: 320, s: 1 },
          { at: vo(47.52), dur: 1.4, x: 600, y: 300, s: 1.05 },
        ]}
        highlights={[{ rect: group, from: credited + 0.05, to: credited + 1.6, pad: 0, radius: 6 }]}
        pointer={[[vo(42.65) - 0.9, 51.8]]}
      />
    </>
  );
};

// --- 7. Close ------------------------------------------------------------------------------

export const Close = ({ t }) => {
  const lines = [['No server.', vo(51.23)], ['No accounts.', vo(52.24)], ['Free and open source.', vo(53.48)]];
  const leave = easeInOut((t - (vo(55.86) - 0.75)) / 0.6);
  const arrive = vo(55.86) - 0.3;
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: 1 - leave, transform: `translateY(${-leave * 30}px)` }}>
        {lines.map(([text, at]) => (
          <Rise key={text} t={t} at={at - 0.1} dur={0.6} lift={22}>
            <div style={{ font: `400 92px/1.16 ${F.text}`, letterSpacing: '-0.014em', color: C.ink }}>{text}</div>
          </Rise>
        ))}
      </div>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 30 }}>
          <Mark size={132} draw={clamp01((t - arrive) / 1.0)} />
          <Rise t={t} at={arrive + 0.35} dur={0.7} lift={22}>
            <div style={{ font: `400 150px/1 ${F.text}`, letterSpacing: '-0.02em', color: C.ink }}>Tangent</div>
          </Rise>
        </div>
        <Rise t={t} at={arrive + 1.2} dur={0.7} style={{ marginTop: 40 }}>
          <div style={{ font: `500 30px ${F.ui}`, color: C.muted, letterSpacing: '0.01em' }}>github.com/devanwaltonai-blip/tangent</div>
        </Rise>
      </div>
    </div>
  );
};

export { WIDTH, HEIGHT, easeOut, lerp };
