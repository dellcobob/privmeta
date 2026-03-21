"use client";

import Hero from "@/components/Hero";
import MetadataWorkspace from "@/components/MetadataWorkspace";
import VideoHealerWorkspace from "@/components/VideoHealerWorkspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Clapperboard, ShieldCheck, WandSparkles } from "lucide-react";
import { useState } from "react";

export default function Home() {
  const isDesktopBuild = process.env.NEXT_PUBLIC_DESKTOP_BUILD === "1";
  const [activeTool, setActiveTool] = useState<"metadata" | "repair">("metadata");

  return (
    <div className="relative w-full overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(9,115,220,0.18),_transparent_38%),radial-gradient(circle_at_top_right,_rgba(43,186,138,0.16),_transparent_32%),linear-gradient(180deg,_transparent_0%,_rgba(11,16,23,0.04)_100%)] dark:bg-[radial-gradient(circle_at_top_left,_rgba(88,150,243,0.18),_transparent_38%),radial-gradient(circle_at_top_right,_rgba(80,170,255,0.12),_transparent_28%),linear-gradient(180deg,_rgba(6,10,16,0.9)_0%,_rgba(6,10,16,1)_100%)]" />
      <div className="relative flex w-full justify-center">
        <div className="flex w-full max-w-6xl flex-col gap-6 px-[var(--space-lg)] py-[var(--space-xl)] sm:px-[var(--space-xl)] sm:py-[var(--space-2xl)]">
          <Hero desktopMode={isDesktopBuild} />

          <Card className="border-white/15 bg-background/80 shadow-xl backdrop-blur dark:border-white/10 dark:bg-white/5">
            <CardContent className="grid gap-4 pt-6 lg:grid-cols-[1fr_auto] lg:items-center">
              <div className="flex flex-col gap-4 md:flex-row">
                <Button
                  className="h-auto flex-1 justify-start gap-3 rounded-2xl px-4 py-4 text-left"
                  variant={activeTool === "metadata" ? "default" : "outline"}
                  onClick={() => setActiveTool("metadata")}
                >
                  <WandSparkles className="size-5 shrink-0" />
                  <span className="flex flex-col items-start">
                    <span>Metadata Cleaner</span>
                    <span className="text-xs font-normal opacity-80">Strip EXIF, PDF, DOCX, audio, and video metadata locally.</span>
                  </span>
                </Button>
                <Button
                  className="h-auto flex-1 justify-start gap-3 rounded-2xl px-4 py-4 text-left"
                  variant={activeTool === "repair" ? "default" : "outline"}
                  disabled={!isDesktopBuild}
                  onClick={() => setActiveTool("repair")}
                >
                  <Clapperboard className="size-5 shrink-0" />
                  <span className="flex flex-col items-start">
                    <span className="flex items-center gap-2">
                      Video Healer
                      {!isDesktopBuild && <Badge variant="secondary">Desktop only</Badge>}
                    </span>
                    <span className="text-xs font-normal opacity-80">Run ffmpeg and reference-based recovery against damaged files.</span>
                  </span>
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="secondary" className="gap-2 rounded-full px-3 py-1 text-xs sm:text-sm">
                  <ShieldCheck className="size-4" />
                  Local-first workflow
                </Badge>
              </div>
            </CardContent>
          </Card>

          {activeTool === "metadata" ? <MetadataWorkspace desktopMode={isDesktopBuild} /> : <VideoHealerWorkspace />}
        </div>
      </div>
    </div>
  );
}
