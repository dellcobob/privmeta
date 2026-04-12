import { ImageUp } from "lucide-react";
import ImageEnhancerWorkspace from "@/components/ImageEnhancerWorkspace";
import type { ToolDefinition } from "@/lib/tool-registry";

export const toolImageEnhancer: ToolDefinition = {
  id: "image-enhance",
  name: "Image Enhancer",
  description: "Upscale and restore images with AI.",
  icon: ImageUp,
  component: ImageEnhancerWorkspace,
  desktopOnly: true,
  dependencies: [
    { runtimeKey: "realesrgan", label: "Real-ESRGAN", required: false },
    { runtimeKey: "video2x", label: "Video2X", required: false },
    { runtimeKey: "swinir", label: "SwinIR", required: false },
  ],
  order: 3,
  badge: "Beta",
};
