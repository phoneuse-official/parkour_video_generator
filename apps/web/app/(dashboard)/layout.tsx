"use client";

import { useEffect } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { createLocalDashboardBootstrap } from "@/lib/dashboardBootstrap";
import { LanguageProvider } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { sidebarCollapsed, isLoading, bootstrap } = useAppStore();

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
          <div className="text-sm text-muted-foreground">Loading ParkourForge...</div>
        </div>
      </div>
    );
  }

  return (
    <LanguageProvider>
      <div className="min-h-screen bg-background">
        <Sidebar />
        <main
          className={cn(
            "min-h-screen pb-20 transition-all duration-300 md:pb-0",
            sidebarCollapsed ? "md:ml-[64px]" : "md:ml-[220px]",
          )}
        >
          {children}
        </main>
      </div>
    </LanguageProvider>
  );
}
