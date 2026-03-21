# Desktop Audit Runbook

This runbook is the minimum verification path for the Electron/Desktop surface.

## Environment

- Use Node.js 22.12 or newer.
- Run `npm install` in the same environment you build in.
- Do not share one `node_modules` tree across Windows and WSL for native packages.

## Audit Commands

Run the desktop audit checks from the repo root:

```bash
npm run audit:desktop
```

That script covers:

- desktop smoke tests
- lint
- desktop renderer build

Run packaging in an unrestricted shell:

```bash
npm run desktop:dist
```

`desktop:dist` downloads Electron into the user cache directory and writes the
packaged output to `dist-electron/`.

## Platform Packaging

Use explicit packaging scripts so the target matches the shell you are in.

For a Windows installer, use Windows PowerShell in the repo root:

```powershell
cd V:\GitHub\privmeta
nvm use 22
npm install
npm run desktop:dist:win
```

For a Linux unpacked desktop bundle, use WSL or Linux:

```bash
npm run desktop:dist:linux
```

If `dist-electron/` already contains artifacts from an older run, check file
timestamps before assuming the current package step produced them.

## What The Smoke Tests Cover

- `electron/main-utils.cjs`
  verifies path resolution, version parsing, and external URL trust decisions
- `electron/preload.cjs`
  verifies the exposed bridge surface and IPC channel mapping

## Manual Desktop Smoke

When the packaged or dev desktop shell is available, verify:

- window controls work
- file picker and save dialog work
- native metadata clean flow completes
- VideoHealer logs stream back into the renderer
