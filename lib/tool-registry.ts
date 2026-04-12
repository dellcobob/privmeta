import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

export type ToolDependency = {
  runtimeKey: string;
  label: string;
  required: boolean;
};

export type ToolDefinition = {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  component: ComponentType<{ desktopMode?: boolean }>;
  desktopOnly: boolean;
  dependencies: ToolDependency[];
  order: number;
  badge?: string;
};

import { toolMetadataCleaner } from "@/tools/metadata-cleaner";
import { toolVideoHealer } from "@/tools/video-healer";
import { toolVideoEnhancer } from "@/tools/video-enhancer";
import { toolImageEnhancer } from "@/tools/image-enhancer";

export const tools: ToolDefinition[] = [
  toolMetadataCleaner,
  toolVideoHealer,
  toolVideoEnhancer,
  toolImageEnhancer,
].sort((a, b) => a.order - b.order);

export function getToolById(id: string): ToolDefinition | undefined {
  return tools.find((t) => t.id === id);
}
