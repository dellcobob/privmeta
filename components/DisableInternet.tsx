import { Skeleton } from "./ui/skeleton";
import { Sparkles } from "lucide-react";

const DisableInternet = ({ loading, desktopMode = false }: { loading: boolean; desktopMode?: boolean }) => {
  return (
    <>
      {loading ? (
        <div className="w-full rounded-3xl border border-black/10 bg-black/[0.03] p-5 dark:border-white/10 dark:bg-white/[0.03]">
          <div className="flex items-center gap-3">
            <Skeleton className="h-8 w-8 rounded-full" />
            <Skeleton className="h-5 w-1/2" />
          </div>
          <div className="mt-3 flex flex-col gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        </div>
      ) : (
        <div className="w-full rounded-3xl border border-black/10 bg-black/[0.03] p-5 dark:border-white/10 dark:bg-white/[0.03]">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-[var(--accent-secondary)] p-2 dark:bg-[#0f1a2d]">
              <Sparkles size={20} strokeWidth={1.6} className="text-[var(--accent-primary)]" />
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold">{desktopMode ? "Desktop mode is active" : "You can stay offline"}</h3>
              <p className="text-sm md:text-base text-muted-foreground">
                {desktopMode
                  ? "Metadata cleaning stays local, and the desktop wrapper saves through native dialogs instead of a server round-trip."
                  : "You can disable your internet connection. All files are processed in-browser and never leave your device."}
              </p>
            </div>
          </div>
          <div className="mt-4">
            <p className="text-sm md:text-base text-muted-foreground">
              {desktopMode ? "Native helpers only read local paths and write local outputs." : "No upload queue, no external file transfer, no server-side processing."}
            </p>
          </div>
        </div>
      )}
    </>
  );
};

export default DisableInternet;
