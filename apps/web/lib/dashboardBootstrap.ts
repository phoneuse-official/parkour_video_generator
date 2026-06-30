import type { BootstrapData } from "@/types";

export function createLocalDashboardBootstrap(): BootstrapData {
  return {
    user: {
      id: "local-operator",
      name: "Creator",
      email: "creator@parkourforge.local",
      tier: "CREATOR",
      provider: "local",
      billingStatus: "ACTIVE",
      planName: "Local Studio",
      renewalLabel: "Single-machine v1",
    },
    jobs: [],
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
    subtitlePositions: ["safe", "bottom", "center", "none"],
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
    folders: [],
    completedTasks: [],
    hardAds: [],
  };
}
