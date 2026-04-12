import { Film } from "lucide-react";
import VideoEnhancerWorkspace from "@/components/VideoEnhancerWorkspace";
import type { ToolDefinition } from "@/lib/tool-registry";

export const toolVideoEnhancer: ToolDefinition = {
  id: "video-enhance",
  name: "Video Enhancer",
  description: "Upscale and restore compressed video with AI.",
  icon: Film,
  component: VideoEnhancerWorkspace,
  desktopOnly: true,
  dependencies: [
    { runtimeKey: "realesrgan", label: "Real-ESRGAN", required: false },
    { runtimeKey: "video2x", label: "Video2X", required: false },
    { runtimeKey: "swinir", label: "SwinIR", required: false },
    { runtimeKey: "ffmpeg", label: "ffmpeg", required: false },
  ],
  order: 2,
  badge: "Beta",
};
