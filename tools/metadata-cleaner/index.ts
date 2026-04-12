import { WandSparkles } from "lucide-react";
import MetadataWorkspace from "@/components/MetadataWorkspace";
import type { ToolDefinition } from "@/lib/tool-registry";

export const toolMetadataCleaner: ToolDefinition = {
  id: "metadata",
  name: "Metadata Cleaner",
  description: "Strip EXIF, PDF, DOCX, audio, and video metadata locally.",
  icon: WandSparkles,
  component: MetadataWorkspace,
  desktopOnly: false,
  dependencies: [
    { runtimeKey: "ffmpeg", label: "ffmpeg", required: false },
  ],
  order: 0,
};
