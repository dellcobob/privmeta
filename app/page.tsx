"use client";

import Hero from "@/components/Hero";
import MetadataWorkspace from "@/components/MetadataWorkspace";
import VideoHealerWorkspace from "@/components/VideoHealerWorkspace";
import { useState } from "react";

export default function Home() {
  const isDesktopBuild = process.env.NEXT_PUBLIC_DESKTOP_BUILD === "1";
  const [activeTool, setActiveTool] = useState<"metadata" | "repair">("metadata");

  return (
    <div className="relative w-full overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(9,115,220,0.18),_transparent_38%),radial-gradient(circle_at_top_right,_rgba(43,186,138,0.16),_transparent_32%),linear-gradient(180deg,_transparent_0%,_rgba(11,16,23,0.04)_100%)] dark:bg-[radial-gradient(circle_at_top_left,_rgba(88,150,243,0.18),_transparent_38%),radial-gradient(circle_at_top_right,_rgba(80,170,255,0.12),_transparent_28%),linear-gradient(180deg,_rgba(6,10,16,0.9)_0%,_rgba(6,10,16,1)_100%)]" />
      <div className="relative flex w-full justify-center">
        <div className="flex w-full max-w-6xl flex-col gap-6 px-[var(--space-lg)] py-[var(--space-xl)] sm:px-[var(--space-xl)] sm:py-[var(--space-2xl)]">
          <Hero desktopMode={isDesktopBuild} activeTool={activeTool} onToolChange={setActiveTool} />

          {activeTool === "metadata" ? <MetadataWorkspace desktopMode={isDesktopBuild} /> : <VideoHealerWorkspace />}
        </div>
      </div>
    </div>
  );
}
