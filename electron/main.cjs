const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const fs = require("fs");
const fsp = require("fs/promises");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const {
  isSafeExternalUrl,
  isTrustedRendererUrl,
  resolveStaticPath,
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
let cachedPythonRuntime = null;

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
  return isDev
    ? path.join(appRoot(), "desktop", "vendor", "video-healer", "video_healer.py")
    : path.join(process.resourcesPath, "video-healer", "video_healer.py");
}

function suggestedOutputPath() {
  return path.join(os.homedir(), "PrivMeta-Healed");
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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 760,
    show: false,
    frame: false,
    backgroundColor: "#0b1017",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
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

    const child = spawn(command, args, {
      windowsHide: true,
    });

    const timeout =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) {
              return;
            }

            settled = true;
            child.kill();
            resolve({
              ok: false,
              stdout,
              stderr: stderr || "Timed out while probing command.",
              code: null,
            });
          }, timeoutMs)
        : null;

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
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
      resolve({
        ok: code === 0,
        stdout,
        stderr,
        code,
      });
    });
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

async function runtimeInfo() {
  const python = await resolvePythonRuntime();
  const ffmpeg = await probeBinary("ffmpeg", ["-version"]);
  const ffprobe = await probeBinary("ffprobe", ["-version"]);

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
    },
  };
}

async function probeMediaMetadataMap(inputPath) {
  const ffprobe = await runCommand(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", inputPath],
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
  ipcMain.handle("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle("window:toggle-maximize", (event) => {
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

  ipcMain.handle("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle("window:get-state", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return {
      isMaximized: window?.isMaximized() || false,
    };
  });

  ipcMain.handle("dialog:pick-path", async (_event, options) => {
    const properties = options.type === "directory" ? ["openDirectory"] : ["openFile"];
    if (options.multiple) {
      properties.push("multiSelections");
    }

    const response = await dialog.showOpenDialog(mainWindow, {
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties,
    });

    return response.canceled ? [] : response.filePaths;
  });

  ipcMain.handle("file:save", async (_event, options) => {
    const response = await dialog.showSaveDialog(mainWindow, {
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

  ipcMain.handle("path:open", async (_event, targetPath) => {
    const shellError = await shell.openPath(targetPath);
    return {
      ok: !shellError,
      error: shellError || null,
    };
  });

  ipcMain.handle("app:get-runtime-info", async () => runtimeInfo());

  ipcMain.handle("metadata:clean-native", async (_event, options) => {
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

      const cp = await runCommand("ffmpeg", ffmpegArgs, 0);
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

  ipcMain.handle("video-healer:run", async (event, options) => {
    if (activeRepairProcess) {
      throw new Error("A VideoHealer job is already running.");
    }

    const python = await resolvePythonRuntime();
    if (!python.ok || !python.command) {
      throw new Error(python.error || "Python 3.10+ is required.");
    }

    const scriptPath = videoHealerScriptPath();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`VideoHealer worker not found at ${scriptPath}`);
    }

    const reportPath = path.join(options.outputPath, "report.csv");
    const args = [
      ...python.prefixArgs,
      scriptPath,
      "--input",
      options.inputPath,
      "--output",
      options.outputPath,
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
          outputPath: options.outputPath,
          reportPath,
        });
      });
    });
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

  staticServer = await createStaticServer(rendererRoot());
  await mainWindow.loadURL(staticServer.url);
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  createWindow();
  await loadRenderer();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      await loadRenderer();
    }
  });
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

  if (staticServer?.server) {
    staticServer.server.close();
  }
});
