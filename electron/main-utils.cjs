const path = require("path");

function resolveStaticPath(rootDir, requestUrl) {
  const { pathname } = new URL(requestUrl, "http://127.0.0.1");
  let relativePath = decodeURIComponent(pathname);
  const decodedSegments = relativePath.split(/[\\/]+/).filter(Boolean);

  if (decodedSegments.includes("..")) {
    return null;
  }

  if (relativePath === "/") {
    relativePath = "/index.html";
  } else if (!path.extname(relativePath)) {
    relativePath = `${relativePath.replace(/\/$/, "")}/index.html`;
  }

  const normalizedPath = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, "");
  const candidatePath = path.join(rootDir, normalizedPath);

  if (!candidatePath.startsWith(rootDir)) {
    return null;
  }

  return candidatePath;
}

function versionAtLeast(version, minimumMajor, minimumMinor) {
  const match = version.match(/(\d+)\.(\d+)/);
  if (!match) {
    return false;
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
}

function isSafeExternalUrl(targetUrl) {
  try {
    const { protocol } = new URL(targetUrl);
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

function isTrustedRendererUrl(currentUrl, targetUrl) {
  try {
    const current = new URL(currentUrl);
    const target = new URL(targetUrl);
    return current.origin === target.origin;
  } catch {
    return false;
  }
}

function vendorPath(isDev, appRoot, toolDir, filename) {
  return isDev
    ? path.join(appRoot, "desktop", "vendor", toolDir, filename)
    : path.join(process.resourcesPath, toolDir, filename);
}

function buildRealesrganArgs(binaryPath, options) {
  const cwd = path.dirname(binaryPath);
  const args = [
    "-i", options.inputPath,
    "-o", options.outputPath,
    "-n", options.model || "realesr-animevideov3",
    "-s", String(options.scaleFactor || 4),
    "-m", "models",
  ];
  if (options.tileSize && options.tileSize > 0) args.push("-t", String(options.tileSize));
  if (options.gpuId && options.gpuId !== "auto") args.push("-g", options.gpuId);
  if (options.outputFormat) args.push("-f", options.outputFormat);
  return { command: binaryPath, args, cwd };
}

function buildVideo2xArgs(binaryPath, options) {
  const args = [
    "-i", options.inputPath,
    "-o", options.outputPath,
    "-p", options.model || "realesrgan",
  ];
  if (options.scaleFactor) args.push("-s", String(options.scaleFactor));
  if (options.gpuId && options.gpuId !== "auto") args.push("-g", options.gpuId);
  return { command: binaryPath, args };
}

function buildSwinirArgs(pythonCommand, prefixArgs, scriptPath, modelsDir, options) {
  const args = [
    ...prefixArgs,
    scriptPath,
    "--task", "real_sr",
    "--scale", String(options.scaleFactor || 4),
    "--large_model",
    "--folder_lq", options.inputPath,
  ];
  if (options.outputPath) args.push("--folder_gt", options.outputPath);
  if (options.model && options.model !== "default") {
    args.push("--model_path", path.join(modelsDir, options.model + ".pth"));
  }
  const tile = options.tileSize && options.tileSize > 0 ? options.tileSize : 256;
  args.push("--tile", String(tile));
  if (options.gpuId && options.gpuId !== "auto") args.push("--gpu_id", options.gpuId);
  return { command: pythonCommand, args };
}

function buildSpandrelArgs(pythonCommand, prefixArgs, scriptPath, options) {
  const args = [
    ...prefixArgs,
    scriptPath,
    "--input", options.inputPath,
    "--output", options.outputPath,
    "--model", options.modelPath,
  ];
  const tile = options.tileSize && options.tileSize > 0 ? options.tileSize : 512;
  args.push("--tile", String(tile));
  if (options.gpuId && options.gpuId !== "auto") args.push("--gpu", options.gpuId);
  if (options.outputFormat) args.push("--format", options.outputFormat);
  return { command: pythonCommand, args };
}

function buildTemporalArgs(pythonCommand, prefixArgs, scriptPath, options) {
  const args = [
    ...prefixArgs,
    scriptPath,
    "--input", options.inputPath,
    "--output", options.outputPath,
    "--model", options.modelPath,
  ];
  const windowSize = options.windowSize && options.windowSize > 0 ? options.windowSize : 30;
  args.push("--window", String(windowSize));
  args.push("--overlap", "5");
  if (options.gpuId && options.gpuId !== "auto") args.push("--gpu", options.gpuId);
  return { command: pythonCommand, args };
}

module.exports = {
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
};
