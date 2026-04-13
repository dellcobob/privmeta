# PrivMeta Security & Code Audit

**Date:** 2026-04-12
**Scope:** Full codebase — Electron main, preload, IPC, renderer, deps, build config
**Mode:** Report only — no fixes applied

## Summary

| Severity | Count |
|----------|-------|
| CRITICAL | 5     |
| HIGH     | 6     |
| MEDIUM   | 8     |
| LOW      | 4     |
| **Total**| **23**|

---

## CRITICAL

### C1. Sandbox disabled in BrowserWindow
- **File:** `electron/main.cjs:242`
- **Issue:** `sandbox: false` explicitly set. Removes OS-level isolation between renderer and main process. Comment acknowledges this is pending review.
- **Risk:** A compromised renderer gains broader access to system resources through IPC.

### C2. No Content-Security-Policy on static server
- **File:** `electron/main.cjs:160-177`
- **Issue:** The internal HTTP server serving the Next.js export sets no CSP, X-Content-Type-Options, or X-Frame-Options headers.
- **Risk:** Weakens defense-in-depth against XSS if any user-controlled content reaches the renderer.

### C3. Unvalidated user-controlled file paths in spawn() arguments
- **File:** `electron/main.cjs:993-995, 1145, 1182`
- **Issue:** `options.referenceFile`, `options.referenceDir`, `options.untruncPath`, and `options.inputPaths` are passed to spawned processes without validation that they exist or are within expected directories.
- **Risk:** While spawn() array form prevents shell injection, argument injection into third-party tools is possible with crafted paths.

### C4. Full process.env inherited by child processes
- **File:** `electron/main.cjs:539, 1006`
- **Issue:** `env: { ...process.env, ... }` passes all environment variables to ffmpeg, Python, and Real-ESRGAN processes.
- **Risk:** Sensitive env vars (tokens, keys, PATH manipulation) could be leaked or exploited by child processes.

### C5. resolveStaticPath() traversal edge cases
- **File:** `electron/main-utils.cjs:3-24`
- **Issue:** The `startsWith(rootDir)` check can false-positive if rootDir lacks a trailing separator (e.g., `/tmp/out` matches `/tmp/output/file`). While `..` segments are blocked, `path.normalize()` on Windows has known edge cases.
- **Risk:** Potential read of files outside the renderer root via crafted URLs.

---

## HIGH

### H1. Outdated Electron with 17 known CVEs
- **File:** `package.json` — `electron: ^37.2.6`
- **Issue:** `npm audit` reports 17 HIGH/CRITICAL advisories including AppleScript injection, IPC spoofing, registry key injection, and multiple use-after-free bugs. Fix: upgrade to `electron@41.x`.

### H2. Outdated dependencies with known CVEs
- **File:** `package.json`, `package-lock.json`
- **Issues:**
  - `axios <=1.14.0` — CRITICAL: SSRF via header injection
  - `next 16.0-16.2.2` — HIGH: DoS with Server Components
  - `lodash <=4.17.23` — HIGH: code injection via `_.template`, prototype pollution
  - `@xmldom/xmldom <0.8.12` — HIGH: XML injection via CDATA
  - `picomatch <=2.3.1` — HIGH: ReDoS
  - `brace-expansion` — MODERATE: process hang

### H3. No input validation on engine options (model, gpuId, outputFormat)
- **File:** `electron/main-utils.cjs:65-76, 79-87, 90-101`
- **Issue:** `options.model`, `options.gpuId`, `options.outputFormat` are passed directly to CLI tools without allowlist validation. A crafted model name like `--help` or a path traversal could inject flags.
- **Risk:** Argument injection into Real-ESRGAN, Video2X, or SwinIR binaries.

### H4. No ASAR integrity or code signing
- **File:** `package.json` (build config)
- **Issue:** No ASAR archive settings, no code signing, no notarization configured. The NSIS installer is unsigned.
- **Risk:** Packaged app can be tampered with post-distribution. Users cannot verify authenticity.

### H5. Weak path validation for VideoHealer optional paths
- **File:** `electron/main.cjs:993-995`
- **Issue:** `referenceFile`, `referenceDir`, `untruncPath` are not validated to exist or be files/directories before passing to the Python process.

### H6. IPC argument validation gaps
- **File:** `electron/main.cjs:680+`
- **Issue:** `dialog:pick-path` trusts `options.defaultPath` without validation. `file:save` writes user-controlled Uint8Array without size limits or path validation. The handlers trust that the renderer sends well-formed data.

---

## MEDIUM

### M1. dangerouslySetInnerHTML in blog component
- **File:** `app/blog/[slug]/page.tsx:70`
- **Issue:** Blog markdown is rendered via `remark-html` into raw HTML and injected with `dangerouslySetInnerHTML`. remark-html does not sanitize embedded HTML/JS.
- **Note:** Blog content is local/static, so risk is low unless content source is ever untrusted.

### M2. No numeric range validation on IPC options
- **File:** `electron/main.cjs`, `electron/main-utils.cjs`
- **Issue:** `scaleFactor`, `tileSize`, `minSizeKb` accept any number (NaN, Infinity, negative). Could crash tools or cause unexpected behavior.

### M3. Race condition in concurrent job guards
- **File:** `electron/main.cjs:946, 1055`
- **Issue:** `activeRepairProcess` and `activeEnhancerProcess` use check-then-set without mutex. Two rapid IPC calls could both pass the guard.

### M4. Predictable temp directory names
- **File:** `electron/main.cjs:1142, 1215-1216`
- **Issue:** Temp dirs use `privmeta-frames-${Date.now()}` — predictable pattern. On multi-user systems, an attacker could pre-create a symlink at that path.
- **Fix:** Use `fs.mkdtemp()` for cryptographically random temp dir names.

### M5. No file type validation in enhancer handlers
- **File:** `electron/main.cjs` (image-enhancer, video-enhancer handlers)
- **Issue:** Unlike the metadata cleaner which validates extensions, the enhancer handlers accept any file type.

### M6. No CORS/same-origin checks on static server
- **File:** `electron/main.cjs:160-177`
- **Issue:** No Host or Origin header validation. Low impact in Electron context.

### M7. Missing hardened runtime config (macOS)
- **File:** `package.json` (build config)
- **Issue:** No `hardenedRuntime: true` for macOS builds.

### M8. No runtime validation of preload bridge shape
- **File:** `lib/desktop.ts`, `electron/preload.cjs`
- **Issue:** TypeScript types exist but no runtime check that the actual bridge object matches expectations.

---

## LOW

### L1. Broad environment variable inheritance
- **File:** `electron/main.cjs:539, 1006`
- **Issue:** Child processes inherit all env vars including potentially sensitive ones. Should whitelist only needed vars.

### L2. Unsanitized log output sent to renderer
- **File:** `electron/main.cjs` (sendLog functions)
- **Issue:** Raw stdout/stderr from tools is forwarded to renderer without sanitization. Could contain ANSI escape codes or very large output.

### L3. No error message truncation
- **File:** `electron/main.cjs:103`
- **Issue:** `normalizeErrorMessage()` doesn't truncate. Large error output could exhaust memory or make dialogs unusable.

### L4. No auto-update mechanism
- **File:** `package.json`
- **Issue:** No `electron-updater` configured. Users must manually update, leaving them on vulnerable versions.

---

## Dependencies (npm audit)

```
7 vulnerabilities (1 moderate, 5 high, 1 critical)

axios <=1.14.0          CRITICAL  SSRF via header injection
electron <=39.8.4       HIGH      17 CVEs (use-after-free, injection, spoofing)
next 16.0-16.2.2        HIGH      DoS with Server Components
lodash <=4.17.23        HIGH      Code injection, prototype pollution
@xmldom/xmldom <0.8.12  HIGH      XML injection via CDATA
picomatch <=2.3.1       HIGH      ReDoS
brace-expansion         MODERATE  Process hang
```

**Quick fix:** `npm audit fix` resolves axios, xmldom, lodash, picomatch, brace-expansion.
**Breaking change fix:** `npm audit fix --force` upgrades Electron to 41.x (requires testing).

---

## Recommended Priority

1. **Now:** Run `npm audit fix` for non-breaking dep fixes
2. **Soon:** Enable sandbox (`sandbox: true`), add CSP headers to static server
3. **Soon:** Add allowlist validation for engine options (model, gpuId, format)
4. **Soon:** Validate/sanitize all user-supplied file paths before spawn()
5. **Next release:** Upgrade Electron to 41.x, test all flows
6. **Next release:** Add code signing and ASAR integrity
7. **Later:** Use `fs.mkdtemp()` for temp dirs, add error truncation, whitelist env vars
