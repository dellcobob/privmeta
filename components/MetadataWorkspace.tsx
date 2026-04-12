"use client";

import ClearAllButton from "@/components/ClearAllButton";
import DisableInternet from "@/components/DisableInternet";
import Dropzone from "@/components/Dropzone";
import ShareFunctions from "@/components/ShareFunctions";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DesktopNativeMetadataItemResult, DesktopNativeMetadataResult, DesktopPickPathOptions } from "@/lib/desktop";
import { Skeleton } from "@/components/ui/skeleton";
import { MAX_FILE_COUNT, MAX_FILE_SIZE_MB } from "@/utils/constants";
import {
  stripAudioMetadata,
  stripDocxMetadata,
  stripImageMetadata,
  stripJpegMetadata,
  stripPdfMetadata,
  stripVideoMetadata,
} from "@/utils/stripMetadata";
import { getFileExtensions } from "@/utils/utils";
import JSZip from "jszip";
import { ChevronDown, FolderOpen, Loader2, ShieldCheck, WandSparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type ErrorType = "file_count" | "unsupported_format" | "file_too_large" | "general" | "dropzone_error";
type MetadataComparisonStatus = "removed" | "changed" | "unchanged" | "added" | "before_only";
type MetadataComparisonRow = {
  key: string;
  before: string | null;
  after: string | null;
  status: MetadataComparisonStatus;
};

const LARGE_MEDIA_WASM_THRESHOLD_MB = 512;
const NATIVE_MEDIA_FILTER_EXTENSIONS = ["mp4", "mov", "m4v", "avi", "webm", "mkv", "wmv", "ts", "mp3", "wav", "flac", "aac", "ogg", "m4a"];
const getBaseName = (inputPath: string) => inputPath.split(/[/\\]/).pop() || inputPath;

const renameWithSuffix = (file: File, suffix = "_cleaned"): string => {
  const nameParts = file.name.split(".");
  if (nameParts.length < 2) return `${file.name}${suffix}`;
  const ext = nameParts.pop();
  const base = nameParts.join(".");
  return `${base}${suffix}.${ext}`;
};

const showErrorToast = (type: ErrorType, desktopMode = false) => {
  const messages: Record<ErrorType, { title: string; description: string }> = {
    file_count: {
      title: "Too many files",
      description: `You can only upload up to ${MAX_FILE_COUNT} files`,
    },
    unsupported_format: {
      title: "Unsupported file format",
      description: `Supported file types: ${getFileExtensions()}`,
    },
    file_too_large: {
      title: "File too large",
      description: desktopMode
        ? `Browser cleanup only handles files under ${MAX_FILE_SIZE_MB}MB. Use Native large-file mode for bigger media.`
        : `Each file must be under ${MAX_FILE_SIZE_MB}MB`,
    },
    general: {
      title: "Something went wrong",
      description: "An error occurred while processing your files",
    },
    dropzone_error: {
      title: "Something went wrong",
      description: "An error occurred while queuing your files",
    },
  };

  const message = messages[type];
  toast.warning(message.title, {
    description: message.description,
    duration: 5000,
    dismissible: true,
  });
};

async function triggerBrowserDownload(fileOrBlob: File | Blob, downloadName: string) {
  const url = URL.createObjectURL(fileOrBlob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = downloadName;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function saveBlobWithDesktopDialog(blob: Blob, defaultPath: string): Promise<boolean> {
  if (!window.desktopBridge) {
    return false;
  }

  const buffer = new Uint8Array(await blob.arrayBuffer());
  const result = await window.desktopBridge.saveFile({
    defaultPath,
    data: buffer,
  });

  return !result.canceled;
}

const metadataStatusLabel: Record<MetadataComparisonStatus, string> = {
  removed: "Removed",
  changed: "Changed",
  unchanged: "Unchanged",
  added: "Added",
  before_only: "Before only",
};

const metadataRowClassName: Record<MetadataComparisonStatus, string> = {
  removed: "bg-emerald-500/[0.06] dark:bg-emerald-400/[0.06]",
  changed: "bg-amber-500/[0.08] dark:bg-amber-400/[0.08]",
  unchanged: "",
  added: "bg-sky-500/[0.06] dark:bg-sky-400/[0.06]",
  before_only: "bg-black/[0.015] dark:bg-white/[0.015]",
};

const metadataStatusBadgeClassName: Record<MetadataComparisonStatus, string> = {
  removed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-300",
  changed: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300",
  unchanged: "border-black/10 bg-black/[0.03] text-muted-foreground dark:border-white/10 dark:bg-white/[0.04]",
  added: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-300",
  before_only: "border-black/10 bg-black/[0.03] text-muted-foreground dark:border-white/10 dark:bg-white/[0.04]",
};

function buildMetadataComparisonRows(item: DesktopNativeMetadataItemResult): MetadataComparisonRow[] {
  if (!item.metadata) {
    return [];
  }

  const beforeMap = new Map(item.metadata.before.fields.map((field) => [field.key, field.value]));
  const afterFields = item.metadata.after?.fields ?? [];
  const afterMap = new Map(afterFields.map((field) => [field.key, field.value]));

  if (!item.metadata.after) {
    return item.metadata.before.fields.map((field) => ({
      key: field.key,
      before: field.value,
      after: null,
      status: "before_only",
    }));
  }

  return Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()]))
    .sort((left, right) => left.localeCompare(right))
    .map((key) => {
      const before = beforeMap.get(key) ?? null;
      const after = afterMap.get(key) ?? null;

      if (before === null) {
        return { key, before, after, status: "added" };
      }

      if (after === null) {
        return { key, before, after, status: "removed" };
      }

      return {
        key,
        before,
        after,
        status: before === after ? "unchanged" : "changed",
      };
    });
}

export default function MetadataWorkspace({ desktopMode = false }: { desktopMode?: boolean }) {
  const [bridgeReady, setBridgeReady] = useState(false);
  const desktopBridge = bridgeReady ? window.desktopBridge : undefined;
  const [fileStore, setFileStore] = useState<File[]>([]);
  const [processing, setProcessing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [nativePaths, setNativePaths] = useState<string[]>([]);
  const [nativeOutputDir, setNativeOutputDir] = useState("");
  const [nativeRunning, setNativeRunning] = useState(false);
  const [nativeResult, setNativeResult] = useState<DesktopNativeMetadataResult | null>(null);
  const [showNativeTools, setShowNativeTools] = useState(false);
  const [showAllMetadataRowsByItem, setShowAllMetadataRowsByItem] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setBridgeReady(true);
  }, []);

  useEffect(() => {
    const infoTimeout = setTimeout(() => {
      toast.info(desktopMode ? "Desktop mode keeps your files local" : "You can safely disable your internet", {
        id: "offline-mode",
        duration: 9000,
        description: desktopMode
          ? "This wrapper uses native save dialogs, but all metadata cleanup still happens on your machine."
          : "This app runs entirely in your browser and never uploads your files.",
      });
    }, 1000);

    const supportTimeout = desktopMode
      ? null
      : setTimeout(() => {
          toast("Like the app?", {
            id: "support-bmc",
            description: "Support this project on Buy Me a Coffee.",
            duration: 10000,
            action: {
              label: "Support",
              onClick: () => {
                window.open("https://buymeacoffee.com/privco", "_blank");
              },
            },
          });
        }, 45000);

    const loadingTimeout = setTimeout(() => setLoading(false), 700);

    return () => {
      clearTimeout(infoTimeout);
      clearTimeout(loadingTimeout);
      if (supportTimeout) {
        clearTimeout(supportTimeout);
      }
    };
  }, [desktopMode]);

  useEffect(() => {
    if (!desktopMode || !desktopBridge) {
      return;
    }

    let mounted = true;
    desktopBridge
      .getRuntimeInfo()
      .then((info) => {
        if (!mounted) {
          return;
        }

        if (!nativeOutputDir) {
          setNativeOutputDir(info.suggestedOutputPath);
        }
      })
      .catch((error) => {
        console.error(error);
        toast.error("Unable to inspect the desktop runtime.");
      });

    return () => {
      mounted = false;
    };
  }, [desktopMode, desktopBridge, nativeOutputDir]);

  const browseNativePaths = async (options: DesktopPickPathOptions, onSuccess: (paths: string[]) => void) => {
    if (!desktopBridge) {
      return;
    }

    try {
      const selected = await desktopBridge.pickPath(options);
      if (selected.length > 0) {
        onSuccess(selected);
      }
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Unable to open the file picker.");
    }
  };

  const openDesktopPath = async (targetPath: string) => {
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

  const handleFilesAccepted = (newFiles: File[]) => {
    const totalCount = fileStore.length + newFiles.length;
    if (totalCount > MAX_FILE_COUNT) {
      showErrorToast("file_count", desktopMode);
      return;
    }

    setFileStore((prevFiles) => [...prevFiles, ...newFiles].slice(0, MAX_FILE_COUNT));
    toast.success(newFiles.length === 1 ? "1 file queued" : `${newFiles.length} files queued`, {
      duration: 1700,
    });
  };

  const handleMetadataRemoval = async () => {
    setProcessing(true);
    await new Promise((resolve) => setTimeout(resolve, 500));

    try {
      const cleanedFiles: File[] = [];
      let skippedLargeMedia = false;

      for (const file of fileStore) {
        let cleaned: File | null = null;
        const isMedia = file.type.startsWith("video/") || file.type.startsWith("audio/");
        const isLargeForWasm = file.size > LARGE_MEDIA_WASM_THRESHOLD_MB * 1024 * 1024;

        if (desktopMode && desktopBridge && isMedia && isLargeForWasm) {
          skippedLargeMedia = true;
          continue;
        }

        if (file.type === "image/jpeg" || file.type === "image/jpg") {
          cleaned = await stripJpegMetadata(file);
        } else if (file.type.startsWith("image/")) {
          cleaned = await stripImageMetadata(file);
        } else if (file.type === "application/pdf") {
          cleaned = await stripPdfMetadata(file);
        } else if (file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
          cleaned = await stripDocxMetadata(file);
        } else if (file.type.startsWith("video/")) {
          cleaned = await stripVideoMetadata(file);
        } else if (file.type.startsWith("audio/")) {
          cleaned = await stripAudioMetadata(file);
        } else {
          showErrorToast("unsupported_format", desktopMode);
          continue;
        }

        if (cleaned) {
          cleanedFiles.push(
            new File([cleaned], renameWithSuffix(file), {
              type: cleaned.type,
            })
          );
        }
      }

      if (skippedLargeMedia) {
        toast.warning("Large media files were skipped in browser mode.", {
          description: "Use Native large-file mode for media above 512MB. Native cleanup does not enforce an app file-size cap.",
          duration: 7000,
        });
      }

      if (cleanedFiles.length === 0) {
        toast.error("No cleaned files were created.");
        return;
      }

      if (cleanedFiles.length === 1) {
        const file = cleanedFiles[0];

        if (desktopMode && window.desktopBridge) {
          const saved = await saveBlobWithDesktopDialog(file, file.name);
          if (!saved) {
            toast.info("Save cancelled.");
            return;
          }
        } else {
          await triggerBrowserDownload(file, file.name);
        }
      } else {
        const zip = new JSZip();
        cleanedFiles.forEach((file) => zip.file(file.name, file));
        const zipBlob = await zip.generateAsync({ type: "blob" });

        if (desktopMode && window.desktopBridge) {
          const saved = await saveBlobWithDesktopDialog(zipBlob, "PrivMeta_cleaned.zip");
          if (!saved) {
            toast.info("Save cancelled.");
            return;
          }
        } else {
          await triggerBrowserDownload(zipBlob, "PrivMeta_cleaned.zip");
        }
      }

      toast.success(desktopMode ? "Cleaned files are ready." : "Download ready.");
    } catch (error) {
      console.error("Error during metadata removal:", error);
      showErrorToast("general", desktopMode);
    } finally {
      setProcessing(false);
    }
  };

  const handleNativeMetadataCleanup = async () => {
    if (!desktopBridge) {
      return;
    }

    if (nativePaths.length === 0) {
      toast.error("Select at least one media file first.");
      return;
    }

    if (!nativeOutputDir) {
      toast.error("Choose an output folder first.");
      return;
    }

    setNativeRunning(true);
    setNativeResult(null);
    setShowAllMetadataRowsByItem({});
    try {
      const result = await desktopBridge.cleanMetadataNative({
        inputPaths: nativePaths,
        outputDir: nativeOutputDir,
      });

      setNativeResult(result);
      if (result.stats.cleaned > 0 && result.stats.failed === 0) {
        toast.success(`Native clean complete. ${result.stats.cleaned} file(s) cleaned.`);
      } else {
        toast.warning(`Native clean finished. Cleaned: ${result.stats.cleaned}, Failed: ${result.stats.failed}, Skipped: ${result.stats.skipped}.`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Native metadata cleanup failed.");
    } finally {
      setNativeRunning(false);
    }
  };

  const renderNativeResult = (item: DesktopNativeMetadataItemResult, index: number) => {
    const statusColor =
      item.status === "cleaned" ? "text-emerald-600 dark:text-emerald-400" : item.status === "failed" ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400";
    const fileName = getBaseName(item.inputPath);
    const itemKey = `${item.inputPath}-${index}`;
    const comparisonRows = buildMetadataComparisonRows(item);
    const primaryRows =
      item.metadata?.after
        ? comparisonRows.filter((row) => row.status === "removed" || row.status === "changed")
        : comparisonRows;
    const showAllRows = showAllMetadataRowsByItem[itemKey] ?? false;
    const visibleRows = showAllRows || primaryRows.length === 0 ? comparisonRows : primaryRows;
    const hiddenRowCount = Math.max(comparisonRows.length - visibleRows.length, 0);
    const canToggleRows = comparisonRows.length > primaryRows.length;

    return (
      <details key={itemKey} className="rounded-2xl border border-black/10 bg-background/70 p-3 dark:border-white/10">
        <summary className="flex cursor-pointer items-center justify-between gap-2">
          <span className="truncate text-sm font-medium">{fileName}</span>
          <span className={`shrink-0 text-xs font-semibold ${statusColor}`}>{item.status.toUpperCase()}</span>
        </summary>
        <div className="mt-3 space-y-3 text-xs text-muted-foreground">
          <p className="rounded-md bg-black/5 px-2 py-1 dark:bg-white/5">{item.message}</p>
          {item.outputPath && <p>Output: {item.outputPath}</p>}
          {item.metadata && (
            <>
              <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                  <p className="text-[10px] uppercase tracking-wide">Before</p>
                  <p className="text-sm font-semibold text-foreground">{item.metadata.before.count}</p>
                </div>
                <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                  <p className="text-[10px] uppercase tracking-wide">After</p>
                  <p className="text-sm font-semibold text-foreground">{item.metadata.after?.count ?? "-"}</p>
                </div>
                <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                  <p className="text-[10px] uppercase tracking-wide">Removed</p>
                  <p className="text-sm font-semibold text-foreground">{item.metadata.removedKeys.length}</p>
                </div>
                <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                  <p className="text-[10px] uppercase tracking-wide">Changed</p>
                  <p className="text-sm font-semibold text-foreground">{item.metadata.changedKeys.length}</p>
                </div>
              </div>

              {comparisonRows.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-foreground">Metadata comparison</p>
                    {canToggleRows && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          setShowAllMetadataRowsByItem((current) => ({
                            ...current,
                            [itemKey]: !showAllRows,
                          }))
                        }
                      >
                        {showAllRows ? "Show changes only" : `Show all rows (${comparisonRows.length})`}
                      </Button>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {showAllRows
                      ? `Showing all ${comparisonRows.length} metadata row(s).`
                      : hiddenRowCount > 0
                        ? `Showing ${visibleRows.length} changed or removed row(s).`
                        : `Showing ${visibleRows.length} metadata row(s).`}
                  </p>
                  <div className="overflow-x-auto rounded-md border border-black/10 bg-black/[0.03] dark:border-white/10 dark:bg-white/[0.03]">
                    <table className="min-w-full table-fixed border-collapse text-left text-xs">
                      <thead className="bg-black/[0.04] text-[10px] uppercase tracking-wide text-muted-foreground dark:bg-white/[0.04]">
                        <tr>
                          <th className="w-48 px-3 py-2 font-semibold">Field</th>
                          <th className="w-[16rem] px-3 py-2 font-semibold">Before</th>
                          <th className="w-[16rem] px-3 py-2 font-semibold">After</th>
                          <th className="w-28 px-3 py-2 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleRows.map((row) => (
                          <tr key={row.key} className={`border-t border-black/10 align-top dark:border-white/10 ${metadataRowClassName[row.status]}`}>
                            <td className="px-3 py-2 font-medium text-foreground">{row.key}</td>
                            <td className="px-3 py-2 whitespace-pre-wrap break-all">{row.before ?? "—"}</td>
                            <td className="px-3 py-2 whitespace-pre-wrap break-all">{row.after ?? "—"}</td>
                            <td className="px-3 py-2">
                              <Badge variant="outline" className={metadataStatusBadgeClassName[row.status]}>
                                {metadataStatusLabel[row.status]}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No metadata fields were reported for this file.</p>
              )}
            </>
          )}
        </div>
      </details>
    );
  };

  return (
    <Card className="border-white/15 bg-background/80 shadow-xl backdrop-blur dark:border-white/10 dark:bg-white/5">
      <CardHeader className="gap-3">
        <div className="flex items-center gap-2 text-[var(--accent-primary)]">
          <WandSparkles className="size-5" />
          <span className="text-sm font-semibold uppercase tracking-[0.18em]">Metadata Cleaner</span>
        </div>
        <CardTitle className="text-2xl">Strip hidden file data without leaving the app</CardTitle>
        <CardDescription>
          Drop files, clean them locally, and save the result through the browser or the desktop wrapper.
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            <Dropzone
              loading={loading}
              processing={processing}
              fileStore={fileStore}
              onFilesAccepted={handleFilesAccepted}
              onFileRemove={(index) => setFileStore((prevFiles) => prevFiles.filter((_, fileIndex) => fileIndex !== index))}
              onError={(type) => showErrorToast(type, desktopMode)}
            />

            {loading ? (
              <div className="flex w-full flex-col gap-[var(--space-md)] sm:flex-row sm:justify-end">
                <Skeleton className="h-10 w-full sm:w-40" />
                <Skeleton className="h-10 w-full sm:w-32" />
              </div>
            ) : (
              <div className="flex w-full flex-col gap-[var(--space-md)] sm:flex-row sm:justify-end">
                <ClearAllButton fileStore={fileStore} setFileStore={setFileStore} processing={processing} />
                <Button disabled={fileStore.length === 0 || processing} onClick={handleMetadataRemoval}>
                  {processing && <Loader2 className="mr-2 animate-spin" />}
                  Remove metadata
                </Button>
              </div>
            )}
          </div>

          <aside className="space-y-4">
            <section className="rounded-3xl border border-black/5 bg-black/[0.03] p-5 dark:border-white/8 dark:bg-white/[0.04]">
              <div className="mb-2 flex items-center gap-2">
                <ShieldCheck className="size-5 text-[var(--accent-primary)]" />
                <h3 className="font-semibold">Cleanup scope</h3>
              </div>
              <p className="text-sm text-muted-foreground">Images (EXIF), PDFs, DOCX properties, and media container tags. Browser cleanup stays capped at 5GB per file, while desktop native mode removes the app-enforced limit for supported media.</p>
            </section>

            {desktopMode && desktopBridge && (
              <section className="rounded-3xl border border-black/5 bg-black/[0.03] p-5 dark:border-white/8 dark:bg-white/[0.04]">
                <div className="mb-2 flex items-center gap-2">
                  <FolderOpen className="size-5 text-[var(--accent-primary)]" />
                  <h3 className="font-semibold">Native large-file mode (desktop)</h3>
                </div>
                <div className="space-y-3 text-sm text-muted-foreground">
                  <p>Use this for large media. Runs through native `ffmpeg` by file path with no app-enforced size cap.</p>

                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto w-full justify-between rounded-2xl px-4 py-3 text-left"
                    onClick={() => setShowNativeTools((current) => !current)}
                  >
                    <span className="flex flex-col items-start">
                      <span>Open native cleanup tools</span>
                      <span className="text-xs font-normal opacity-80">Keep the advanced desktop controls under one launcher button.</span>
                    </span>
                    <ChevronDown className={`size-4 shrink-0 transition-transform ${showNativeTools ? "rotate-180" : ""}`} />
                  </Button>

                  {showNativeTools && (
                    <div className="space-y-3">
                      <Input readOnly value={nativePaths.length > 0 ? `${nativePaths.length} file(s) selected` : ""} placeholder="No files selected" />

                      {nativePaths.length > 0 && (
                        <div className="rounded-xl border border-black/10 bg-black/[0.03] p-3 dark:border-white/10 dark:bg-white/[0.03]">
                          <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Selected media</p>
                          <ul className="max-h-28 space-y-1 overflow-auto text-xs">
                            {nativePaths.slice(0, 6).map((path) => (
                              <li key={path} className="truncate">
                                {getBaseName(path)}
                              </li>
                            ))}
                            {nativePaths.length > 6 && <li className="text-muted-foreground">+{nativePaths.length - 6} more</li>}
                          </ul>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={nativeRunning}
                          onClick={() =>
                            browseNativePaths(
                              {
                                type: "file",
                                multiple: true,
                                filters: [{ name: "Media files", extensions: NATIVE_MEDIA_FILTER_EXTENSIONS }],
                              },
                              (paths) => setNativePaths(paths)
                            )
                          }
                        >
                          Select media files
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={nativeRunning}
                          onClick={() =>
                            browseNativePaths(
                              {
                                type: "directory",
                              },
                              (paths) => setNativeOutputDir(paths[0] || "")
                            )
                          }
                        >
                          Select output folder
                        </Button>
                        {nativeOutputDir && (
                          <Button variant="ghost" size="sm" disabled={nativeRunning} onClick={() => void openDesktopPath(nativeOutputDir)}>
                            Open output
                          </Button>
                        )}
                      </div>

                      <Input readOnly value={nativeOutputDir} placeholder="Output folder" />

                      <Button disabled={nativeRunning || nativePaths.length === 0 || !nativeOutputDir} onClick={handleNativeMetadataCleanup}>
                        {nativeRunning && <Loader2 className="mr-2 animate-spin" />}
                        Run native cleanup
                      </Button>

                      {nativeResult && (
                        <div className="space-y-3">
                          <div className="grid grid-cols-3 gap-2 text-center">
                            <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                              <p className="text-[10px] uppercase tracking-wide">Cleaned</p>
                              <p className="text-sm font-semibold text-foreground">{nativeResult.stats.cleaned}</p>
                            </div>
                            <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                              <p className="text-[10px] uppercase tracking-wide">Failed</p>
                              <p className="text-sm font-semibold text-foreground">{nativeResult.stats.failed}</p>
                            </div>
                            <div className="rounded-md border border-black/10 bg-black/[0.03] p-2 dark:border-white/10 dark:bg-white/[0.03]">
                              <p className="text-[10px] uppercase tracking-wide">Skipped</p>
                              <p className="text-sm font-semibold text-foreground">{nativeResult.stats.skipped}</p>
                            </div>
                          </div>
                          <div className="max-h-80 space-y-2 overflow-auto pr-1">{nativeResult.results.map((item, index) => renderNativeResult(item, index))}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}
          </aside>
        </div>

        <DisableInternet loading={loading} desktopMode={desktopMode} />

        {!desktopMode && <ShareFunctions />}
      </CardContent>
    </Card>
  );
}
