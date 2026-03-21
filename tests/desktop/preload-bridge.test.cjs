const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const preloadPath = path.resolve(__dirname, "../../electron/preload.cjs");

function loadPreloadWithStub() {
  const originalLoad = Module._load;
  const invokes = [];
  const listeners = new Map();
  let exposedName = null;
  let exposedBridge = null;

  const electronStub = {
    contextBridge: {
      exposeInMainWorld(name, bridge) {
        exposedName = name;
        exposedBridge = bridge;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        invokes.push({ channel, args });
        return Promise.resolve({ channel, args });
      },
      on(channel, listener) {
        listeners.set(channel, listener);
      },
      removeListener(channel, listener) {
        if (listeners.get(channel) === listener) {
          listeners.delete(channel);
        }
      },
    },
  };

  delete require.cache[preloadPath];
  Module._load = function mockElectron(request, parent, isMain) {
    if (request === "electron" && parent?.filename === preloadPath) {
      return electronStub;
    }

    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[preloadPath];
  }

  return {
    exposedBridge,
    exposedName,
    invokes,
    listeners,
  };
}

test("preload exposes the expected desktop bridge surface", async () => {
  const { exposedBridge, exposedName, invokes, listeners } = loadPreloadWithStub();
  assert.equal(exposedName, "desktopBridge");
  assert.ok(exposedBridge);
  assert.equal(exposedBridge.isDesktop, true);

  const mappings = [
    ["getRuntimeInfo", "app:get-runtime-info"],
    ["getWindowState", "window:get-state"],
    ["minimizeWindow", "window:minimize"],
    ["toggleMaximizeWindow", "window:toggle-maximize"],
    ["closeWindow", "window:close"],
    ["pickPath", "dialog:pick-path", { type: "file" }],
    ["saveFile", "file:save", { defaultPath: "output.txt", data: Buffer.from("ok") }],
    ["openPath", "path:open", "/tmp"],
    ["runVideoHealer", "video-healer:run", { inputPath: "/tmp/in.mp4", outputPath: "/tmp/out" }],
    ["cleanMetadataNative", "metadata:clean-native", { inputPaths: ["/tmp/in.mp4"], outputDir: "/tmp/out" }],
  ];

  for (const [method, channel, argument] of mappings) {
    await exposedBridge[method](argument);
    assert.equal(invokes.at(-1).channel, channel);
  }

  const unsubscribeWindow = exposedBridge.onWindowState(() => {});
  assert.equal(typeof unsubscribeWindow, "function");
  assert.ok(listeners.has("window:state"));
  unsubscribeWindow();
  assert.equal(listeners.has("window:state"), false);

  const unsubscribeLogs = exposedBridge.onVideoHealerLog(() => {});
  assert.equal(typeof unsubscribeLogs, "function");
  assert.ok(listeners.has("video-healer:log"));
  unsubscribeLogs();
  assert.equal(listeners.has("video-healer:log"), false);
});
