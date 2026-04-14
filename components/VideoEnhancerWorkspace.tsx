"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type {
  DesktopLogEntry,
  DesktopRunResult,
  DesktopRuntimeInfo,
  DesktopToolStatus,
  EnhancerEngine,
} from "@/lib/desktop";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  CheckCircle2,
  Film,
  FolderOpen,
  Loader2,
  Play,
  Sparkles,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

type VideoEnhancerFormState = {
  inputPath: string;
  outputPath: string;
  engine: EnhancerEngine;
  model: string;
  modelPath: string;
  scaleFactor: number;
  tileSize: number;
  gpuId: string;
  windowSize: number;
};

const initialState: VideoEnhancerFormState = {
  inputPath: "",
  outputPath: "",
  engine: "realesrgan",
  model: "realesr-animevideov3",
  modelPath: "",
  scaleFactor: 4,
  tileSize: 0,
  gpuId: "auto",
  windowSize: 30,
};

const ENGINE_MODELS: Record<EnhancerEngine, { value: string; label: string }[]> = {
  realesrgan: [
    { value: "realesr-animevideov3", label: "Animation v3 (fast, good quality)" },
    { value: "realesrgan-x4plus", label: "General x4+ (photos, mixed content)" },
    { value: "realesrgan-x4plus-anime", label: "Anime x4+ (illustrations)" },
  ],
  video2x: [
    { value: "realesrgan", label: "Real-ESRGAN (default)" },
  ],
  swinir: [
    { value: "003_realSR_BSRGAN_DFOWMFC_s64w8_SwinIR-L_x4_GAN", label: "Real SR Large x4 GAN (best quality)" },
  ],
  spandrel: [
    { value: "4xNomosUni_rgt_multijpg", label: "4x NomosUni RGT (JPEG compression, best for video)" },
    { value: "2x-StarSample-V2-HQ", label: "2x StarSample V2 HQ (HAT-L, clean upscale)" },
    { value: "001_classicalSR_DIV2K_s64w8_SwinIR-M_x8", label: "8x SwinIR-M classical SR" },
    { value: "custom", label: "Custom model (browse to select)" },
  ],
  temporal: [
    { value: "RealBasicVSR_x4", label: "RealBasicVSR x4 (best for compressed video)" },
  ],
};

function formatLogLine(entry: DesktopLogEntry) {
  const stamp = new Date(entry.timestamp).toLocaleTimeString();
  return `[${stamp}] ${entry.text.trimEnd()}`;
}

function ToolBadge({ label, status }: { label: string; status?: DesktopToolStatus }) {
  return (
    <div className="flex items-center justify-between rounded-2xl border border-black/5 bg-black/[0.03] px-4 py-3 text-sm dark:border-white/8 dark:bg-white/[0.04]">
      <span className="font-medium">{label}</span>
      <div className="flex items-center gap-2">
        {status?.ok ? (
          <>
            <CheckCircle2 className="size-4 text-emerald-500" />
            <span className="text-muted-foreground">{status.version || "Available"}</span>
          </>
        ) : (
          <>
            <AlertTriangle className="size-4 text-amber-500" />
            <span className="text-muted-foreground">{status?.error || "Not installed"}</span>
          </>
        )}
      </div>
    </div>
  );
}

function SectionBlock({
  title,
  description,
  icon: Icon,
  children,
  className,
}: {
  title: string;
  description?: string;
  icon: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-3xl border border-black/5 bg-black/[0.03] p-5 dark:border-white/8 dark:bg-white/[0.04]", className)}>
      <div className="mb-4 flex items-start gap-3">
        <div className="mt-0.5 rounded-xl bg-[var(--accent-secondary)] p-2 dark:bg-[#0f1a2d]">
          <Icon className="size-4 text-[var(--accent-primary)]" />
        </div>
        <div className="space-y-1">
          <h3 className="font-semibold">{title}</h3>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

export default function VideoEnhancerWorkspace({ desktopMode = false }: { desktopMode?: boolean }) {
  const [bridgeReady, setBridgeReady] = useState(false);
  const desktopBridge = bridgeReady ? window.desktopBridge : undefined;
  const [runtime, setRuntime] = useState<DesktopRuntimeInfo | null>(null);
  const [form, setForm] = useState<VideoEnhancerFormState>(initialState);
  const [running, setRunning] = useState(false);
  const [loadingRuntime, setLoadingRuntime] = useState(true);
  const [logs, setLogs] = useState<string[]>([]);
  const [result, setResult] = useState<DesktopRunResult | null>(null);

  useEffect(() => {
    setBridgeReady(true);
  }, []);

  useEffect(() => {
    if (!desktopBridge) {
      setLoadingRuntime(false);
      return;
    }

    let mounted = true;

    const unsubLog = desktopBridge.onVideoEnhancerLog((entry: DesktopLogEntry) => {
      if (mounted) {
        setLogs((prev) => [...prev, formatLogLine(entry)].slice(-400));
      }
    });

    desktopBridge.getRuntimeInfo().then((info) => {
      if (mounted) {
        setRuntime(info);
        setLoadingRuntime(false);
      }
    });

    return () => {
      mounted = false;
      unsubLog();
    };
  }, [desktopBridge]);

  const availableEngines = runtime
    ? (["realesrgan", "video2x", "swinir", "spandrel", "temporal"] as const).filter((e) => runtime.tools[e]?.ok)
    : [];

  const hasAnyEngine = availableEngines.length > 0;

  async function pickInputFile() {
    if (!desktopBridge) return;
    const paths = await desktopBridge.pickPath({
      type: "file",
      filters: [{ name: "Video", extensions: ["mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v"] }],
    });
    if (paths.length) {
      setForm((prev) => ({
        ...prev,
        inputPath: paths[0],
        outputPath: prev.outputPath || paths[0].replace(/(\.[^.]+)$/, "_enhanced$1"),
      }));
    }
  }

  async function pickOutputFile() {
    if (!desktopBridge) return;
    const result = await desktopBridge.saveFile({
      defaultPath: form.outputPath || "enhanced_video.mp4",
      data: new Uint8Array(0),
    });
    if (!result.canceled && result.filePath) {
      setForm((prev) => ({ ...prev, outputPath: result.filePath! }));
    }
  }

  async function runEnhancement() {
    if (!desktopBridge || running) return;
    if (!form.inputPath) {
      toast.error("Select an input video file.");
      return;
    }
    if (!form.outputPath) {
      toast.error("Select an output path.");
      return;
    }
    if (!hasAnyEngine) {
      toast.error("No enhancement engine available. Install at least one engine.");
      return;
    }

    setRunning(true);
    setLogs([]);
    setResult(null);

    try {
      const res = await desktopBridge.runVideoEnhancer(form);
      setResult(res);
      if (res.success) {
        toast.success("Video enhanced successfully.");
      } else {
        toast.error("Enhancement completed with errors.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Enhancement failed.");
    } finally {
      setRunning(false);
    }
  }

  if (!desktopMode) {
    return (
      <Card className="rounded-3xl">
        <CardHeader>
          <CardTitle>Video Enhancer</CardTitle>
          <CardDescription>This tool requires the desktop app.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (loadingRuntime) {
    return (
      <Card className="rounded-3xl">
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="rounded-3xl">
      <CardHeader>
        <div className="flex items-center gap-3">
          <Film className="size-6 text-[var(--accent-primary)]" />
          <div>
            <CardTitle>Video Enhancer</CardTitle>
            <CardDescription>Upscale and restore video using AI</CardDescription>
          </div>
          <Badge variant="secondary" className="ml-auto">Beta</Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* Engine Status */}
        <SectionBlock title="Engines" description="Install engines to enable enhancement" icon={Wrench}>
          <div className="space-y-2">
            <ToolBadge label="Real-ESRGAN" status={runtime?.tools.realesrgan} />
            <ToolBadge label="Video2X" status={runtime?.tools.video2x} />
            <ToolBadge label="SwinIR" status={runtime?.tools.swinir} />
            <ToolBadge label="Spandrel (Universal)" status={runtime?.tools.spandrel} />
            <ToolBadge label="Temporal (RealBasicVSR)" status={runtime?.tools.temporal} />
          </div>
          <p className="text-xs text-muted-foreground">
            Video2X processes video directly. Other engines extract frames, enhance each, then re-encode.
          </p>
        </SectionBlock>

        {/* Configuration */}
        <SectionBlock title="Configuration" icon={Sparkles}>
          <div className="space-y-2">
            <div className="text-sm font-medium">Engine</div>
            <select
              className="w-full rounded-2xl border border-black/10 bg-background px-3 py-2 text-sm dark:border-white/10"
              value={form.engine}
              disabled={running}
              onChange={(e) => {
                const engine = e.target.value as EnhancerEngine;
                const models = ENGINE_MODELS[engine];
                setForm((prev) => ({ ...prev, engine, model: models[0]?.value ?? "" }));
              }}
            >
              {(["realesrgan", "video2x", "swinir", "spandrel", "temporal"] as const).map((e) => (
                <option key={e} value={e} disabled={!runtime?.tools[e]?.ok}>
                  {e === "realesrgan" ? "Real-ESRGAN" : e === "video2x" ? "Video2X" : e === "swinir" ? "SwinIR" : e === "spandrel" ? "Spandrel (Universal)" : "Temporal (RealBasicVSR)"}
                  {!runtime?.tools[e]?.ok ? " (not installed)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Model</div>
            <select
              className="w-full rounded-2xl border border-black/10 bg-background px-3 py-2 text-sm dark:border-white/10"
              value={form.model}
              disabled={running}
              onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
            >
              {ENGINE_MODELS[form.engine]?.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>

          {/* Custom model file picker (spandrel only) */}
          {form.engine === "spandrel" && form.model === "custom" && (
            <div className="space-y-2">
              <div className="text-sm font-medium">Model File</div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  readOnly
                  value={form.modelPath ? form.modelPath.split(/[\\/]/).pop() || "" : ""}
                  placeholder="Select a .pth or .safetensors file..."
                  className="rounded-2xl"
                />
                <Button
                  type="button" variant="outline" className="shrink-0 rounded-2xl" disabled={running}
                  onClick={async () => {
                    if (!desktopBridge) return;
                    const paths = await desktopBridge.pickPath({
                      type: "file",
                      filters: [{ name: "Model Files", extensions: ["pth", "safetensors", "pt", "ckpt"] }],
                    });
                    if (paths.length) setForm((prev) => ({ ...prev, modelPath: paths[0] }));
                  }}
                >
                  Browse
                </Button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <div className="text-sm font-medium">Scale Factor</div>
              <select
                className="w-full rounded-2xl border border-black/10 bg-background px-3 py-2 text-sm dark:border-white/10"
                value={form.scaleFactor}
                disabled={running}
                onChange={(e) => setForm((prev) => ({ ...prev, scaleFactor: Number(e.target.value) }))}
              >
                <option value={2}>2x</option>
                <option value={3}>3x</option>
                <option value={4}>4x</option>
              </select>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium">Tile Size</div>
              <Input
                className="rounded-2xl"
                type="number"
                value={form.tileSize}
                disabled={running}
                placeholder="0 = auto"
                onChange={(e) => setForm((prev) => ({ ...prev, tileSize: Number(e.target.value) }))}
              />
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium">GPU</div>
              <Input
                className="rounded-2xl"
                value={form.gpuId}
                disabled={running}
                placeholder="auto"
                onChange={(e) => setForm((prev) => ({ ...prev, gpuId: e.target.value }))}
              />
            </div>
          </div>

          {/* Window size (temporal engine only) */}
          {form.engine === "temporal" && (
            <div className="space-y-2">
              <div className="text-sm font-medium">Window Size (frames per batch)</div>
              <Input
                className="rounded-2xl"
                type="number"
                value={form.windowSize}
                disabled={running}
                placeholder="30"
                onChange={(e) => setForm((prev) => ({ ...prev, windowSize: Number(e.target.value) }))}
              />
              <p className="text-xs text-muted-foreground">
                Each frame borrows detail from this many neighbors. Higher = better quality but more VRAM.
              </p>
            </div>
          )}
        </SectionBlock>

        {/* File Selection */}
        <SectionBlock title="Files" icon={FolderOpen}>
          <div className="space-y-2">
            <div className="text-sm font-medium">Input Video</div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input readOnly value={form.inputPath} placeholder="Select video file..." className="rounded-2xl" />
              <Button type="button" variant="outline" className="shrink-0 rounded-2xl" onClick={pickInputFile} disabled={running}>
                Browse
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Output Path</div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input readOnly value={form.outputPath} placeholder="Output video path..." className="rounded-2xl" />
              <Button type="button" variant="outline" className="shrink-0 rounded-2xl" onClick={pickOutputFile} disabled={running}>
                Browse
              </Button>
            </div>
          </div>
        </SectionBlock>

        {/* Run Button */}
        <Button
          className="w-full rounded-2xl py-6 text-base"
          disabled={running || !hasAnyEngine || !form.inputPath || !form.outputPath}
          onClick={runEnhancement}
        >
          {running ? (
            <>
              <Loader2 className="mr-2 size-5 animate-spin" />
              Enhancing Video...
            </>
          ) : (
            <>
              <Play className="mr-2 size-5" />
              Enhance Video
            </>
          )}
        </Button>

        {/* Log Viewer */}
        {logs.length > 0 && (
          <SectionBlock title="Output" icon={Terminal}>
            <div className="max-h-64 overflow-y-auto rounded-xl bg-black p-4 font-mono text-xs text-green-400">
              {logs.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          </SectionBlock>
        )}

        {/* Result */}
        {result && (
          <SectionBlock title="Result" icon={result.success ? CheckCircle2 : AlertTriangle}>
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2">
                {result.success ? (
                  <Badge className="bg-emerald-500/10 text-emerald-600">Success</Badge>
                ) : (
                  <Badge className="bg-red-500/10 text-red-600">Failed</Badge>
                )}
              </div>
              {result.outputPath && (
                <div className="text-muted-foreground">
                  Output: <span className="font-mono">{result.outputPath}</span>
                </div>
              )}
            </div>
          </SectionBlock>
        )}
      </CardContent>
    </Card>
  );
}
