export type DesktopToolStatus = {
  ok: boolean;
  version: string | null;
  error: string | null;
  command?: string;
};

export type DesktopRuntimeInfo = {
  isDesktop: boolean;
  packaged: boolean;
  platform: string;
  suggestedOutputPath: string;
  tools: {
    python: DesktopToolStatus;
    ffmpeg: DesktopToolStatus;
    ffprobe: DesktopToolStatus;
    realesrgan: DesktopToolStatus;
    video2x: DesktopToolStatus;
    swinir: DesktopToolStatus;
    spandrel: DesktopToolStatus;
    temporal: DesktopToolStatus;
  };
};

export type DesktopPickPathOptions = {
  type: "file" | "directory";
  defaultPath?: string;
  multiple?: boolean;
  filters?: Array<{
    name: string;
    extensions: string[];
  }>;
};

export type DesktopSaveFileOptions = {
  defaultPath: string;
  data: Uint8Array;
};

export type DesktopWindowState = {
  isMaximized: boolean;
};

export type DesktopLogEntry = {
  stream: "stdout" | "stderr";
  text: string;
  timestamp: string;
};

export type DesktopRunResult = {
  code: number;
  success: boolean;
  stdout: string;
  stderr: string;
  outputPath: string;
  reportPath: string;
};

export type DesktopVideoHealerOptions = {
  inputPath: string;
  outputPath: string;
  recursive: boolean;
  includeUnknown: boolean;
  overwrite: boolean;
  carveMp4: boolean;
  useGpu: boolean;
  allowReencode: boolean;
  minSizeKb: number;
  referenceFile?: string;
  referenceDir?: string;
  untruncPath?: string;
};

export type DesktopNativeMetadataOptions = {
  inputPaths: string[];
  outputDir: string;
};

export type DesktopNativeMetadataItemResult = {
  inputPath: string;
  status: "cleaned" | "failed" | "skipped";
  outputPath?: string;
  message: string;
  sizeBytes?: number;
  metadata?: {
    before: {
      count: number;
      fields: Array<{ key: string; value: string }>;
    };
    after?: {
      count: number;
      fields: Array<{ key: string; value: string }>;
    };
    removedKeys: string[];
    changedKeys: string[];
  };
};

export type DesktopNativeMetadataResult = {
  success: boolean;
  outputDir: string;
  stats: {
    cleaned: number;
    failed: number;
    skipped: number;
  };
  results: DesktopNativeMetadataItemResult[];
};

export type EnhancerEngine = "realesrgan" | "video2x" | "swinir" | "spandrel" | "temporal";

export type DesktopVideoEnhancerOptions = {
  inputPath: string;
  outputPath: string;
  engine: EnhancerEngine;
  model: string;
  modelPath?: string;
  scaleFactor: number;
  tileSize: number;
  gpuId: string;
  windowSize?: number;
};

export type DesktopImageEnhancerOptions = {
  inputPaths: string[];
  outputPath: string;
  engine: EnhancerEngine;
  model: string;
  modelPath?: string;
  scaleFactor: number;
  tileSize: number;
  gpuId: string;
  outputFormat: string;
};

export type DesktopBridge = {
  isDesktop: true;
  getRuntimeInfo: () => Promise<DesktopRuntimeInfo>;
  getWindowState: () => Promise<DesktopWindowState>;
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  pickPath: (options: DesktopPickPathOptions) => Promise<string[]>;
  saveFile: (options: DesktopSaveFileOptions) => Promise<{ canceled: boolean; filePath: string | null }>;
  openPath: (targetPath: string) => Promise<{ ok: boolean; error: string | null }>;
  runVideoHealer: (options: DesktopVideoHealerOptions) => Promise<DesktopRunResult>;
  cleanMetadataNative: (options: DesktopNativeMetadataOptions) => Promise<DesktopNativeMetadataResult>;
  onWindowState: (callback: (state: DesktopWindowState) => void) => () => void;
  onVideoHealerLog: (callback: (entry: DesktopLogEntry) => void) => () => void;
  runVideoEnhancer: (options: DesktopVideoEnhancerOptions) => Promise<DesktopRunResult>;
  onVideoEnhancerLog: (callback: (entry: DesktopLogEntry) => void) => () => void;
  runImageEnhancer: (options: DesktopImageEnhancerOptions) => Promise<DesktopRunResult>;
  onImageEnhancerLog: (callback: (entry: DesktopLogEntry) => void) => () => void;
};
