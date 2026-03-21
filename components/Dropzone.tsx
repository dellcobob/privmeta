"use client";

import React, { useCallback, useRef, useState } from "react";
import { File as FileIcon, X } from "lucide-react";
import { Button } from "./ui/button";
import { MAX_FILE_SIZE_BYTES, MAX_FILE_COUNT, ACCEPTED_FILE_TYPES } from "@/utils/constants";
import { getFileExtensions } from "@/utils/utils";
import { Skeleton } from "./ui/skeleton";

type DropzoneProps = {
  fileStore: File[];
  onFilesAccepted: (files: File[]) => void;
  onFileRemove: (index: number) => void;
  onError: (type: "unsupported_format" | "file_too_large" | "dropzone_error") => void;
  loading: boolean;
  processing: boolean;
};

const acceptedMimeTypes = Object.keys(ACCEPTED_FILE_TYPES);
const formatSizeMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export default function Dropzone({ fileStore, onFilesAccepted, onFileRemove, onError, loading, processing }: DropzoneProps) {
  const [highlight, setHighlight] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isAcceptedType = (file: File) => acceptedMimeTypes.includes(file.type);
  const isAcceptedSize = (file: File) => file.size <= MAX_FILE_SIZE_BYTES;

  const hasValidExtension = (file: File) => {
    const exts = ACCEPTED_FILE_TYPES[file.type] || [];
    return exts.some((ext) => file.name.toLowerCase().endsWith(ext));
  };

  const handleFiles = useCallback(
    (files: FileList | File[]) => {
      try {
        const fileArray = Array.from(files); // Normalize FileList or File[] to a true array
        const newFiles: File[] = [];

        for (const file of fileArray) {
          if (!isAcceptedType(file) || !hasValidExtension(file)) {
            onError("unsupported_format");
            return;
          }

          if (!isAcceptedSize(file)) {
            onError("file_too_large");
            return;
          }

          newFiles.push(file);
        }

        if (newFiles.length > 0) {
          onFilesAccepted(newFiles);
        }

        if (fileInputRef.current) fileInputRef.current.value = "";
      } catch (error) {
        console.error(error);
        onError("dropzone_error");
      }
    },
    [onError, onFilesAccepted]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      try {
        e.preventDefault();
        setHighlight(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          handleFiles(e.dataTransfer.files);
          e.dataTransfer.clearData();
        }
      } catch (error) {
        console.log(error);
        onError("dropzone_error");
      }
    },
    [onError, handleFiles]
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      try {
        if (e.target.files) handleFiles(e.target.files);
      } catch (error) {
        console.log(error);
        onError("dropzone_error");
      }
    },
    [onError, handleFiles]
  );

  return (
    <>
      {loading ? (
        <div className="w-full">
          <div className="relative flex min-h-96 w-full flex-col items-center justify-center gap-[var(--space-md)] rounded-xl border-[3px] border-dashed border-muted-foreground/50 p-[var(--space-2xl)]">
            <Skeleton className="h-16 w-16 rounded-md" />
            <Skeleton className="h-5 w-1/4" />
            <Skeleton className="h-4 w-1/6" />
            <Skeleton className="h-4 w-1/2" />
            <div className="absolute text-sm right-[var(--space-xl)] bottom-[var(--space-md)]">
              <Skeleton className="h-4 w-10" />
            </div>
          </div>
        </div>
      ) : (
        <div className="w-full" aria-label="File dropzone">
          <div
            className={`relative flex min-h-96 w-full flex-col items-center justify-center gap-[var(--space-lg)] rounded-xl border-[3px] border-dashed bg-muted/50 p-[var(--space-2xl)] transition-colors ${
              highlight ? "border-[var(--accent-primary)] bg-[var(--accent-secondary)]" : "border-muted-foreground/70"
            } ${processing ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
            onClick={() => {
              if (!processing && fileInputRef.current) {
                fileInputRef.current.click();
              }
            }}
            onDragOver={(e) => {
              if (!processing) {
                e.preventDefault();
                setHighlight(true);
              }
            }}
            onDragLeave={() => {
              if (!processing) setHighlight(false);
            }}
            onDrop={(e) => {
              if (!processing) handleDrop(e);
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={acceptedMimeTypes.join(",")}
              onChange={handleChange}
              className="hidden"
            />
            <FileIcon size={64} strokeWidth={2} />
            <div className="flex flex-col items-center text-lg">
              <p>Drag & drop files</p>
              <p>
                or <span className="text-[var(--accent-primary)] font-bold hover:underline">click to browse</span>
              </p>
            </div>
            <p className="text-sm text-muted-foreground text-center max-w-md">(Supported file types: {getFileExtensions()})</p>
            {fileStore.length > 0 && (
              <ul className="max-h-44 w-full max-w-2xl space-y-1 overflow-auto rounded-xl border border-black/10 bg-background/70 p-3 text-left text-sm dark:border-white/10">
                {fileStore.map((file, index) => (
                  <li key={index} className="grid grid-cols-[20px_minmax(0,1fr)_auto_auto] items-center gap-2 text-muted-foreground">
                    <FileIcon size={18} strokeWidth={2} />
                    <p className="truncate font-medium">{file.name}</p>
                    <span className="text-xs tabular-nums">{formatSizeMb(file.size)}</span>
                    <Button
                      onClick={(e) => {
                        e.stopPropagation();
                        onFileRemove(index);
                      }}
                      variant="ghost"
                      size="icon"
                      className="size-7"
                    >
                      <X className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="absolute text-sm text-muted-foreground right-[var(--space-xl)] bottom-[var(--space-md)]">
              {`${fileStore.length}/${MAX_FILE_COUNT}`}
            </p>
          </div>
        </div>
      )}
    </>
  );
}
