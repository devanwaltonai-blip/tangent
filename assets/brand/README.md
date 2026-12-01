# Branding (optional)

The home screen can show one quiet line at the bottom: a logo and a few words,
such as the name of the school that hands the app out. Nothing is shown unless
you add the files below; the open-source build ships without any.

## Adding a line

Create `brand.json` in this folder:

```json
{ "line": "Mathematics, Example University", "logoTone": "light" }
```

and, if you want a logo beside it, put `logo.svg` (or `logo.png`) next to it.

| File | What it is |
| --- | --- |
| `brand.json` | `"line"`: the text shown. `"logoTone"`: what the logo file looks like (see below). |
| `logo.svg` / `logo.png` | The logo. Shown 34 px tall, at half opacity, brightening when pointed at. |
| `logo-dark.svg` / `logo-dark.png` | Optional: a separate file for dark mode. |

`"logoTone"` tells the app how to keep a one-colour logo readable on both themes
without editing the file: `"light"` for a white mark (it is shown dark on the
light theme), `"dark"` for a black one (shown light on the dark theme). Leave it
out for a full-colour logo that should be shown exactly as it is. If you supply
`logo-dark`, each file is used as it is on its own theme.

Delete `brand.json` to show nothing again.

## Before you ship someone's logo

`brand.json` and `logo*` are ignored by git on purpose, so a local experiment
cannot end up in a public repository. A name and a logo belong to their owner:
check the organisation's identity guidelines, and make sure the line is a claim
they are willing to make, before distributing a build that carries them.
