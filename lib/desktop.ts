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
};
