"use client";

import { useAppStore } from "@/stores/app-store";
import { Bell, Search, Command } from "lucide-react";
import { useT } from "@/lib/i18n";

export function TopBar({ title, subtitle }: { title: string; subtitle?: string }) {
  const { setCommandPaletteOpen } = useAppStore();
  const t = useT();

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-border bg-background/80 backdrop-blur-xl flex items-center justify-between px-6 transition-all duration-300">
      <div>
        <h1 className="text-sm font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-[10px] text-muted-foreground">{subtitle}</p>}
      </div>
      <div className="flex items-center gap-2">
        <button onClick={() => setCommandPaletteOpen(true)} className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted/50 border border-border text-muted-foreground text-xs hover:text-foreground hover:border-border transition-all">
          <Search className="w-3 h-3" />
          <span className="hidden sm:inline">{t("Search...")}</span>
          <kbd className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-background text-[9px] font-mono text-muted-foreground/60 border border-border">
            <Command className="w-2 h-2" />K
          </kbd>
        </button>
        <button className="relative p-2 rounded-lg hover:bg-muted/50 transition-colors">
          <Bell className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-blue-500" />
        </button>
      </div>
    </header>
  );
}
