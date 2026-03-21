import { Badge } from "./ui/badge";
import { Clapperboard, Lock, ShieldCheck, WandSparkles } from "lucide-react";

const Hero = ({ desktopMode = false }: { desktopMode?: boolean }) => {
  return (
    <div className="relative w-full overflow-hidden rounded-[28px] border border-white/15 bg-background/80 p-6 shadow-xl backdrop-blur md:p-8 dark:border-white/10 dark:bg-white/5">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(9,115,220,0.16),_transparent_36%),radial-gradient(circle_at_bottom_right,_rgba(11,16,23,0.08),_transparent_34%)] dark:bg-[radial-gradient(circle_at_top_left,_rgba(88,150,243,0.22),_transparent_34%),radial-gradient(circle_at_bottom_right,_rgba(80,170,255,0.14),_transparent_28%)]" />
      <div className="relative flex flex-col gap-5">
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary" className="rounded-full px-3 py-1 text-xs sm:text-sm">
            <ShieldCheck />
            Private by design
          </Badge>
          {desktopMode && (
            <Badge variant="secondary" className="rounded-full px-3 py-1 text-xs sm:text-sm">
              <Clapperboard />
              Desktop suite
            </Badge>
          )}
        </div>

        <div className="flex flex-col gap-3 md:max-w-4xl">
          <div className="flex items-start gap-3 sm:text-start">
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl md:text-5xl">
              {desktopMode ? "Clean metadata and repair video in one local workspace" : "Remove metadata privately"}
            </h1>
            <Lock size={26} strokeWidth={3} className="mt-1 hidden sm:inline" />
          </div>

          <p className="max-w-3xl text-sm text-muted-foreground sm:text-base">
            {desktopMode ? (
              <>
                One native shell for privacy cleanup, ffmpeg-based recovery, and reference-assisted repair. Files stay on-device.
              </>
            ) : (
              <>
                Clean hidden metadata from your files directly in your browser. No uploads, no tracking, open-source by default.
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Badge variant="secondary" className="text-xs sm:text-sm">
            <Lock />
            Private
          </Badge>
          <Badge variant="secondary" className="text-xs sm:text-sm">
            <WandSparkles />
            Metadata cleanup
          </Badge>
          {desktopMode ? (
            <Badge variant="secondary" className="text-xs sm:text-sm">
              <Clapperboard />
              Video repair
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-xs sm:text-sm">
              <ShieldCheck />
              Works offline
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
};

export default Hero;
