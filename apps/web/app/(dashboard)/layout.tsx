"use client";

import { useEffect } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { ReleaseIntegrityBanner } from "@/components/layout/release-integrity-banner";
import { SpatialTheme } from "@/components/layout/spatial-theme";
import { createLocalDashboardBootstrap } from "@/lib/dashboardBootstrap";
import { LanguageProvider, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

function DashboardShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const { sidebarCollapsed, isLoading, bootstrap } = useAppStore();
  const t = useT();

  useEffect(() => {
    bootstrap(createLocalDashboardBootstrap());
  }, [bootstrap]);

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#080A0E] [.light_&]:bg-[#F4F5F7]">
        <div className="flex flex-col items-center gap-4">
          <div className="flex h-12 w-12 animate-pulse items-center justify-center rounded-[16px] border border-white/[0.12] bg-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_16px_36px_rgba(0,0,0,0.2)] [.light_&]:border-white [.light_&]:bg-white/70 [.light_&]:shadow-[inset_0_1px_0_white,0_16px_36px_rgba(62,72,94,0.1)]">
            <svg className="h-6 w-6 text-white [.light_&]:text-[#4057D0]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div className="text-sm text-muted-foreground">{t("Loading ParkourForge...")}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-spatial-shell
      className="relative isolate min-h-screen overflow-x-clip bg-[#080A0E] [.light_&]:bg-[#F4F5F7]"
    >
      <SpatialTheme />
      <Sidebar />
      <div
        className={cn(
          "relative z-10 min-h-screen pb-24 transition-all duration-300 motion-reduce:transition-none md:pb-0",
          sidebarCollapsed ? "md:ml-[80px]" : "md:ml-[236px]",
        )}
      >
        <ReleaseIntegrityBanner />
        {children}
      </div>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <LanguageProvider><DashboardShell>{children}</DashboardShell></LanguageProvider>;
}
