"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { DesktopLogEntry, DesktopPickPathOptions, DesktopRunResult, DesktopRuntimeInfo, DesktopToolStatus } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  FolderOpen,
  Loader2,
  Play,
  Sparkles,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";

type VideoHealerFormState = {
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

const initialState: VideoHealerFormState = {
  inputPath: "",
  outputPath: "",
  recursive: true,
  includeUnknown: true,
  overwrite: true,
  carveMp4: true,
  useGpu: false,
  allowReencode: true,
  minSizeKb: 128,
  referenceFile: "",
  referenceDir: "",
  untruncPath: "",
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
            <span className="text-muted-foreground">{status?.error || "Missing"}</span>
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

function PathField({
  label,
  value,
  placeholder,
  browseLabel,
  onBrowse,
  onOpen,
  disabled,
}: {
  label: string;
  value: string;
  placeholder: string;
  browseLabel: string;
  onBrowse: () => void;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{label}</div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input readOnly value={value} placeholder={placeholder} className="rounded-2xl" />
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="outline" className="rounded-2xl" onClick={onBrowse} disabled={disabled}>
            {browseLabel}
          </Button>
          {value && (
            <Button type="button" variant="ghost" className="rounded-2xl" onClick={onOpen} disabled={disabled}>
              Open
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function ToggleCard({
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (nextValue: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer flex-col gap-2 rounded-2xl border p-4 transition-colors",
        checked
          ? "border-[var(--accent-primary)] bg-[var(--accent-secondary)] dark:bg-[#0f1a2d]"
          : "border-black/8 bg-black/[0.03] dark:border-white/8 dark:bg-white/[0.04]",
        disabled && "cursor-not-allowed opacity-60"
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">{title}</span>
        <input type="checkbox" className="size-4" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      </div>
      <span className="text-sm text-muted-foreground">{description}</span>
    </label>
  );
}

export default function VideoHealerWorkspace() {
  const [bridgeReady, setBridgeReady] = useState(false);
  const desktopBridge = bridgeReady ? window.desktopBridge : undefined;
  const [runtime, setRuntime] = useState<DesktopRuntimeInfo | null>(null);
  const [form, setForm] = useState<VideoHealerFormState>(initialState);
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

    const unsubscribe = desktopBridge.onVideoHealerLog((entry) => {
      setLogs((current) => [...current, formatLogLine(entry)].slice(-400));
    });

    desktopBridge
      .getRuntimeInfo()
      .then((info) => {
        if (!mounted) {
          return;
        }

        setRuntime(info);
        setForm((current) => ({
          ...current,
          outputPath: current.outputPath || info.suggestedOutputPath,
        }));
      })
      .catch((error) => {
        console.error(error);
        toast.error("Unable to inspect the desktop runtime.");
      })
      .finally(() => {
        if (mounted) {
          setLoadingRuntime(false);
        }
      });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [desktopBridge]);

  const toolsReady = useMemo(() => {
    return Boolean(runtime?.tools.python.ok && runtime?.tools.ffmpeg.ok && runtime?.tools.ffprobe.ok);
  }, [runtime]);

  const browseForPath = async (options: DesktopPickPathOptions, onValue: (selectedPath: string) => void) => {
    if (!desktopBridge) {
      return;
    }

    try {
      const [selectedPath] = await desktopBridge.pickPath(options);
      if (selectedPath) {
        onValue(selectedPath);
      }
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Unable to open the file picker.");
    }
  };

  const openDesktopPath = async (targetPath?: string) => {
    if (!desktopBridge || !targetPath) {
      return;
    }

    try {
      const result = await desktopBridge.openPath(targetPath);
      if (!result.ok) {
        toast.error(result.error || "Unable to open the selected path.");
      }
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Unable to open the selected path.");
    }
  };

  const runRepair = async () => {
    if (!desktopBridge) {
      toast.error("Desktop bridge is unavailable.");
      return;
    }

    if (!form.inputPath || !form.outputPath) {
      toast.error("Choose an input path and an output folder first.");
      return;
    }

    setRunning(true);
    setLogs([]);
    setResult(null);

    try {
      const runResult = await desktopBridge.runVideoHealer(form);
      setResult(runResult);

      if (runResult.success) {
        toast.success("Video repair run finished.");
      } else {
        toast.error("Video repair finished with failures. Check the report and logs.");
      }
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Video repair failed to start.");
    } finally {
      setRunning(false);
    }
  };

  if (!desktopBridge) {
    return (
      <Card className="border-white/15 bg-background/80 shadow-xl backdrop-blur dark:border-white/10 dark:bg-white/5">
        <CardHeader>
          <CardTitle>Video Healer</CardTitle>
          <CardDescription>This tool is only available inside the Electron desktop wrapper.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const ResultIcon: LucideIcon = result?.success ? CheckCircle2 : AlertTriangle;

  return (
    <Card className="border-white/15 bg-background/80 shadow-xl backdrop-blur dark:border-white/10 dark:bg-white/5">
      <CardHeader className="gap-3">
        <div className="flex items-center gap-2 text-[var(--accent-primary)]">
          <Clapperboard className="size-5" />
          <span className="text-sm font-semibold uppercase tracking-[0.18em]">Video Healer</span>
        </div>
        <CardTitle className="text-2xl">Recover damaged video with the bundled native worker</CardTitle>
        <CardDescription>Run the vendored Python workflow on one file or a full folder and stream logs in real time.</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            <SectionBlock
              icon={FolderOpen}
              title="Input and output"
              description="Choose the source file or folder, then pick where healed files and reports should be written."
            >
              <PathField
                label="Input path"
                value={form.inputPath}
                placeholder="Choose a broken file or folder"
                browseLabel="Pick file"
                onBrowse={() =>
                  browseForPath(
                    {
                      type: "file",
                      filters: [
                        {
                          name: "Video files",
                          extensions: ["mp4", "mov", "mkv", "avi", "wmv", "ts", "m4v", "3gp", "mpeg"],
                        },
                      ],
                    },
                    (selectedPath) => setForm((current) => ({ ...current, inputPath: selectedPath }))
                  )
                }
                onOpen={() => void openDesktopPath(form.inputPath)}
                disabled={running}
              />

              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  className="rounded-2xl"
                  onClick={() =>
                    browseForPath({ type: "directory" }, (selectedPath) => setForm((current) => ({ ...current, inputPath: selectedPath })))
                  }
                  disabled={running}
                >
                  Pick folder as input
                </Button>
              </div>

              <PathField
                label="Output folder"
                value={form.outputPath}
                placeholder="Choose where healed files and the CSV report should be written"
                browseLabel="Pick folder"
                onBrowse={() =>
                  browseForPath({ type: "directory" }, (selectedPath) => setForm((current) => ({ ...current, outputPath: selectedPath })))
                }
                onOpen={() => void openDesktopPath(form.outputPath)}
                disabled={running}
              />
            </SectionBlock>

            <SectionBlock
              icon={Wrench}
              title="Repair profile"
              description="Tune how aggressively the worker scans for damaged containers and chooses fallback strategies."
            >
              <div className="grid gap-3 lg:grid-cols-2">
                <ToggleCard
                  title="Recursive scan"
                  description="Walk nested folders when the input path is a directory."
                  checked={form.recursive}
                  onChange={(recursive) => setForm((current) => ({ ...current, recursive }))}
                  disabled={running}
                />
                <ToggleCard
                  title="Include unknown files"
                  description="Inspect files with missing or wrong extensions by container signature."
                  checked={form.includeUnknown}
                  onChange={(includeUnknown) => setForm((current) => ({ ...current, includeUnknown }))}
                  disabled={running}
                />
                <ToggleCard
                  title="Overwrite outputs"
                  description="Replace existing healed files in the selected output folder."
                  checked={form.overwrite}
                  onChange={(overwrite) => setForm((current) => ({ ...current, overwrite }))}
                  disabled={running}
                />
                <ToggleCard
                  title="Carve embedded MP4"
                  description="Try shifted `ftyp` offsets when the container header is damaged."
                  checked={form.carveMp4}
                  onChange={(carveMp4) => setForm((current) => ({ ...current, carveMp4 }))}
                  disabled={running}
                />
              </div>

              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_190px]">
                <div className="grid gap-3 sm:grid-cols-2">
                  <ToggleCard
                    title="Allow re-encode"
                    description="Use ffmpeg re-encode fallback if stream copy cannot recover playable output."
                    checked={form.allowReencode}
                    onChange={(allowReencode) => setForm((current) => ({ ...current, allowReencode }))}
                    disabled={running}
                  />
                  <ToggleCard
                    title="Use GPU when possible"
                    description="Try NVENC during re-encode fallback if the system exposes it."
                    checked={form.useGpu}
                    onChange={(useGpu) => setForm((current) => ({ ...current, useGpu }))}
                    disabled={running}
                  />
                </div>
                <div className="rounded-2xl border border-black/8 bg-black/[0.03] p-4 dark:border-white/8 dark:bg-white/[0.04]">
                  <div className="text-sm font-medium">Minimum size (KB)</div>
                  <Input
                    type="number"
                    min={1}
                    value={form.minSizeKb}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        minSizeKb: Number.isNaN(event.target.valueAsNumber) ? current.minSizeKb : Math.max(1, Math.round(event.target.valueAsNumber)),
                      }))
                    }
                    disabled={running}
                    className="mt-2 rounded-2xl"
                  />
                </div>
              </div>
            </SectionBlock>

            <details className="rounded-3xl border border-black/5 bg-black/[0.03] p-5 dark:border-white/8 dark:bg-white/[0.04]">
              <summary className="cursor-pointer list-none font-semibold">Advanced reference recovery</summary>
              <p className="mt-2 text-sm text-muted-foreground">Optional references improve truncation repair for files recorded on the same device profile.</p>
              <div className="mt-4 space-y-4">
                <PathField
                  label="Reference clip"
                  value={form.referenceFile || ""}
                  placeholder="Optional playable clip from the same device"
                  browseLabel="Pick file"
                  onBrowse={() =>
                    browseForPath(
                      {
                        type: "file",
                        filters: [
                          {
                            name: "Reference video",
                            extensions: ["mp4", "mov", "m4v", "3gp"],
                          },
                        ],
                      },
                      (selectedPath) => setForm((current) => ({ ...current, referenceFile: selectedPath }))
                    )
                  }
                  onOpen={() => void openDesktopPath(form.referenceFile)}
                  disabled={running}
                />
                <PathField
                  label="Reference folder"
                  value={form.referenceDir || ""}
                  placeholder="Optional directory of playable references"
                  browseLabel="Pick folder"
                  onBrowse={() =>
                    browseForPath({ type: "directory" }, (selectedPath) => setForm((current) => ({ ...current, referenceDir: selectedPath })))
                  }
                  onOpen={() => void openDesktopPath(form.referenceDir)}
                  disabled={running}
                />
                <PathField
                  label="Untrunc executable"
                  value={form.untruncPath || ""}
                  placeholder="Optional path to untrunc.exe"
                  browseLabel="Pick file"
                  onBrowse={() =>
                    browseForPath(
                      {
                        type: "file",
                        filters: [
                          {
                            name: "Executable",
                            extensions: ["exe"],
                          },
                        ],
                      },
                      (selectedPath) => setForm((current) => ({ ...current, untruncPath: selectedPath }))
                    )
                  }
                  onOpen={() => void openDesktopPath(form.untruncPath)}
                  disabled={running}
                />
              </div>
            </details>

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={runRepair} disabled={!form.inputPath || !form.outputPath || !toolsReady || running}>
                {running ? <Loader2 className="mr-2 animate-spin" /> : <Play className="mr-2 size-4" />}
                Run repair
              </Button>
              {result?.outputPath && (
                <Button variant="outline" onClick={() => void openDesktopPath(result.outputPath)} disabled={running}>
                  <FolderOpen className="mr-2 size-4" />
                  Open output
                </Button>
              )}
              {result?.reportPath && (
                <Button variant="outline" onClick={() => void openDesktopPath(result.reportPath)} disabled={running}>
                  <Sparkles className="mr-2 size-4" />
                  Open report
                </Button>
              )}
            </div>

            {result && (
              <Alert variant={result.success ? "default" : "destructive"} className="rounded-2xl">
                {result.success ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />}
                <AlertTitle>{result.success ? "Repair finished" : "Repair completed with failures"}</AlertTitle>
                <AlertDescription>
                  <p>Exit code: {result.code}</p>
                  <p>Output folder: {result.outputPath}</p>
                  <p>Report path: {result.reportPath}</p>
                </AlertDescription>
              </Alert>
            )}
          </div>

          <aside className="space-y-4">
            <SectionBlock icon={Wrench} title="Runtime checks" description="Verify bundled tools before starting a repair job.">
              {loadingRuntime ? (
                <div className="text-sm text-muted-foreground">Inspecting Python and ffmpeg tooling...</div>
              ) : (
                <div className="space-y-3">
                  <ToolBadge label="Python 3.10+" status={runtime?.tools.python} />
                  <ToolBadge label="ffmpeg" status={runtime?.tools.ffmpeg} />
                  <ToolBadge label="ffprobe" status={runtime?.tools.ffprobe} />
                </div>
              )}
            </SectionBlock>

            {result && (
              <SectionBlock
                icon={ResultIcon}
                title="Last run summary"
                description={result.success ? "The worker finished successfully." : "The worker reported failures in this run."}
                className={result.success ? "border-emerald-500/30" : "border-amber-500/30"}
              >
                <div className="grid gap-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Exit code</span>
                    <span className="font-medium">{result.code}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Output folder</span>
                    <span className="font-medium">{result.outputPath.split(/[/\\]/).pop()}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Report file</span>
                    <span className="font-medium">{result.reportPath.split(/[/\\]/).pop()}</span>
                  </div>
                </div>
              </SectionBlock>
            )}

            <SectionBlock icon={Terminal} title="Live log" description="Worker output appears here while a job is running.">
              <div className="max-h-[420px] min-h-[240px] overflow-auto rounded-2xl bg-[#0b1017] p-4 font-mono text-xs leading-6 text-slate-200 shadow-inner">
                {logs.length > 0 ? logs.map((line, index) => <div key={`${line}-${index}`}>{line}</div>) : <div className="text-slate-400">Job output will stream here.</div>}
              </div>
            </SectionBlock>

            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">Vendored worker: `desktop/vendor/video-healer/video_healer.py`</Badge>
              <Badge variant="secondary">CSV report written per run</Badge>
            </div>
          </aside>
        </div>
      </CardContent>
    </Card>
  );
}
