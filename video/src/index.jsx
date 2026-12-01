// Tangent: the overview video.
//
//   npm run studio     edit with a live preview
//   npm run render     write out/tangent-overview.mp4

import React from 'react';
import { AbsoluteFill, Audio, Composition, Sequence, registerRoot, staticFile, useCurrentFrame } from 'remotion';
import { C, DURATION, F, FPS, HEIGHT, VO_FILE, VO_OFFSET, WIDTH, clamp01, span } from './lib.js';
import { PANEL } from './Footage.jsx';
import { Backdrop } from './parts.jsx';
import { Authoring, Checking, Close, Dragging, Grading, SCENES, Title, Typing } from './scenes.jsx';

const FADE = 0.22;

/** Shows a scene during its window, dissolving in and out where windows overlap. */
const Scene = ({ t, window: [from, to], first, last, children }) => {
  if (t < from || t > to) return null;
  const opacity = (first ? 1 : clamp01((t - from) / FADE)) * (last ? 1 : clamp01((to - t) / FADE));
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
};

const Overview = () => {
  const t = useCurrentFrame() / FPS;
  // The sliding tangent is there for the title and the close, and stays out of the way in between.
  const curve = Math.max(span(t, -1, SCENES.title[1] - 0.3, 0.5), span(t, SCENES.close[0] + 0.2, DURATION + 1, 0.6)) * 0.9;
  const end = clamp01((DURATION - t) / 0.5);
  return (
    <AbsoluteFill style={{ background: '#efebe2' }}>
      <Backdrop t={t} curve={curve} />
      <AbsoluteFill style={{ opacity: Math.min(1, t / 0.4) * end }}>
        <Scene t={t} window={SCENES.title} first><Title t={t} /></Scene>
        <Scene t={t} window={SCENES.type}><Typing t={t} /></Scene>
        <Scene t={t} window={SCENES.drag}><Dragging t={t} /></Scene>
        <Scene t={t} window={SCENES.check}><Checking t={t} /></Scene>
        <Scene t={t} window={SCENES.author}><Authoring t={t} /></Scene>
        <Scene t={t} window={SCENES.grade}><Grading t={t} /></Scene>
        <Scene t={t} window={SCENES.close} last><Close t={t} /></Scene>
      </AbsoluteFill>
      <Sequence from={Math.round(VO_OFFSET * FPS)}>
        <Audio src={staticFile(VO_FILE)} />
      </Sequence>
    </AbsoluteFill>
  );
};

// Short silent loops for the project page: one scene's footage, cropped to the app window.
const clip = (Scene, from) => () => {
  const t = from + useCurrentFrame() / FPS;
  return (
    <AbsoluteFill style={{ background: C.paper }}>
      <style>{`math { font-family: ${F.math}; }`}</style>
      <div style={{ position: 'absolute', left: -PANEL.x, top: -PANEL.y, width: WIDTH, height: HEIGHT }}>
        <Scene t={t} />
      </div>
    </AbsoluteFill>
  );
};
const CLIPS = [
  ['ClipType', clip(Typing, 6.6), 10],
  ['ClipDrag', clip(Dragging, 16.8), 7],
  ['ClipAuthor', clip(Authoring, 34.2), 7],
  ['ClipGrade', clip(Grading, 42.4), 9.2],
];

registerRoot(() => (
  <>
    <Composition id="Overview" component={Overview} width={WIDTH} height={HEIGHT} fps={FPS} durationInFrames={Math.round(DURATION * FPS)} />
    {CLIPS.map(([id, component, seconds]) => (
      <Composition key={id} id={id} component={component} width={PANEL.w} height={PANEL.h} fps={FPS} durationInFrames={Math.round(seconds * FPS)} />
    ))}
  </>
));
