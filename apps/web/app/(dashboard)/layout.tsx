"use client";

import { useEffect } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { sidebarCollapsed, isLoading, bootstrap } = useAppStore();

  useEffect(() => {
    bootstrap({
      user: {
        id: "local-operator",
        name: "Creator",
        email: "creator@parkourforge.local",
        tier: "CREATOR",
        credits: 999,
        provider: "local",
        billingStatus: "ACTIVE",
        planName: "Local Studio",
        renewalLabel: "Single-machine v1",
      },
      jobs: [],
      transactions: [],
      characters: [
        {
          id: "stewie_clean",
          label: "Stewie",
          slot: "left",
          assetPath: "",
          previewUrl: "",
          voiceId: process.env.NEXT_PUBLIC_STEWIE_FISH_REFERENCE_ID || "",
          description: "Chaotic reactor",
        },
        {
          id: "peter_clean",
          label: "Peter",
          slot: "right",
          assetPath: "",
          previewUrl: "",
          voiceId: process.env.NEXT_PUBLIC_PETER_FISH_REFERENCE_ID || "",
          description: "Authority voice",
        },
      ],
      subtitleTemplates: [
        { id: "signal-yellow", label: "Signal Yellow", category: "static" },
        { id: "studio-white", label: "Studio White", category: "static" },
        { id: "arc-blue", label: "Arc Blue", category: "static" },
      ],
      subtitlePositions: ["bottom", "center", "none"],
      projectModes: [
        { id: "growth", label: "Growth" },
        { id: "ad", label: "Soft Ad" },
      ],
      videoStyles: [
        { id: "default", label: "Default" },
        { id: "fast", label: "Fast" },
        { id: "ai", label: "AI Enhanced" },
      ],
      scriptInputOptions: [
        { id: "topic", label: "Topic" },
        { id: "script", label: "Script" },
        { id: "reference", label: "Reference" },
      ],
      creditPacks: [
        { id: "pack_120", credits: 120, bonus: 0, price: "$29", priceValue: 29 },
        { id: "pack_360", credits: 360, bonus: 30, price: "$79", priceValue: 79, popular: true },
        { id: "pack_1200", credits: 1200, bonus: 180, price: "$199", priceValue: 199 },
      ],
      folders: [],
      completedTasks: [],
    });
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
    <div className="min-h-screen bg-background">
      <Sidebar />
      <main
        className={cn(
          "transition-all duration-300 min-h-screen",
          sidebarCollapsed ? "ml-[64px]" : "ml-[220px]",
        )}
      >
        {children}
      </main>
    </div>
  );
}
