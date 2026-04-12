import { Clapperboard } from "lucide-react";
import VideoHealerWorkspace from "@/components/VideoHealerWorkspace";
import type { ToolDefinition } from "@/lib/tool-registry";

export const toolVideoHealer: ToolDefinition = {
  id: "repair",
  name: "Video Healer",
  description: "Run ffmpeg and reference-based recovery against damaged files.",
  icon: Clapperboard,
  component: VideoHealerWorkspace,
  desktopOnly: true,
  dependencies: [
    { runtimeKey: "python", label: "Python 3.10+", required: true },
    { runtimeKey: "ffmpeg", label: "ffmpeg", required: true },
    { runtimeKey: "ffprobe", label: "ffprobe", required: true },
  ],
  order: 1,
};
