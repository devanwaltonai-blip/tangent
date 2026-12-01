# The overview video

The one-minute video on the project page, and the short loops beside each
feature, are built from the app itself. Nothing in them is a mock-up.

| File | What it does |
| --- | --- |
| `capture.js` | Launches the real app with a throw-away profile, drives it with real key and mouse events, and records what it draws: frames, plus when every key press, mouse position and named moment happened. |
| `make-math.mjs` | Typesets the few formulas drawn outside the footage with the app's own parser and MathML writer, and fails if the app's own checker does not accept every "equivalent answer" the video shows as correct. |
| `src/` | A [Remotion](https://www.remotion.dev) project. `scenes.jsx` is the edit: each scene says which recorded moment should be on screen at which moment of the narration. `Footage.jsx` replays a recording in true time with a camera and the mouse pointer. |
| `render.mjs` | Renders the overview, the four loops, and their poster frames into `out/`. |
| `stills.mjs` | Renders single frames, for checking a change without rendering everything. |
| `public/vo/narration.mp3` | The narration: a synthetic voice (ElevenLabs), generated from the script below. |

## Rebuilding it

From the repository root, with the app's own dependencies installed (`npm install`):

```
npx electron video/capture.js      # records the app into video/public/rec (about a minute)
cd video
npm install
npm run fonts                      # copies the app's fonts into public/fonts
npm run math                       # typesets and checks the formulas
npm run render                     # writes out/*.mp4 and out/*.jpg
```

Then copy `out/*.mp4` and `out/*.jpg` into `docs/media/`. `npm run studio` opens
Remotion's editor with a live preview.

The recording is taken at twice the window's size, so close-ups stay sharp, and
the window can sit off-screen while it runs (set `CAPTURE_X`, for example to
`-2400`). The class that hands in work in the grading scenes is made of
mathematicians; no real student data is involved.

Timings in `src/scenes.jsx` are written against this narration file. If you
record a new one, the `vo(...)` moments there are the numbers to move.

## The script

> This is Tangent. Calculus homework that feels like writing math.
>
> Type it the way you'd say it. A slash builds a fraction. A caret lifts you into
> an exponent. And the keys you need appear as you go.
>
> Then, pick the math up. Drag a term or a factor, and the expression rearranges
> around it.
>
> Answers are checked by what they mean, not how they're typed, so any equivalent
> form is correct. When you're done, Tangent exports one PDF to hand in.
>
> Instructors write assignments in plain text, with different numbers for every
> student, and publish a single file.
>
> Grading stays in the app. Drop in the submissions, give partial credit to a
> whole group of matching answers at once, and export scores in your gradebook's
> own format.
>
> No server. No accounts. Free, and open source.
>
> Tangent.

## A note on licences

Remotion is not MIT-licensed: it is free for individuals and small teams and
needs a company licence beyond that. It is used here only to build the video and
is not part of the app. Check its terms before using it inside an organisation.
