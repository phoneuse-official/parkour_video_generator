"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { LanguageToggle } from "@/components/layout/language-toggle";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";
import {
  Compass,
  ChevronLeft,
  ChevronRight,
  CircleGauge,
  FolderOpen,
  Gauge,
  LogOut,
  Moon,
  PenTool,
  Plus,
  Settings,
  Sun,
  Zap,
} from "lucide-react";

const navItems = [
  {
    id: "command-center" as const,
    label: "Dashboard",
    icon: CircleGauge,
    href: "/command-center",
    description: "Readiness",
  },
  {
    id: "create" as const,
    label: "Create",
    icon: PenTool,
    href: "/create",
    description: "Script or remix",
  },
  {
    id: "discovery" as const,
    label: "Ideas",
    icon: Compass,
    href: "/discovery",
    description: "Source angles",
  },
  {
    id: "production" as const,
    label: "Production",
    icon: Gauge,
    href: "/production",
    description: "Daily100",
  },
  {
    id: "projects" as const,
    label: "Library",
    icon: FolderOpen,
    href: "/projects",
    description: "Review and export",
  },
  {
    id: "settings" as const,
    label: "Settings",
    icon: Settings,
    href: "/settings",
    description: "Diagnostics",
  },
];

export function Sidebar() {
  const { user, sidebarCollapsed, setSidebarCollapsed, setActiveTab } = useAppStore();
  const pathname = usePathname();
  const { theme, setTheme } = useTheme();
  const t = useT();
  const [authenticationRequired, setAuthenticationRequired] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/auth/session", { cache: "no-store" })
      .then(async (response) => response.ok
        ? response.json() as Promise<{ authenticationRequired?: unknown }>
        : null)
      .then((payload) => {
        if (active) setAuthenticationRequired(payload?.authenticationRequired === true);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.assign("/login");
  };

  return (
    <aside className={cn("fixed bottom-0 left-0 z-40 flex h-16 w-full border-t border-white/[0.07] bg-[#0D1117]/96 backdrop-blur transition-all duration-300 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F9FAFB]/96 md:top-0 md:h-screen md:w-[64px] md:flex-col md:border-r md:border-t-0", sidebarCollapsed ? "md:w-[64px]" : "md:w-[220px]")}>
      {/* Logo */}
      <div className="hidden h-14 items-center border-b border-border px-3 md:flex">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[10px] bg-[#6375F5] text-white [.light_&]:bg-[#4B5FDD]">
            <Zap className="h-4 w-4" />
          </div>
          {!sidebarCollapsed && (
            <span className="hidden text-sm font-bold whitespace-nowrap text-foreground md:inline">
              ParkourForge
            </span>
          )}
        </div>
      </div>

      {/* Quick Create */}
      <div className={cn("hidden px-2 pb-1 pt-3 md:block", sidebarCollapsed && "px-2")}>
        <Link href="/create" className={cn("flex items-center justify-center gap-2 rounded-[10px] bg-[#6375F5] py-2 text-xs font-semibold text-white transition-all hover:bg-[#7383F7] [.light_&]:bg-[#4B5FDD] [.light_&]:hover:bg-[#4053CC]", sidebarCollapsed ? "px-2" : "px-3")}>
          <Plus className="w-3.5 h-3.5" />
          {!sidebarCollapsed && <span className="hidden md:inline">{t("New Project")}</span>}
        </Link>
      </div>

      {/* Navigation */}
      <nav className="grid flex-1 grid-cols-6 gap-1 px-2 py-1 md:block md:space-y-0.5 md:px-2 md:py-2">
        {navItems.map((item) => {
          const isActive =
            pathname?.startsWith(item.href) ||
            (item.id === "create" &&
              (pathname?.startsWith("/studio") ||
                pathname?.startsWith("/remix")));
          return (
            <Link key={item.id} href={item.href} onClick={() => setActiveTab(item.id)} className={cn("group relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-[10px] px-1 py-1.5 text-[11px] transition-all duration-200 md:flex-row md:items-center md:justify-start md:gap-2.5 md:px-2.5 md:py-2 md:text-xs", isActive ? "bg-[#6375F5]/10 text-[#F3F5F7] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#18212B]" : "text-[#707A87] hover:bg-white/[0.035] hover:text-[#C9D0D9] [.light_&]:text-[#7C8795] [.light_&]:hover:bg-[#EFF2F5] [.light_&]:hover:text-[#344054]")}>
              {isActive && <div className="absolute bottom-0 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-t-full bg-[#6375F5] md:bottom-auto md:left-0 md:top-1/2 md:h-4 md:w-[3px] md:translate-x-0 md:-translate-y-1/2 md:rounded-r-full" />}
              <item.icon className={cn("h-[18px] w-[18px] flex-shrink-0", isActive ? "text-[#8E9AFF] [.light_&]:text-[#4B5FDD]" : "text-[#707A87] group-hover:text-[#A4ADB8] [.light_&]:text-[#7C8795] [.light_&]:group-hover:text-[#4F5967]")} />
              <span className="max-w-full truncate font-medium leading-tight md:hidden">{t(item.label)}</span>
              {!sidebarCollapsed && (
                <div className="hidden flex-1 min-w-0 md:block">
                  <span className="text-[13px] font-medium leading-tight block">{t(item.label)}</span>
                  <span className={cn("text-[10px] leading-tight block truncate", isActive ? "text-zinc-400 [.light_&]:text-zinc-500" : "text-muted-foreground/60")}>{t(item.description)}</span>
                </div>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Language Toggle */}
      <div className={cn("hidden px-2 pb-1 md:block", sidebarCollapsed && "px-1.5")}>
        <LanguageToggle collapsed={sidebarCollapsed} />
      </div>

      {/* Theme Toggle */}
      <div className={cn("hidden px-2 pb-2 md:block", sidebarCollapsed && "px-1.5")}>
        <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className={cn("w-full flex items-center justify-center gap-2 py-2 rounded-lg border border-border text-muted-foreground text-xs font-medium hover:text-foreground hover:bg-muted/50 transition-all", sidebarCollapsed && "px-0")}>
          {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          {!sidebarCollapsed && <span className="hidden md:inline">{theme === "dark" ? t("Light Mode") : t("Dark Mode")}</span>}
        </button>
      </div>

      {/* User */}
      {user && (
        <div className={cn("hidden px-2 pb-3 md:block", sidebarCollapsed && "px-1.5")}>
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/50",
              sidebarCollapsed && "justify-center px-0",
            )}
            title={sidebarCollapsed ? `${user.name === "Creator" ? t("Creator") : user.name} · ${t(user.tier)}` : undefined}
          >
            <div className="w-7 h-7 shrink-0 rounded-full bg-gradient-to-br from-blue-500 to-sky-500 flex items-center justify-center text-[10px] font-bold text-white">
              {user.name?.[0] || "U"}
            </div>
            {!sidebarCollapsed && (
              <div className="hidden min-w-0 flex-1 overflow-hidden md:block">
                <div className="truncate text-[12px] font-medium leading-tight">
                  {user.name === "Creator" ? t("Creator") : user.name}
                </div>
                <div className="truncate text-[10px] leading-tight text-muted-foreground">{t(user.tier)}</div>
              </div>
            )}
            {authenticationRequired && (
              <button
                type="button"
                onClick={signOut}
                className={cn("rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground", sidebarCollapsed && "hidden")}
                title={t("Sign out")}
                aria-label={t("Sign out")}
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Collapse Toggle */}
      <button onClick={() => setSidebarCollapsed(!sidebarCollapsed)} className="absolute -right-3 top-[72px] hidden w-6 h-6 rounded-full bg-card border border-border md:flex items-center justify-center hover:bg-muted transition-colors z-50">
        {sidebarCollapsed ? <ChevronRight className="w-3 h-3 text-muted-foreground" /> : <ChevronLeft className="w-3 h-3 text-muted-foreground" />}
      </button>
    </aside>
  );
}
