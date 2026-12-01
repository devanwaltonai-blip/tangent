# Tangent

**Calculus homework that feels like writing math.** A small desktop app for
Calculus I–III. Students write answers directly as typeset math in STIX Two Math
(`/` makes a fraction, `^` an exponent, and any piece can be picked up and moved),
get them checked on the spot, and export **one PDF** to hand in. Instructors write
assignments as plain text and grade the whole class in a **gradebook inside the
app**: drop in the zip the LMS gives you, review answers in groups, and get the LMS's
own gradebook file back with the scores filled in.

There is no server and there are no accounts. The only thing a school hosts is the
download.

**[Project page and one-minute overview video](https://devanwaltonai-blip.github.io/tangent/)**

![A problem set open in Tangent, with typeset answers checked as correct](docs/media/work.png)

> Status: a proof of concept, tested on Windows 11 only. "Tangent" is a working
> title. See [Not done yet](#not-done-yet) before relying on it.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```
git clone https://github.com/devanwaltonai-blip/tangent.git
cd tangent
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Launch the app |
| `npm test` | Unit tests: parser, checker, the editor's keystrokes and drags, assignment format, gradebook, PDF and zip handling |
| `npm run smoke` | Drive the real app end to end with real key and mouse events and save screenshots plus the files it produced |
| `npm run dist` | Build the Windows installer into `dist/` |
| `npm run check-dist -- <Tangent.exe>` | Launch a packaged build with a throw-away profile and check it from the outside |

On first launch, pick one of the three bundled samples (Calc I, II, III).

![The home screen: an assignment in progress, and the three bundled samples](docs/media/home.png)

## Installer

**[Download the latest installer](https://github.com/devanwaltonai-blip/tangent/releases/latest)**
for Windows 10 and 11 (64-bit). It is an **unsigned preview**: Windows will warn
about it, and may refuse it. Read the paragraph on signing below before you send it
to anyone.

It is a one-click, per-user installer: no administrator rights, it installs under
the user's own profile, adds a Start-menu shortcut and an uninstaller, and registers
`.hwx` so that double-clicking an assignment downloaded from the LMS opens it in
the app.

Each release is built by GitHub Actions from the tagged source
(`.github/workflows/build.yml`), and the same run checks what it built before
publishing it. It starts the packaged app and, from the outside, confirms that it
serves itself from its sealed archive, loads its fonts, opens an assignment, builds
a fraction from real key events and checks it, and opens the instructor screens.
Then it runs the installer silently on the build machine and repeats those checks
against the installed copy. `SHA256SUMS.txt` is published beside the installer.
`npm run dist` builds the same installer locally.

What is unconfirmed: the installer's visible, non-silent flow; the uninstaller; a
Windows account whose name contains a space; and opening a `.hwx` by double-click
on a release build (that was verified once, on an earlier build installed by hand,
including a file name with spaces and a second file going to the same window).

**The builds are unsigned, and that is a blocker, not a nuisance.** A copy downloaded
from the web gets the SmartScreen warning ("Windows protected your PC"), which can be
clicked through. Windows 11's *Smart App Control* does not offer that choice: in
testing it let some unsigned builds run and refused another outright ("An Application
Control policy has blocked this file"). Which builds it lets through is not
predictable, and it cannot be turned back on once a user turns it off, so asking
students to disable it is not an answer. Signing the executable and the installer
with a code-signing certificate is the first thing to sort out before this goes to a
class. Until then, anyone Smart App Control stops should run the app from source.

The app's 0.8 MB of code rides on Electron's runtime, which is the other 112 MB.

## The loop

```
 Instructor                       Student                        Instructor
 ──────────                       ───────                        ──────────
 write ps3.hw ──Publish──▶ ps3.hwx  (posted on the LMS)
       │                   open, answer, check
       │                   Export ──▶ "PS3 - Lovelace.pdf" ──▶ handed in on the LMS
       │
       └─ key kept in the gradebook          LMS: download all submissions (one zip)
                                                          │
                              Gradebook ◀── drop the zip ─┘
                              every PDF files itself; review answers in groups
                              Export grades ──▶ the LMS's own gradebook file, filled in
```

The LMS is touched once per assignment (download the zip) and once whenever grades
should go back (import one file). Nothing is graded there.

**The PDF is both things at once.** It is an ordinary, readable PDF (score in the
top corner, every answer typeset, what was typed underneath). It also carries a
machine-readable copy of the answers, appended as a standard PDF incremental update,
so the instructor's app can read it back without OCR or retyping.

**Grades never trust the student's computer.** The instructor's copy re-grades every
submission from the raw answers against the instructor's own key. A submission that
was edited by hand, belongs to a different version, used more attempts than allowed,
or shows a score that doesn't match is flagged.

## Grading

The gradebook is the instructor's second tab. It is one file on the instructor's own
computer; nothing is sent anywhere.

![The gradebook: one row per student, one column per assignment](docs/media/gradebook.png)

**Submissions file themselves.** Add the zip your LMS produces for "download all
submissions" as it is (or loose PDFs, or drag either into the window). The zip is read
in place. Each PDF's embedded record says which assignment and which student it is, so
one drop can cover several assignments at once. If a student hands in twice, the later
export counts. Files with no record (a scan, a re-saved PDF) are reported, and work
for an assignment whose key isn't in the gradebook waits until you add it.

**Answers are graded in groups, not one student at a time.** Open an assignment and
each problem lists the distinct answers the class gave. Because checking is numeric,
answers that are the same function are the same row however they were typed:
`3x^2 cos(x)`, `cos(x)*3x^2` and `3 x^2 cos x` are one group of three. So is "right,
but missing + C", whatever form the antiderivative took. Give a group 0, ½ or full
credit once and it applies to everyone in it, including anyone who hands in later.
On randomized problems every student's numbers differ, so wrong answers are listed
per student.

**Fix a key, and everything regrades.** Raw answers are kept, so publishing a
corrected assignment (or adding its source again) regrades all work already handed in.

**Grades go back in your LMS's own file.** Export the gradebook from your LMS as CSV
and add it once. That file becomes the class list (students with nothing handed in
show as missing) and the shape grades go back in: the export is the same file, same
rows and columns, with one column per assignment filled in, reusing a column the LMS
already has for that assignment. The app does not need to know which LMS it is;
tested against a Canvas-style and a Moodle-style layout (semicolons, split names).
Students are matched by anything the LMS knows them by: the user id in a downloaded
file's name, an email, the part before the @, a student number, or their name.
Without a roster the export falls back to Canvas's import layout.

What this does not do: talk to the LMS directly. Skipping the download and the import
as well would need the LMS's API (a personal access token, and code per LMS) or an LTI
tool, which is a server; both are outside what a download-only app can promise.

## Writing an answer

The answer box *is* the math: there is no separate text line and preview.

| Type | What happens |
| --- | --- |
| `/` | What you just typed becomes the numerator; the caret drops into the denominator. `2x/3` gives (2x)/3, `a+b/c` gives a + b/c. |
| `^`  `_` | The caret moves up into an exponent, or down into a subscript. |
| `Space` or `→` | Steps back out of the box you are in. `↓` leaves an exponent, `↑`/`↓` switch between numerator and denominator. |
| `sqrt` `pi` `theta` `inf` … | Turn into √ π θ ∞ as soon as the word is finished. `sin`, `ln` … go upright. |
| `(` `\|` `<` | Open a matching pair (parentheses, absolute value, vector), and `)` `\|` `>` step out of it. |
| `)` then `^` | Raises what the parentheses held: `2/(x-1)^2` is 2 over (x − 1)², as the same keys read on paper. Leave a fraction with `→` or `Space` instead and `^` raises the whole fraction. |
| `Backspace` | Deletes a symbol. After a structure it steps *into* it; at the start of a box it takes the structure apart and keeps the contents. |
| `Shift`+arrows, `Ctrl+A` | Select. Typing replaces the selection; `/` or `(` wraps it. |
| `Ctrl+Z` / `Ctrl+Y`, copy, paste | Undo and redo; the clipboard carries plain text like `(x+1)/(x-1)`. |

Calculator-style typing gives the same result as Desmos-style typing: in `x^(2x)`,
`sqrt(x+1)` and `(x+1)/(x-1)` the parentheses are absorbed by the box they open,
so nobody has to learn a second habit. One difference from a plain text box, shared
with Desmos: after `x^2` you are still in the exponent until you step out, so
`x^2+1` is x²⁺¹ and `x^2 +1` is x² + 1.

**It tells you where you are.** An empty box suggests what an answer to that kind of
question looks like ("a number, inf, or DNE" on a limit, "like x^2/2 + C" on an
indefinite integral); it never hints at the answer itself. While the caret is inside
a box, a chip above the key dock says so ("Leave exponent · Space") and clicking it
steps out, which takes care of the one surprise in this style of typing. When a
structure forms, the pieces already there glide into it, so you can see that `2x`
became the numerator. A rail at the window's edge shows every problem, which are
done, and jumps to any of them.

**Grab it.** Point at any piece and it lights up: that is what a drag would pick up.
A factor moves on its own (with its exponent, or with its argument if it is a
function); a `+` or `−`, or the only factor of a term, takes the whole term with its
sign. Press and drag, and the piece lifts off the line and leans into its motion; a
slot shows where it would land, gliding from place to place as the rest of the
expression re-typesets around it. Let go and it settles in. Let go far away, or press
`Esc`, and it goes home. `Ctrl+Z` undoes it. A plain click still just places the caret.

This follows the *declarative dragging* idea from the Dragology project
(declarative-dragging.github.io): picking a piece up computes every state it could be
dropped into, each is laid out once to learn where the piece would sit, and the view
shows whichever candidate puts it nearest the pointer. No code from that project is
used. What it does **not** do yet is algebra: reordering terms or factors keeps the
value (tested), but carrying a factor across a fraction bar simply moves it — the app
does not flip an exponent's sign, distribute, or factor for you.

## Writing an assignment

Plain text, one file. `---` separates problems. Math goes between dollar signs, in the
same syntax students type.

```
title: Problem Set 3 — Limits and Derivatives
course: Calculus I
due: 2027-07-12
attempts: 3
feedback: instant

---
points: 2
Differentiate $f(x) = x^3 sin(x)$.

answer: f'(x) = 3x^2 sin(x) + x^3 cos(x)

---
points: 2
params: a = 2..5
Let $y = e^(a x^2)$. Find $deriv(y, x)$.

answer: deriv(y, x) = 2a x e^(a x^2)

---
points: 1
True or false: if $f'(c) = 0$, then $f$ has a local extremum at $x = c$.

choice: True | *False
```

| Line | Meaning |
| --- | --- |
| `title:` `course:` `due:` `id:` | Header. `id` defaults to a slug of course + title. |
| `attempts: 3` | Tries per answer. `unlimited` allowed. Multiple choice always gets one. |
| `feedback: instant` or `deferred` | Instant: students see right/wrong as they go. Deferred: the published file contains **no answer key**; grading happens only in the instructor's app. |
| `points: 2` | Per problem, split evenly across its answer fields. |
| `params: a = 2..9, n = 2\|3\|5` | Randomized per student (seeded by assignment + student ID), usable in the prompt and the key. |
| `answer: …` | An answer field. `lhs = rhs` shows `lhs =` as a typeset label and uses `rhs` as the key. |
| `answer(tol=1%): …` `answer(domain=1..5): …` | Numeric tolerance; sampling interval when the key is undefined on [−2, 2]. |
| `choice: A \| *B \| C` | Multiple choice; `*` marks the correct option. |
| `**bold**`, `$$ … $$` | Emphasis; a centred display formula. |

Notation for prompts: `int(f, x)`, `int(f, x, a, b)`, `lim(f, x, a)`, `lim(f, x, 0, +)`,
`sum(f, n, 1, inf)`, `deriv(f, x)`, `deriv(f, x, 2)`, `pderiv(f, x, y)`, `grad(f)`,
`dot(u, v)`, `cross(u, v)`, `<1, 2, 3>`, `|x|`, `x_0`, `f'(x)`, `n!`, `root(3, x)`,
`log_2(x)`, Greek letters by name (`theta`, `rho`, `phi` …).

The editor previews the page as you type and lists problems by line: unreadable
math, a key that can't be evaluated on its sampling interval, a missing answer.

![Writing an assignment: plain text on the left, the typeset page on the right](docs/media/author.png)

## How answers are checked

By numeric sampling, the method WeBWorK has used for decades. The key and the answer
are each compiled once into a closure and evaluated at six seeded random points where
the key is defined; they must agree to a relative 10⁻⁶.

- Any equivalent form is accepted: `x^2(3 sin x + x cos x)` for `3x² sin x + x³ cos x`.
- **Antiderivatives** must differ from the key by a constant, and must contain `+ C`
  (a missing `+ C` gets its own message).
- **Numbers** accept exact forms or decimals within 0.1 % (configurable).
- **Vectors** `<a, b, c>` compare component-wise. `inf`, `-inf` and `DNE` match literally.
- `n`, `k`, `m`, `i`, `j` are sampled as whole numbers, so series terms like
  `(-1)^n/(2n)!` work.
- **Typos are not attempts.** Unbalanced parentheses, an unknown variable, or a
  2-vector where a 3-vector is expected produce a hint and cost nothing.

Sample points and randomized parameters come from seeds, so the student's app and
the instructor's app always reach the same verdict.

No computer-algebra system or checking service is involved. What this method cannot do
is judge *form* ("fully factored", "simplified"); neither can equivalence checking with
a CAS without extra rules.

## Design choices

- **No runtime dependencies.** Electron is the only thing installed to run the app;
  the two `@fontsource` packages are just the source of the font files. No framework,
  no bundler, no build step. About 7,200 lines including CSS; 0.8 MB on top of the
  runtime. The structural editor is part of that, not a library: a ~700-line model
  (`src/core/mathtree.js`, no DOM, unit-tested keystroke by keystroke) and a ~500-line view.
- **The browser engine is the typesetter.** Math is emitted as MathML and laid out by
  Chromium using the OpenType MATH table in STIX Two Math. No MathJax or KaTeX to load.
- **Contextual controls.** One key dock appears while an answer field has focus, and
  its first keys depend on the problem: `+ C` on an indefinite integral, `∞` and `DNE`
  on a limit, `⟨ , ⟩` on a vector, `n!` on a series. The Check button exists only when
  there is something new to check. Solved fields collapse to the typeset answer.
- **Motion is feedback.** Three durations (90, 150, 220 ms) and one easing curve, used
  everywhere; only transforms and opacity are animated; nothing loops except the
  caret. Things arrive, respond and leave: a screen settles in, a right answer draws
  its check mark, a wrong one shakes its head, a credited row flashes. Plain typing is
  never animated. The system's "reduce motion" setting turns all of it off, and the
  drag code takes a separate, immediate path in that case (tested).
- **Branding is a file, not code.** A school can put one quiet line and its logo at
  the foot of the home screen by adding `assets/brand/brand.json`; a one-colour logo
  is shown in ink on paper in either theme without editing the file. The repository
  ships none. See the README in that folder.
- **Portable core.** `src/core` has no DOM and no Node APIs, and `src/renderer` reaches
  the outside world through one small `window.host` object. The same code could be
  served as a web page later; only `src/main` is Electron-specific.
- **Locked down.** Sandboxed renderer, context isolation, a strict CSP (no inline
  script or style, no network), a custom `app://` scheme instead of `file://`, no
  navigation, no new windows, and IPC handlers that only answer the app's own page.

## Footprint (measured, dev build, Windows 11)

| | |
| --- | --- |
| Process start → interactive home screen | 0.3–0.6 s warm (3.4 s on the very first launch) |
| One keystroke, typed to typeset (including layout) | ≈ 2 ms; ≈ 4 ms for a deletion |
| Private memory, idle on an open assignment | ≈ 150–160 MB across 4 processes |
| …with GPU acceleration left on | ≈ 243 MB |
| Peak during the full end-to-end test | ≈ 220 MB |

The startup figure was measured on version 0.2.0 and has not been re-measured since.

The one setting that matters is `app.disableHardwareAcceleration()`: the app is static
text, so it draws in software and the GPU process drops from 111 MB to 19 MB. V8 lite
mode and the usual "disable background features" switches were measured too and made no
difference, so they are not used.

Honest context: ~150 MB is small for Electron, not small in absolute terms. About half
of it (≈ 75 MB) is Electron's own main process; the page itself is ≈ 40 MB. To
reproduce, set the environment variable `SMOKE_FOOTPRINT=1` and run `npm run smoke`.

## What the security model is, and is not

- An **instant-feedback** assignment has to ship its answer key to the student's
  machine. The key is encrypted in the file so it can't be read in a text editor, but
  the decryption key ships inside the app: this is obfuscation. A determined student
  can extract answers, and can reset their own attempt counter.
- A **deferred-feedback** assignment ships no key at all. Use it for anything that
  should behave like a quiz.
- Submissions are signed the same way: edits are *evident*, not impossible. Because
  every submission is re-graded from its raw answers, forging a score achieves nothing;
  what remains is the ordinary homework problem of where the answers came from.
- Per-student randomized parameters make copied answers wrong.
- No student data leaves the device except inside the PDF the student uploads to
  Canvas. The app makes no network requests.

## Not done yet

- **Not signed, no updates.** The Windows installer (see above) is unsigned:
  SmartScreen warns, and Smart App Control can refuse it outright. A macOS
  build would need an Apple Developer account and notarization. There is no update
  channel: a new version means a new download.
- **Tested on Windows only.** macOS and Linux are expected to work but are unverified,
  and no installer is configured for them.
- **No export has been imported into a real LMS.** Filling in the LMS's own file is
  tested against Canvas-style and Moodle-style layouts written by hand, not against a
  live course; do one import with a test student before trusting it.
- **Gradebook limits.** A student the app can't match to the roster is shown and left
  out of the export; there is no way yet to match them by hand. Credit is set per
  answer group, with no free-form per-student override or comments. One gradebook,
  not one per course section. Zips over 4 GB must be unzipped first.
- **The gradebook holds student records.** Names, IDs and answers sit in one file on
  the instructor's computer (`%APPDATA%/Tangent/data/instructor/gradebook.json`),
  unencrypted, like a folder of downloaded submissions would.
- **Accessibility is not audited.** Native MathML is screen-reader friendly in
  principle, but nothing has been tested with a reader. The exported PDF is **not
  tagged**: Electron's tagged-PDF option is switched on, yet the files it produced in
  testing contain no structure tree.
- **Desktop only.** Electron does not run on iPads, phones or managed Chromebooks.
- **Editor limits.** Mouse and keyboard only; touch and pen are untested. A screen
  reader hears the field's label, not the math inside it. No n-th root or matrix
  structures yet (`x^(1/3)` works). Dragging rearranges; it is not a rewrite system.
- Missing answer types: intervals (`(-inf, 2] U (3, inf)`), equations (`y = 2x + 1`),
  vector-valued antiderivatives, free response / file upload. No graphs or images in
  prompts. No late-policy handling (Canvas already timestamps submissions).

## Layout

```
src/core/       parse.js  mathml.js  evaluate.js  check.js   the math engine
                mathtree.js                                  the structural editor's model
                source.js  grade.js  rng.js                  assignments, grading
                gradebook.js  canvas.js                      answer groups, roster, export
src/main/       main.js  preload.cjs  pdf.js  zip.js  seal.js  store.js
src/renderer/   index.html  styles.css  app.js
                ui/matheditor.js  ui/mathfield.js  ui/instructor.js  ui/dom.js
                views/home.js  work.js  author.js  grade.js
samples/        three .hw assignment sources (Calc I, II, III)
assets/fonts/   STIX Two Math, STIX Two Text (SIL Open Font License)
assets/brand/   optional: a school's line and logo for the home screen (none shipped)
build/          icon.png (drawn by scripts/make-icon.js)
test/           node --test
scripts/        smoke.js (end-to-end), check-packaged.js, make-icon.js, copy-fonts.js
docs/           the project page (GitHub Pages) and its media
video/          the overview video: a script that records the real app, and a Remotion project
```

Student progress lives in the app-data folder (`%APPDATA%/Tangent/data` on Windows) as
small JSON files.

## The video and the page

The overview video is made from the app itself. `video/capture.js` drives the real
app with real key and mouse events and records what it draws; `video/src` is a
[Remotion](https://www.remotion.dev) project that cuts those recordings to the
narration. The formulas drawn outside the footage are typeset by the app's own code,
and the "three ways to write it" shown as correct are checked by the app's own checker
when the video is built. See [video/README.md](video/README.md). The narration is a
synthetic voice (ElevenLabs).

The project page is plain HTML in `docs/`, published with GitHub Pages.

## Licence

[MIT](LICENSE). The STIX Two fonts in `assets/fonts` are under the SIL Open Font
License 1.1 (`assets/fonts/OFL.txt`). The drag-to-rearrange interaction follows the
*declarative dragging* idea from the Dragology project; no code from it is used.
