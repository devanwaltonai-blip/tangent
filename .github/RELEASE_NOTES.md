**An unsigned preview for Windows 10 and 11 (64-bit).** Tangent is a proof of concept: read [Not done yet](https://github.com/devanwaltonai-blip/tangent#not-done-yet) before relying on it.

### Installing

1. Download `Tangent-Setup-{{version}}.exe` below and run it. It installs for your user only (no administrator rights), adds a Start-menu shortcut, and opens `.hwx` assignment files when you double-click them.
2. On first launch, pick one of the three bundled samples (Calculus I, II, III).

### Windows will warn you about it

The installer is not code-signed yet, so:

- **"Windows protected your PC"** (SmartScreen): choose **More info**, then **Run anyway**.
- **"An Application Control policy has blocked this file"** (Smart App Control): there is no way past this for an unsigned app. Please do not switch Smart App Control off for it, because Windows will not let you switch it back on. [Run Tangent from source](https://github.com/devanwaltonai-blip/tangent#run-it) instead.

### Checking your download

`SHA256SUMS.txt` holds the installer's SHA-256. In PowerShell:

```
Get-FileHash .\Tangent-Setup-{{version}}.exe
```

This installer was built by GitHub Actions from this tag's source. The same run started the packaged app and checked it from the outside, then ran the installer and checked the installed copy. There is no update channel yet: a new version is a new download.
