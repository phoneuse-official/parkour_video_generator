"use client";

import { useEffect } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { ReleaseIntegrityBanner } from "@/components/layout/release-integrity-banner";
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
      <div className="h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 rounded-xl gradient-primary flex items-center justify-center animate-pulse">
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div className="text-sm text-muted-foreground">{t("Loading ParkourForge...")}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      <div
        className={cn(
          "min-h-screen pb-20 transition-all duration-300 motion-reduce:transition-none md:pb-0",
          sidebarCollapsed ? "md:ml-[64px]" : "md:ml-[220px]",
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
