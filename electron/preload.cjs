const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopBridge", {
  isDesktop: true,
  getRuntimeInfo: () => ipcRenderer.invoke("app:get-runtime-info"),
  getWindowState: () => ipcRenderer.invoke("window:get-state"),
  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximizeWindow: () => ipcRenderer.invoke("window:toggle-maximize"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  pickPath: (options) => ipcRenderer.invoke("dialog:pick-path", options),
  saveFile: (options) => ipcRenderer.invoke("file:save", options),
  openPath: (targetPath) => ipcRenderer.invoke("path:open", targetPath),
  runVideoHealer: (options) => ipcRenderer.invoke("video-healer:run", options),
  cleanMetadataNative: (options) => ipcRenderer.invoke("metadata:clean-native", options),
  onWindowState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("window:state", listener);
    return () => {
      ipcRenderer.removeListener("window:state", listener);
    };
  },
  onVideoHealerLog: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on("video-healer:log", listener);
    return () => {
      ipcRenderer.removeListener("video-healer:log", listener);
    };
  },
  runVideoEnhancer: (options) => ipcRenderer.invoke("video-enhancer:run", options),
  onVideoEnhancerLog: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on("video-enhancer:log", listener);
    return () => {
      ipcRenderer.removeListener("video-enhancer:log", listener);
    };
  },
  runImageEnhancer: (options) => ipcRenderer.invoke("image-enhancer:run", options),
  onImageEnhancerLog: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on("image-enhancer:log", listener);
    return () => {
      ipcRenderer.removeListener("image-enhancer:log", listener);
    };
  },
});
