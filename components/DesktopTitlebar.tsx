"use client";

import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Minus, Square, SquareStack, X } from "lucide-react";
import { useEffect, useState } from "react";

const isDesktopBuild = process.env.NEXT_PUBLIC_DESKTOP_BUILD === "1";

export default function DesktopTitlebar() {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktopBuild || !window.desktopBridge) {
      return;
    }

    let mounted = true;

    window.desktopBridge
      .getWindowState()
      .then((state) => {
        if (mounted) {
          setIsMaximized(state.isMaximized);
        }
      })
      .catch(() => {});

    const unsubscribe = window.desktopBridge.onWindowState((state) => {
      setIsMaximized(state.isMaximized);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  if (!isDesktopBuild) {
    return null;
  }

  return (
    <header
      className="desktop-drag sticky top-0 z-[60] flex h-[var(--desktop-titlebar-height)] items-center justify-between border-b border-white/10 bg-[#0b1017]/90 px-3 text-white backdrop-blur-xl"
    >
      <div className="flex items-center gap-3">
        <div className="size-2 rounded-full bg-[#5896f3]" />
        <div className="text-sm font-semibold tracking-[0.18em] uppercase text-white/85">PrivMeta Desktop</div>
      </div>

      <div className="desktop-no-drag flex items-center gap-1">
        <ThemeToggle />
        <Button
          variant="ghost"
          size="icon"
          className="text-white/80 hover:bg-white/10 hover:text-white"
          onClick={() => window.desktopBridge?.minimizeWindow()}
        >
          <Minus className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="text-white/80 hover:bg-white/10 hover:text-white"
          onClick={() => window.desktopBridge?.toggleMaximizeWindow()}
        >
          {isMaximized ? <SquareStack className="size-4" /> : <Square className="size-4" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="text-white/80 hover:bg-[#e52828] hover:text-white"
          onClick={() => window.desktopBridge?.closeWindow()}
        >
          <X className="size-4" />
        </Button>
      </div>
    </header>
  );
}
