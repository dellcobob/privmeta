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

module.exports = {
  isSafeExternalUrl,
  isTrustedRendererUrl,
  resolveStaticPath,
  versionAtLeast,
};
