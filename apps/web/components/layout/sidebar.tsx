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
    <aside
      data-spatial-surface="glass"
      className={cn(
        "fixed bottom-3 left-3 right-3 z-40 flex h-14 w-auto rounded-[22px] border border-white/[0.1] bg-[#0D1117]/72 backdrop-blur-2xl transition-all duration-300 motion-reduce:transition-none [.light_&]:border-white/80 [.light_&]:bg-white/70 md:bottom-3 md:right-auto md:top-3 md:h-auto md:w-[64px] md:flex-col md:rounded-[24px]",
        sidebarCollapsed ? "md:w-[64px]" : "md:w-[220px]",
      )}
    >
      {/* Logo */}
      <div className="hidden h-14 items-center border-b border-border px-3 md:flex">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[10px] bg-[#6375F5] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.24)] [.light_&]:bg-[#4B5FDD]">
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
        <Link data-spatial-primary href="/create" aria-label={t("New Project")} className={cn("flex min-h-11 items-center justify-center gap-2 rounded-[12px] bg-[#6375F5] py-2 text-xs font-semibold text-white transition-all hover:bg-[#7383F7] motion-reduce:transition-none [.light_&]:bg-[#4B5FDD] [.light_&]:hover:bg-[#4053CC]", sidebarCollapsed ? "px-2" : "px-3")}>
          <Plus className="w-3.5 h-3.5" />
          {!sidebarCollapsed && <span className="hidden md:inline">{t("New Project")}</span>}
        </Link>
      </div>

      {/* Navigation */}
      <nav className="grid flex-1 grid-cols-6 gap-0.5 px-1 py-1 md:block md:min-h-0 md:space-y-0.5 md:overflow-y-auto md:overscroll-contain md:px-2 md:py-2">
        {navItems.map((item) => {
          const isActive =
            pathname?.startsWith(item.href) ||
            (item.id === "create" &&
              (pathname?.startsWith("/studio") ||
                pathname?.startsWith("/remix")));
          return (
            <Link data-spatial-control key={item.id} href={item.href} aria-label={t(item.label)} aria-current={isActive ? "page" : undefined} onClick={() => setActiveTab(item.id)} className={cn("group relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-[12px] px-1 py-1.5 text-[11px] transition-all duration-200 motion-reduce:transition-none md:min-h-11 md:flex-row md:items-center md:justify-start md:gap-2.5 md:px-2.5 md:py-2 md:text-xs", isActive ? "bg-white/[0.09] text-[#F3F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_18px_rgba(0,0,0,0.12)] [.light_&]:bg-white/75 [.light_&]:text-[#18212B] [.light_&]:shadow-[inset_0_1px_0_white,0_6px_18px_rgba(74,88,118,0.1)]" : "text-[#8993A1] hover:bg-white/[0.045] hover:text-[#C9D0D9] [.light_&]:text-[#667085] [.light_&]:hover:bg-white/60 [.light_&]:hover:text-[#344054]")}>
              <item.icon className={cn("h-[18px] w-[18px] flex-shrink-0", isActive ? "text-[#8E9AFF] [.light_&]:text-[#4B5FDD]" : "text-[#8993A1] group-hover:text-[#A4ADB8] [.light_&]:text-[#667085] [.light_&]:group-hover:text-[#4F5967]")} />
              <span className="hidden max-w-full truncate font-medium leading-tight min-[360px]:block md:hidden">{t(item.label)}</span>
              {!sidebarCollapsed && (
                <div className="hidden flex-1 min-w-0 md:block">
                  <span className="text-[13px] font-medium leading-tight block">{t(item.label)}</span>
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
        <button data-spatial-control aria-label={theme === "dark" ? t("Light Mode") : t("Dark Mode")} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className={cn("flex min-h-11 w-full items-center justify-center gap-2 rounded-[12px] border border-white/[0.09] py-2 text-xs font-medium text-muted-foreground transition-all hover:bg-white/[0.05] hover:text-foreground [.light_&]:border-white/80 [.light_&]:hover:bg-white/70", sidebarCollapsed && "px-0")}>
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
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#7D8CFA] to-[#5366DC] text-[10px] font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]">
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
                data-spatial-control
                type="button"
                onClick={signOut}
                className={cn("grid h-9 w-9 place-items-center rounded-[10px] text-muted-foreground hover:bg-muted hover:text-foreground", sidebarCollapsed && "hidden")}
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
      <button
        data-spatial-control
        type="button"
        onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
        aria-expanded={!sidebarCollapsed}
        aria-label={t(sidebarCollapsed ? "Expand {title}" : "Collapse {title}", { title: t("Dashboard") })}
        className="absolute -right-[22px] top-[62px] z-50 hidden h-11 w-11 items-center justify-center rounded-full bg-transparent md:flex"
      >
        <span data-spatial-surface="glass" className="relative grid h-7 w-7 place-items-center rounded-full border border-white/[0.12] bg-[#11161D]/75 transition-colors hover:bg-white/[0.08] [.light_&]:border-white/90 [.light_&]:bg-white/75 [.light_&]:hover:bg-white">
          {sidebarCollapsed ? <ChevronRight className="h-3 w-3 text-muted-foreground" /> : <ChevronLeft className="h-3 w-3 text-muted-foreground" />}
        </span>
      </button>
    </aside>
  );
}
