const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const {
  isSafeExternalUrl,
  isTrustedRendererUrl,
  resolveStaticPath,
  vendorPath,
  versionAtLeast,
} = require("../../electron/main-utils.cjs");

test("resolveStaticPath maps app routes into static files", () => {
  const rootDir = path.join(path.sep, "tmp", "privmeta", "out");

  assert.equal(resolveStaticPath(rootDir, "http://127.0.0.1/"), path.join(rootDir, "index.html"));
  assert.equal(resolveStaticPath(rootDir, "http://127.0.0.1/blog"), path.join(rootDir, "blog", "index.html"));
  assert.equal(
    resolveStaticPath(rootDir, "http://127.0.0.1/blog/post-one"),
    path.join(rootDir, "blog", "post-one", "index.html")
  );
});

test("resolveStaticPath rejects traversal outside the renderer root", () => {
  const rootDir = path.join(path.sep, "tmp", "privmeta", "out");

  assert.equal(resolveStaticPath(rootDir, "http://127.0.0.1/%5c..%5csecret.txt"), null);
});

test("versionAtLeast parses normal version strings", () => {
  assert.equal(versionAtLeast("Python 3.10.12", 3, 10), true);
  assert.equal(versionAtLeast("3.11.4", 3, 10), true);
  assert.equal(versionAtLeast("Python 3.9.19", 3, 10), false);
  assert.equal(versionAtLeast("unknown", 3, 10), false);
});

test("vendorPath resolves dev and packaged paths", () => {
  const root = path.join(path.sep, "app");

  const devPath = vendorPath(true, root, "video-healer", "video_healer.py");
  assert.equal(devPath, path.join(root, "desktop", "vendor", "video-healer", "video_healer.py"));

  // Packaged mode uses process.resourcesPath — mock it for test
  const origResources = process.resourcesPath;
  process.resourcesPath = path.join(path.sep, "resources");
  const pkgPath = vendorPath(false, root, "video-healer", "video_healer.py");
  assert.equal(pkgPath, path.join(path.sep, "resources", "video-healer", "video_healer.py"));
  process.resourcesPath = origResources;
});

test("URL trust helpers only allow intended navigation targets", () => {
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:3000", "http://127.0.0.1:3000/blog"), true);
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:3000", "https://privmeta.com"), false);
  assert.equal(isSafeExternalUrl("https://privmeta.com"), true);
  assert.equal(isSafeExternalUrl("mailto:support@example.com"), true);
  assert.equal(isSafeExternalUrl("file:///tmp/secret.txt"), false);
  assert.equal(isSafeExternalUrl("javascript:alert(1)"), false);
});
