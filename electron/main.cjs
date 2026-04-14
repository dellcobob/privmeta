const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const fs = require("fs");
const fsp = require("fs/promises");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const {
  buildRealesrganArgs,
  buildSpandrelArgs,
  buildSwinirArgs,
  buildTemporalArgs,
  buildVideo2xArgs,
  isSafeExternalUrl,
  isTrustedRendererUrl,
  resolveStaticPath,
  vendorPath,
  versionAtLeast,
} = require("./main-utils.cjs");

const isDev = !app.isPackaged;
const devServerUrl = process.env.ELECTRON_DEV_SERVER_URL;
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

let mainWindow = null;
let staticServer = null;
let activeRepairProcess = null;
let activeEnhancerProcess = null;
let cachedPythonRuntime = null;
let recoveryDialogOpen = false;

const CHILD_FORCE_KILL_GRACE_MS = 5000;
const METADATA_CLEAN_BASE_TIMEOUT_MS = 2 * 60 * 1000;
const METADATA_CLEAN_PER_MB_TIMEOUT_MS = 250;
const METADATA_CLEAN_MAX_TIMEOUT_MS = 30 * 60 * 1000;

const NATIVE_METADATA_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".m4v",
  ".avi",
  ".webm",
  ".mkv",
  ".wmv",
  ".ts",
  ".mp3",
  ".wav",
  ".flac",
  ".aac",
  ".ogg",
  ".m4a",
]);

function appRoot() {
  return path.resolve(__dirname, "..");
}

function rendererRoot() {
  return path.join(appRoot(), "out");
}

function preloadPath() {
  return path.join(__dirname, "preload.cjs");
}

function videoHealerScriptPath() {
  return vendorPath(isDev, appRoot(), "video-healer", "video_healer.py");
}

function realesrganBinaryPath() {
  const binary = process.platform === "win32" ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan";
  return vendorPath(isDev, appRoot(), "realesrgan", binary);
}

function video2xBinaryPath() {
  const binary = process.platform === "win32" ? "video2x.exe" : "video2x";
  return vendorPath(isDev, appRoot(), "video2x", binary);
}

function swinirScriptPath() {
  return vendorPath(isDev, appRoot(), "swinir", "main_test_swinir.py");
}

function spandrelScriptPath() {
  return vendorPath(isDev, appRoot(), "spandrel", "upscale.py");
}

function spandrelModelsDir() {
  return isDev
    ? path.join(appRoot(), "desktop", "vendor", "spandrel", "models")
    : path.join(process.resourcesPath, "spandrel", "models");
}

function temporalScriptPath() {
  return vendorPath(isDev, appRoot(), "temporal", "realbasicvsr_inference.py");
}

function temporalModelsDir() {
  return isDev
    ? path.join(appRoot(), "desktop", "vendor", "temporal", "models")
    : path.join(process.resourcesPath, "temporal", "models");
}

function swinirModelsDir() {
  return isDev
    ? path.join(appRoot(), "desktop", "vendor", "swinir", "model_zoo", "swinir")
    : path.join(process.resourcesPath, "swinir", "model_zoo", "swinir");
}

function suggestedOutputPath() {
  return path.join(os.homedir(), "PrivMeta-Healed");
}

function normalizeErrorMessage(error, fallback = "Unexpected error.") {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }

  return fallback;
}

function reportMainProcessError(context, error) {
  const message = normalizeErrorMessage(error);
  console.error(`[desktop] ${context}`, error);

  if (app.isReady()) {
    dialog.showErrorBox("PrivMeta Desktop Error", `${context}\n\n${message}`);
  }
}

async function showRecoveryDialog(options) {
  if (!mainWindow || mainWindow.isDestroyed() || recoveryDialogOpen) {
    return { response: options.cancelId ?? 0 };
  }

  recoveryDialogOpen = true;
  try {
    return await dialog.showMessageBox(mainWindow, {
      noLink: true,
      ...options,
    });
  } catch (error) {
    reportMainProcessError("PrivMeta could not show a recovery dialog.", error);
    return { response: options.cancelId ?? 0 };
  } finally {
    recoveryDialogOpen = false;
  }
}

async function closeStaticServer() {
  if (!staticServer?.server) {
    staticServer = null;
    return;
  }

  const serverToClose = staticServer.server;
  staticServer = null;
  await new Promise((resolve) => {
    serverToClose.close(() => resolve());
  });
}

function metadataCleanTimeoutMs(sizeBytes) {
  const sizeMb = Math.max(1, Math.ceil(sizeBytes / (1024 * 1024)));
  return Math.min(METADATA_CLEAN_MAX_TIMEOUT_MS, METADATA_CLEAN_BASE_TIMEOUT_MS + sizeMb * METADATA_CLEAN_PER_MB_TIMEOUT_MS);
}

async function createStaticServer(rootDir) {
  const server = http.createServer(async (request, response) => {
    try {
      const filePath = resolveStaticPath(rootDir, request.url || "/");
      if (!filePath || !fs.existsSync(filePath)) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }

      const extension = path.extname(filePath).toLowerCase();
      const fileBuffer = await fsp.readFile(filePath);

      response.writeHead(200, {
        "Content-Type": mimeTypes[extension] || "application/octet-stream",
        "Content-Length": fileBuffer.byteLength,
      });
      response.end(fileBuffer);
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(error instanceof Error ? error.message : "Internal server error");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to start the static renderer server.");
  }

  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
  };
}

function sendWindowState(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.webContents.send("window:state", {
    isMaximized: window.isMaximized(),
  });
}

function createApplicationMenu() {
  const template =
    process.platform === "darwin"
      ? [
          { role: "appMenu" },
          { role: "fileMenu" },
          { role: "editMenu" },
          { role: "viewMenu" },
          { role: "windowMenu" },
        ]
      : [{ role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 760,
    show: false,
    frame: true,
    autoHideMenuBar: process.platform !== "darwin",
    backgroundColor: "#0b1017",
    title: "PrivMeta Desktop",
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      // Keep the renderer on a typed preload bridge for this audit round.
      // Revisit Electron sandboxing separately once the desktop flows are validated there.
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }

    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (!mainWindow) {
      return;
    }

    const currentUrl = mainWindow.webContents.getURL();
    if (isTrustedRendererUrl(currentUrl, targetUrl)) {
      return;
    }

    event.preventDefault();
    if (isSafeExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  mainWindow.on("unresponsive", () => {
    void (async () => {
      const { response } = await showRecoveryDialog({
        type: "warning",
        title: "PrivMeta is not responding",
        message: "The desktop window stopped responding.",
        detail: "Reload the app if it stays stuck, or wait if it is still working through a large job.",
        buttons: ["Wait", "Reload"],
        defaultId: 1,
        cancelId: 0,
      });

      if (response === 1 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
    })();
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    void (async () => {
      const { response } = await showRecoveryDialog({
        type: "error",
        title: "PrivMeta crashed",
        message: "The desktop renderer stopped unexpectedly.",
        detail: `Reason: ${details.reason}${typeof details.exitCode === "number" ? ` (exit code ${details.exitCode})` : ""}`,
        buttons: ["Reload", "Close"],
        defaultId: 0,
        cancelId: 1,
      });

      if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
        return;
      }

      mainWindow?.close();
    })();
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) {
      return;
    }

    void (async () => {
      const { response } = await showRecoveryDialog({
        type: "error",
        title: "PrivMeta could not load",
        message: "The desktop UI failed to load.",
        detail: `${errorDescription} (${errorCode})${validatedURL ? `\n${validatedURL}` : ""}`,
        buttons: ["Retry", "Close"],
        defaultId: 0,
        cancelId: 1,
      });

      if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
        return;
      }

      mainWindow?.close();
    })();
  });

  mainWindow.on("maximize", () => sendWindowState(mainWindow));
  mainWindow.on("unmaximize", () => sendWindowState(mainWindow));
  mainWindow.on("enter-full-screen", () => sendWindowState(mainWindow));
  mainWindow.on("leave-full-screen", () => sendWindowState(mainWindow));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.once("ready-to-show", () => {
    if (!mainWindow) {
      return;
    }

    mainWindow.show();
    sendWindowState(mainWindow);
  });
}

function runCommand(command, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let forceKillTimeout = null;

    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timeout =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) {
              return;
            }

            settled = true;
            child.kill();
            forceKillTimeout = setTimeout(() => {
              if (!child.killed) {
                child.kill("SIGKILL");
              }
            }, CHILD_FORCE_KILL_GRACE_MS);
            resolve({
              ok: false,
              stdout,
              stderr: stderr || "Timed out while probing command.",
              code: null,
            });
          }, timeoutMs)
        : null;

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }

      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      if (forceKillTimeout) {
        clearTimeout(forceKillTimeout);
      }
      resolve({
        ok: false,
        stdout,
        stderr: error.message,
        code: null,
      });
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }

      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      if (forceKillTimeout) {
        clearTimeout(forceKillTimeout);
      }
      resolve({
        ok: code === 0,
        stdout,
        stderr,
        code,
      });
    });
  });
}

function handleIpc(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...args);
    } catch (error) {
      console.error(`[ipc:${channel}]`, error);
      throw error instanceof Error ? error : new Error(normalizeErrorMessage(error));
    }
  });
}

async function resolvePythonRuntime() {
  if (cachedPythonRuntime) {
    return cachedPythonRuntime;
  }

  const candidates = [];
  if (process.env.PRIVMETA_PYTHON_PATH) {
    candidates.push({
      command: process.env.PRIVMETA_PYTHON_PATH,
      prefixArgs: [],
    });
  }

  candidates.push(
    {
      command: "python",
      prefixArgs: [],
    },
    {
      command: "py",
      prefixArgs: ["-3"],
    },
    {
      command: "py",
      prefixArgs: [],
    }
  );

  let lastError = "Python 3.10+ was not found on PATH.";

  for (const candidate of candidates) {
    const probe = await runCommand(candidate.command, [...candidate.prefixArgs, "--version"]);
    const versionText = `${probe.stdout} ${probe.stderr}`.trim();

    if (!probe.ok) {
      lastError = versionText || `Unable to run ${candidate.command}.`;
      continue;
    }

    const versionMatch = versionText.match(/Python\s+(\d+\.\d+\.\d+)/i);
    const version = versionMatch ? versionMatch[1] : versionText;

    if (!versionAtLeast(version, 3, 10)) {
      lastError = `Found ${version}, but VideoHealer requires Python 3.10+.`;
      continue;
    }

    cachedPythonRuntime = {
      ok: true,
      command: candidate.command,
      prefixArgs: candidate.prefixArgs,
      version,
      displayCommand: [candidate.command, ...candidate.prefixArgs].join(" "),
    };
    return cachedPythonRuntime;
  }

  cachedPythonRuntime = {
    ok: false,
    command: null,
    prefixArgs: [],
    version: null,
    displayCommand: "",
    error: lastError,
  };
  return cachedPythonRuntime;
}

async function probeBinary(command, args) {
  const probe = await runCommand(command, args);
  if (!probe.ok) {
    return {
      ok: false,
      version: null,
      error: (probe.stderr || probe.stdout || `Unable to run ${command}.`).trim(),
      command,
    };
  }

  const firstLine = (probe.stdout || probe.stderr).split(/\r?\n/).find(Boolean)?.trim() || "Available";
  return {
    ok: true,
    version: firstLine,
    error: null,
    command,
  };
}

function spawnEnhancerProcess(command, args, sendLog, spawnOptions) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      ...spawnOptions,
    });

    activeEnhancerProcess = child;
    const stdout = [];
    const stderr = [];

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout.push(text);
      sendLog("stdout", text);
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr.push(text);
      sendLog("stderr", text);
    });

    child.on("error", (error) => {
      activeEnhancerProcess = null;
      reject(error);
    });

    child.on("close", (code) => {
      activeEnhancerProcess = null;
      resolve({
        code: code ?? 1,
        success: code === 0,
        stdout: stdout.join(""),
        stderr: stderr.join(""),
      });
    });
  });
}

function probeVendorBinary(binaryPath, label) {
  if (fs.existsSync(binaryPath)) {
    return { ok: true, version: "Available", error: null, command: binaryPath };
  }
  return { ok: false, version: null, error: `${label} not found. Place binary at: ${binaryPath}`, command: binaryPath };
}

async function runtimeInfo() {
  const python = await resolvePythonRuntime();
  const ffmpeg = await probeBinary("ffmpeg", ["-version"]);
  const ffprobe = await probeBinary("ffprobe", ["-version"]);

  const realesrgan = probeVendorBinary(realesrganBinaryPath(), "realesrgan-ncnn-vulkan");
  const video2x = probeVendorBinary(video2xBinaryPath(), "video2x");

  let swinir;
  const swinirScript = swinirScriptPath();
  if (!fs.existsSync(swinirScript)) {
    swinir = { ok: false, version: null, error: `SwinIR not installed. Run setup.ps1 in desktop/vendor/swinir/`, command: swinirScript };
  } else if (!python.ok) {
    swinir = { ok: false, version: null, error: "SwinIR requires Python 3.10+.", command: swinirScript };
  } else {
    // Check PyTorch + CUDA availability
    const torchCheck = await runCommand(python.command, [
      ...(python.prefixArgs || []),
      "-c", "import torch; print('CUDA:' + str(torch.cuda.is_available()) + ' GPU:' + str(torch.cuda.device_count()) + ' PyTorch:' + torch.__version__)",
    ], 15000);
    if (torchCheck.ok && torchCheck.stdout) {
      const output = torchCheck.stdout.trim();
      swinir = { ok: true, version: `SwinIR (${output})`, error: null, command: swinirScript };
    } else {
      swinir = { ok: false, version: null, error: "PyTorch not installed. Run setup.ps1 in desktop/vendor/swinir/", command: swinirScript };
    }
  }

  let spandrel;
  const spandrelScript = spandrelScriptPath();
  if (!fs.existsSync(spandrelScript)) {
    spandrel = { ok: false, version: null, error: "Spandrel not installed. Run setup.ps1 in desktop/vendor/spandrel/", command: spandrelScript };
  } else if (!python.ok) {
    spandrel = { ok: false, version: null, error: "Spandrel requires Python 3.10+.", command: spandrelScript };
  } else {
    const spandrelCheck = await runCommand(python.command, [
      ...(python.prefixArgs || []),
      "-c", "import spandrel; print(spandrel.__version__)",
    ], 15000);
    if (spandrelCheck.ok && spandrelCheck.stdout) {
      spandrel = { ok: true, version: `Spandrel ${spandrelCheck.stdout.trim()}`, error: null, command: spandrelScript };
    } else {
      spandrel = { ok: false, version: null, error: "spandrel not installed. Run: pip install spandrel spandrel_extra_arches", command: spandrelScript };
    }
  }

  let temporal;
  const temporalScript = temporalScriptPath();
  const temporalModel = path.join(temporalModelsDir(), "RealBasicVSR_x4.pth");
  if (!fs.existsSync(temporalScript)) {
    temporal = { ok: false, version: null, error: "RealBasicVSR not installed. Run setup.ps1 in desktop/vendor/temporal/", command: temporalScript };
  } else if (!python.ok) {
    temporal = { ok: false, version: null, error: "RealBasicVSR requires Python 3.10+.", command: temporalScript };
  } else if (!fs.existsSync(temporalModel)) {
    temporal = { ok: false, version: null, error: "RealBasicVSR model not found. Run setup.ps1 in desktop/vendor/temporal/", command: temporalScript };
  } else {
    temporal = { ok: true, version: "RealBasicVSR x4 (standalone)", error: null, command: temporalScript };
  }

  return {
    isDesktop: true,
    packaged: app.isPackaged,
    platform: process.platform,
    suggestedOutputPath: suggestedOutputPath(),
    tools: {
      python: python.ok
        ? {
            ok: true,
            version: python.version,
            error: null,
            command: python.displayCommand,
          }
        : {
            ok: false,
            version: null,
            error: python.error || "Python 3.10+ was not found.",
            command: python.displayCommand,
          },
      ffmpeg,
      ffprobe,
      realesrgan,
      video2x,
      swinir,
      spandrel,
      temporal,
    },
  };
}

async function probeMediaMetadataMap(inputPath) {
  const ffprobe = await runCommand(
    "ffprobe",
    ["-nostdin", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", inputPath],
    60000
  );

  if (!ffprobe.ok) {
    return {
      ok: false,
      map: {},
      error: (ffprobe.stderr || ffprobe.stdout || "ffprobe failed").trim(),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(ffprobe.stdout || "{}");
  } catch {
    return {
      ok: false,
      map: {},
      error: "ffprobe returned invalid JSON.",
    };
  }

  const metadataMap = {};
  const formatTags = parsed?.format?.tags || {};
  for (const [key, value] of Object.entries(formatTags)) {
    if (value === null || value === undefined || String(value).trim() === "") {
      continue;
    }
    metadataMap[`format:${key}`] = String(value);
  }

  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  streams.forEach((stream, streamIndex) => {
    const tags = stream?.tags || {};
    const codecType = stream?.codec_type || "unknown";
    const idx = Number.isInteger(stream?.index) ? stream.index : streamIndex;
    for (const [key, value] of Object.entries(tags)) {
      if (value === null || value === undefined || String(value).trim() === "") {
        continue;
      }
      metadataMap[`stream:${idx}:${codecType}:${key}`] = String(value);
    }
  });

  return {
    ok: true,
    map: metadataMap,
    error: null,
  };
}

function metadataSnapshotFromMap(metadataMap) {
  const fields = Object.entries(metadataMap)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => ({ key, value }));
  return {
    count: fields.length,
    fields,
  };
}

function cleanedOutputPath(inputPath, outputDir) {
  const extension = path.extname(inputPath);
  const basename = path.basename(inputPath, extension);
  return path.join(outputDir, `${basename}_cleaned${extension}`);
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) {
    return data;
  }

  if (data instanceof Uint8Array) {
    return Buffer.from(data);
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(data));
  }

  return Buffer.from([]);
}

function registerIpcHandlers() {
  handleIpc("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  handleIpc("window:toggle-maximize", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      return;
    }

    if (window.isMaximized()) {
      window.unmaximize();
      return;
    }

    window.maximize();
  });

  handleIpc("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  handleIpc("window:get-state", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return {
      isMaximized: window?.isMaximized() || false,
    };
  });

  handleIpc("dialog:pick-path", async (_event, options) => {
    const properties = options.type === "directory" ? ["openDirectory"] : ["openFile"];
    if (options.multiple) {
      properties.push("multiSelections");
    }

    const response = await dialog.showOpenDialog(mainWindow || undefined, {
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties,
    });

    return response.canceled ? [] : response.filePaths;
  });

  handleIpc("file:save", async (_event, options) => {
    const response = await dialog.showSaveDialog(mainWindow || undefined, {
      defaultPath: options.defaultPath,
    });

    if (response.canceled || !response.filePath) {
      return {
        canceled: true,
        filePath: null,
      };
    }

    await fsp.mkdir(path.dirname(response.filePath), { recursive: true });
    await fsp.writeFile(response.filePath, toBuffer(options.data));

    return {
      canceled: false,
      filePath: response.filePath,
    };
  });

  handleIpc("path:open", async (_event, targetPath) => {
    if (!targetPath) {
      throw new Error("A path is required.");
    }

    const shellError = await shell.openPath(targetPath);
    return {
      ok: !shellError,
      error: shellError || null,
    };
  });

  handleIpc("app:get-runtime-info", async () => runtimeInfo());

  handleIpc("metadata:clean-native", async (_event, options) => {
    if (!options || !Array.isArray(options.inputPaths) || options.inputPaths.length === 0) {
      throw new Error("No input files provided.");
    }

    if (!options.outputDir) {
      throw new Error("Output directory is required.");
    }

    const ffmpeg = await probeBinary("ffmpeg", ["-version"]);
    if (!ffmpeg.ok) {
      throw new Error(ffmpeg.error || "ffmpeg is required on PATH.");
    }

    await fsp.mkdir(options.outputDir, { recursive: true });
    const results = [];

    for (const rawInputPath of options.inputPaths) {
      const inputPath = path.resolve(rawInputPath);
      const extension = path.extname(inputPath).toLowerCase();

      if (!NATIVE_METADATA_EXTENSIONS.has(extension)) {
        results.push({
          inputPath,
          status: "skipped",
          message: `Unsupported extension for native metadata clean: ${extension || "(none)"}`,
        });
        continue;
      }

      let stat;
      try {
        stat = await fsp.stat(inputPath);
      } catch {
        results.push({
          inputPath,
          status: "failed",
          message: "Input file does not exist or cannot be read.",
        });
        continue;
      }

      if (!stat.isFile()) {
        results.push({
          inputPath,
          status: "skipped",
          message: "Input path is not a file.",
        });
        continue;
      }

      const outputPath = cleanedOutputPath(inputPath, options.outputDir);
      const beforeMetadata = await probeMediaMetadataMap(inputPath);
      const ffmpegArgs = [
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-map_metadata",
        "-1",
        "-metadata",
        "encoder=",
        "-c",
        "copy",
        outputPath,
      ];

      const cp = await runCommand("ffmpeg", ffmpegArgs, metadataCleanTimeoutMs(stat.size));
      if (!cp.ok) {
        results.push({
          inputPath,
          status: "failed",
          outputPath,
          sizeBytes: stat.size,
          message: (cp.stderr || cp.stdout || "ffmpeg failed").trim(),
          metadata: beforeMetadata.ok
            ? {
                before: metadataSnapshotFromMap(beforeMetadata.map),
                removedKeys: [],
                changedKeys: [],
              }
            : undefined,
        });
        continue;
      }

      const afterMetadata = await probeMediaMetadataMap(outputPath);
      const beforeMap = beforeMetadata.ok ? beforeMetadata.map : {};
      const afterMap = afterMetadata.ok ? afterMetadata.map : {};
      const removedKeys = [];
      const changedKeys = [];

      for (const [key, value] of Object.entries(beforeMap)) {
        if (!(key in afterMap)) {
          removedKeys.push(key);
        } else if (afterMap[key] !== value) {
          changedKeys.push(key);
        }
      }

      const cleanedNoteParts = [
        `Removed ${removedKeys.length} tag(s)`,
        changedKeys.length > 0 ? `changed ${changedKeys.length} tag(s)` : null,
      ].filter(Boolean);

      results.push({
        inputPath,
        status: "cleaned",
        outputPath,
        sizeBytes: stat.size,
        message: cleanedNoteParts.join(", ") || "Metadata removed successfully.",
        metadata: {
          before: metadataSnapshotFromMap(beforeMap),
          after: metadataSnapshotFromMap(afterMap),
          removedKeys,
          changedKeys,
        },
      });
    }

    const cleaned = results.filter((item) => item.status === "cleaned").length;
    const failed = results.filter((item) => item.status === "failed").length;
    const skipped = results.filter((item) => item.status === "skipped").length;

    return {
      success: cleaned > 0 && failed === 0,
      outputDir: options.outputDir,
      stats: {
        cleaned,
        failed,
        skipped,
      },
      results,
    };
  });

  handleIpc("video-healer:run", async (event, options) => {
    if (activeRepairProcess) {
      throw new Error("A VideoHealer job is already running.");
    }

    if (!options || typeof options !== "object") {
      throw new Error("Video repair options are required.");
    }

    if (!options.inputPath || !options.outputPath) {
      throw new Error("Input and output paths are required.");
    }

    const python = await resolvePythonRuntime();
    if (!python.ok || !python.command) {
      throw new Error(python.error || "Python 3.10+ is required.");
    }

    const inputPath = path.resolve(options.inputPath);
    const outputPath = path.resolve(options.outputPath);
    let inputStat;
    try {
      inputStat = await fsp.stat(inputPath);
    } catch {
      throw new Error("Input path does not exist or cannot be read.");
    }

    if (!inputStat.isFile() && !inputStat.isDirectory()) {
      throw new Error("Input path must be a file or a directory.");
    }

    const scriptPath = videoHealerScriptPath();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`VideoHealer worker not found at ${scriptPath}`);
    }

    await fsp.mkdir(outputPath, { recursive: true });

    const reportPath = path.join(outputPath, "report.csv");
    const args = [
      ...python.prefixArgs,
      scriptPath,
      "--input",
      inputPath,
      "--output",
      outputPath,
      "--report",
      reportPath,
      "--min-size-kb",
      String(options.minSizeKb || 128),
    ];

    if (options.recursive) args.push("--recursive");
    if (options.includeUnknown) args.push("--include-unknown");
    if (options.overwrite) args.push("--overwrite");
    if (options.carveMp4) args.push("--carve-mp4");
    if (!options.allowReencode) args.push("--no-reencode");
    if (options.useGpu) args.push("--use-gpu");
    if (options.referenceFile) args.push("--reference", options.referenceFile);
    if (options.referenceDir) args.push("--reference-dir", options.referenceDir);
    if (options.untruncPath) args.push("--untrunc", options.untruncPath);

    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    const stdout = [];
    const stderr = [];

    return await new Promise((resolve, reject) => {
      const child = spawn(python.command, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          PYTHONUNBUFFERED: "1",
        },
      });

      activeRepairProcess = child;

      const sendLog = (stream, text) => {
        if (!senderWindow || senderWindow.isDestroyed()) {
          return;
        }

        senderWindow.webContents.send("video-healer:log", {
          stream,
          text,
          timestamp: new Date().toISOString(),
        });
      };

      child.stdout.on("data", (chunk) => {
        const text = chunk.toString();
        stdout.push(text);
        sendLog("stdout", text);
      });

      child.stderr.on("data", (chunk) => {
        const text = chunk.toString();
        stderr.push(text);
        sendLog("stderr", text);
      });

      child.on("error", (error) => {
        activeRepairProcess = null;
        reject(error);
      });

      child.on("close", (code) => {
        activeRepairProcess = null;
        resolve({
          code: code ?? 1,
          success: code === 0,
          stdout: stdout.join(""),
          stderr: stderr.join(""),
          outputPath,
          reportPath,
        });
      });
    });
  });

  // ── Image Enhancer ──────────────────────────────────────────────

  handleIpc("image-enhancer:run", async (event, options) => {
    if (activeEnhancerProcess) {
      throw new Error("An enhancer job is already running.");
    }

    if (!options || typeof options !== "object") {
      throw new Error("Image enhancer options are required.");
    }

    if (!options.inputPaths?.length || !options.outputPath) {
      throw new Error("Input file(s) and output path are required.");
    }

    const engine = options.engine;
    if (!["realesrgan", "video2x", "swinir", "spandrel", "temporal"].includes(engine)) {
      throw new Error(`Unknown engine: ${engine}`);
    }

    const outputPath = path.resolve(options.outputPath);
    await fsp.mkdir(outputPath, { recursive: true });

    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    const sendLog = (stream, text) => {
      if (!senderWindow || senderWindow.isDestroyed()) return;
      senderWindow.webContents.send("image-enhancer:log", {
        stream, text, timestamp: new Date().toISOString(),
      });
    };

    let cmd;
    if (engine === "realesrgan") {
      const binPath = realesrganBinaryPath();
      if (!fs.existsSync(binPath)) throw new Error(`Real-ESRGAN binary not found at ${binPath}`);
      // Process each file individually for progress tracking
      const allStdout = [];
      const allStderr = [];
      for (const inputFile of options.inputPaths) {
        const absInput = path.resolve(inputFile);
        const ext = options.outputFormat || "png";
        const outName = path.basename(absInput, path.extname(absInput)) + `_enhanced.${ext}`;
        const outFile = path.join(outputPath, outName);
        cmd = buildRealesrganArgs(binPath, {
          ...options, inputPath: absInput, outputPath: outFile, outputFormat: ext,
        });
        sendLog("stdout", `Enhancing: ${path.basename(absInput)}`);
        const result = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
        allStdout.push(result.stdout);
        allStderr.push(result.stderr);
        if (!result.success) {
          sendLog("stderr", `Failed: ${path.basename(absInput)}`);
        }
      }
      return {
        code: 0, success: true,
        stdout: allStdout.join("\n"), stderr: allStderr.join("\n"),
        outputPath, reportPath: "",
      };
    } else if (engine === "video2x") {
      const binPath = video2xBinaryPath();
      if (!fs.existsSync(binPath)) throw new Error(`Video2X binary not found at ${binPath}`);
      const allStdout = [];
      const allStderr = [];
      for (const inputFile of options.inputPaths) {
        const absInput = path.resolve(inputFile);
        const ext = options.outputFormat || "png";
        const outName = path.basename(absInput, path.extname(absInput)) + `_enhanced.${ext}`;
        const outFile = path.join(outputPath, outName);
        cmd = buildVideo2xArgs(binPath, { ...options, inputPath: absInput, outputPath: outFile });
        sendLog("stdout", `Enhancing: ${path.basename(absInput)}`);
        const result = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
        allStdout.push(result.stdout);
        allStderr.push(result.stderr);
      }
      return {
        code: 0, success: true,
        stdout: allStdout.join("\n"), stderr: allStderr.join("\n"),
        outputPath, reportPath: "",
      };
    } else if (engine === "swinir") {
      const scriptPath = swinirScriptPath();
      if (!fs.existsSync(scriptPath)) throw new Error(`SwinIR script not found at ${scriptPath}`);
      const python = await resolvePythonRuntime();
      if (!python.ok) throw new Error(python.error || "Python 3.10+ is required for SwinIR.");
      // SwinIR works on directories — copy inputs to temp dir
      const tmpDir = path.join(os.tmpdir(), `privmeta-swinir-${Date.now()}`);
      await fsp.mkdir(tmpDir, { recursive: true });
      for (const inputFile of options.inputPaths) {
        const absInput = path.resolve(inputFile);
        await fsp.copyFile(absInput, path.join(tmpDir, path.basename(absInput)));
      }
      cmd = buildSwinirArgs(python.command, python.prefixArgs, scriptPath, swinirModelsDir(), {
        ...options, inputPath: tmpDir, outputPath,
      });
      sendLog("stdout", `Running SwinIR on ${options.inputPaths.length} file(s)...`);
      const result = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      await fsp.rm(tmpDir, { recursive: true, force: true });
      return {
        code: result.code, success: result.success,
        stdout: result.stdout, stderr: result.stderr,
        outputPath, reportPath: "",
      };
    } else if (engine === "spandrel") {
      const scriptPath = spandrelScriptPath();
      if (!fs.existsSync(scriptPath)) throw new Error(`Spandrel script not found at ${scriptPath}`);
      const python = await resolvePythonRuntime();
      if (!python.ok) throw new Error(python.error || "Python 3.10+ is required for Spandrel.");
      const modelPath = options.modelPath || path.join(spandrelModelsDir(), options.model + ".pth");
      if (!fs.existsSync(modelPath)) throw new Error(`Model file not found: ${modelPath}`);
      // Spandrel handles single files and directories
      const allStdout = [];
      const allStderr = [];
      for (const inputFile of options.inputPaths) {
        const absInput = path.resolve(inputFile);
        sendLog("stdout", `Enhancing: ${path.basename(absInput)}`);
        cmd = buildSpandrelArgs(python.command, python.prefixArgs, scriptPath, {
          ...options, inputPath: absInput, outputPath, modelPath, outputFormat: options.outputFormat || "png",
        });
        const result = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
        allStdout.push(result.stdout);
        allStderr.push(result.stderr);
      }
      return {
        code: 0, success: true,
        stdout: allStdout.join("\n"), stderr: allStderr.join("\n"),
        outputPath, reportPath: "",
      };
    }
  });

  // ── Video Enhancer ──────────────────────────────────────────────

  handleIpc("video-enhancer:run", async (event, options) => {
    if (activeEnhancerProcess) {
      throw new Error("An enhancer job is already running.");
    }

    if (!options || typeof options !== "object") {
      throw new Error("Video enhancer options are required.");
    }

    if (!options.inputPath || !options.outputPath) {
      throw new Error("Input and output paths are required.");
    }

    const engine = options.engine;
    if (!["realesrgan", "video2x", "swinir", "spandrel", "temporal"].includes(engine)) {
      throw new Error(`Unknown engine: ${engine}`);
    }

    const inputPath = path.resolve(options.inputPath);
    const outputPath = path.resolve(options.outputPath);

    const inputStat = await fsp.stat(inputPath).catch(() => null);
    if (!inputStat || !inputStat.isFile()) {
      throw new Error("Input path must be an existing video file.");
    }

    await fsp.mkdir(path.dirname(outputPath), { recursive: true });

    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    const sendLog = (stream, text) => {
      if (!senderWindow || senderWindow.isDestroyed()) return;
      senderWindow.webContents.send("video-enhancer:log", {
        stream, text, timestamp: new Date().toISOString(),
      });
    };

    // Video2X handles video natively
    if (engine === "video2x") {
      const binPath = video2xBinaryPath();
      if (!fs.existsSync(binPath)) throw new Error(`Video2X binary not found at ${binPath}`);
      const cmd = buildVideo2xArgs(binPath, { ...options, inputPath, outputPath });
      sendLog("stdout", "Running Video2X...");
      const result = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      return {
        code: result.code, success: result.success,
        stdout: result.stdout, stderr: result.stderr,
        outputPath, reportPath: "",
      };
    }

    // Frame-based pipeline for Real-ESRGAN and SwinIR
    const tmpFrames = path.join(os.tmpdir(), `privmeta-frames-${Date.now()}`);
    const tmpEnhanced = path.join(os.tmpdir(), `privmeta-enhanced-${Date.now()}`);
    await fsp.mkdir(tmpFrames, { recursive: true });
    await fsp.mkdir(tmpEnhanced, { recursive: true });

    try {
      // Step 1: Probe video for fps
      sendLog("stdout", "Probing video...");
      const probeResult = await runCommand("ffprobe", [
        "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=r_frame_rate,nb_frames",
        "-of", "csv=p=0", inputPath,
      ]);
      const probeOutput = (probeResult.stdout || "").trim().split(",");
      const fpsRaw = probeOutput[0] || "30/1";
      const fpsParts = fpsRaw.split("/");
      const fps = fpsParts.length === 2 ? (Number(fpsParts[0]) / Number(fpsParts[1])).toFixed(2) : fpsRaw;

      // Step 2: Extract frames
      sendLog("stdout", `Extracting frames at ${fps} fps...`);
      const extractResult = await spawnEnhancerProcess("ffmpeg", [
        "-i", inputPath, "-qscale:v", "1", "-vsync", "0",
        path.join(tmpFrames, "frame%08d.png"),
      ], sendLog);
      if (!extractResult.success) {
        throw new Error("Frame extraction failed: " + extractResult.stderr);
      }

      const frameFiles = (await fsp.readdir(tmpFrames)).filter((f) => f.endsWith(".png"));
      sendLog("stdout", `Extracted ${frameFiles.length} frames. Enhancing...`);

      // Step 3: Enhance frames
      let enhanceResult;
      if (engine === "realesrgan") {
        const binPath = realesrganBinaryPath();
        if (!fs.existsSync(binPath)) throw new Error(`Real-ESRGAN binary not found at ${binPath}`);
        const cmd = buildRealesrganArgs(binPath, {
          ...options, inputPath: tmpFrames, outputPath: tmpEnhanced,
        });
        enhanceResult = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      } else if (engine === "swinir") {
        const scriptPath = swinirScriptPath();
        if (!fs.existsSync(scriptPath)) throw new Error(`SwinIR script not found at ${scriptPath}`);
        const python = await resolvePythonRuntime();
        if (!python.ok) throw new Error(python.error || "Python 3.10+ is required for SwinIR.");
        const cmd = buildSwinirArgs(python.command, python.prefixArgs, scriptPath, swinirModelsDir(), {
          ...options, inputPath: tmpFrames, outputPath: tmpEnhanced,
        });
        enhanceResult = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      } else if (engine === "spandrel") {
        const scriptPath = spandrelScriptPath();
        if (!fs.existsSync(scriptPath)) throw new Error(`Spandrel script not found at ${scriptPath}`);
        const python = await resolvePythonRuntime();
        if (!python.ok) throw new Error(python.error || "Python 3.10+ is required for Spandrel.");
        const modelPath = options.modelPath || path.join(spandrelModelsDir(), options.model + ".pth");
        if (!fs.existsSync(modelPath)) throw new Error(`Model file not found: ${modelPath}`);
        const cmd = buildSpandrelArgs(python.command, python.prefixArgs, scriptPath, {
          ...options, inputPath: tmpFrames, outputPath: tmpEnhanced, modelPath,
        });
        enhanceResult = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      } else if (engine === "temporal") {
        const scriptPath = temporalScriptPath();
        if (!fs.existsSync(scriptPath)) throw new Error(`RealBasicVSR script not found at ${scriptPath}`);
        const python = await resolvePythonRuntime();
        if (!python.ok) throw new Error(python.error || "Python 3.10+ is required for RealBasicVSR.");
        const modelPath = options.modelPath || path.join(temporalModelsDir(), "RealBasicVSR_x4.pth");
        if (!fs.existsSync(modelPath)) throw new Error(`Model file not found: ${modelPath}`);
        const cmd = buildTemporalArgs(python.command, python.prefixArgs, scriptPath, {
          ...options, inputPath: tmpFrames, outputPath: tmpEnhanced, modelPath,
        });
        sendLog("stdout", `Running temporal SR (window=${options.windowSize || 30})...`);
        enhanceResult = await spawnEnhancerProcess(cmd.command, cmd.args, sendLog, cmd.cwd ? { cwd: cmd.cwd } : undefined);
      }

      if (!enhanceResult.success) {
        throw new Error("Frame enhancement failed: " + enhanceResult.stderr);
      }

      const enhancedFiles = (await fsp.readdir(tmpEnhanced)).filter((f) => f.endsWith(".png"));
      sendLog("stdout", `Enhanced ${enhancedFiles.length} frames. Re-encoding video...`);

      // Step 4: Re-encode with audio
      const encodeResult = await spawnEnhancerProcess("ffmpeg", [
        "-framerate", fps,
        "-i", path.join(tmpEnhanced, "frame%08d.png"),
        "-i", inputPath,
        "-map", "0:v", "-map", "1:a?",
        "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "copy", "-shortest",
        outputPath,
      ], sendLog);

      if (!encodeResult.success) {
        throw new Error("Re-encoding failed: " + encodeResult.stderr);
      }

      sendLog("stdout", "Done!");
      return {
        code: 0, success: true,
        stdout: enhanceResult.stdout, stderr: enhanceResult.stderr,
        outputPath, reportPath: "",
      };
    } finally {
      await fsp.rm(tmpFrames, { recursive: true, force: true });
      await fsp.rm(tmpEnhanced, { recursive: true, force: true });
    }
  });
}

async function loadRenderer() {
  if (!mainWindow) {
    return;
  }

  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl);
    return;
  }

  await closeStaticServer();
  staticServer = await createStaticServer(rendererRoot());
  await mainWindow.loadURL(staticServer.url);
}

process.on("uncaughtException", (error) => {
  reportMainProcessError("An unexpected main-process error occurred.", error);
});

process.on("unhandledRejection", (reason) => {
  reportMainProcessError("An unhandled desktop promise rejection occurred.", reason);
});

app
  .whenReady()
  .then(async () => {
    createApplicationMenu();
    registerIpcHandlers();
    createWindow();
    await loadRenderer();

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        await loadRenderer();
      }
    });
  })
  .catch((error) => {
    reportMainProcessError("PrivMeta could not start.", error);
    app.quit();
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  if (activeRepairProcess) {
    activeRepairProcess.kill();
  }

  if (activeEnhancerProcess) {
    activeEnhancerProcess.kill();
  }

  if (staticServer?.server) {
    staticServer.server.close();
  }
});
