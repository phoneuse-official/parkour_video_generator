"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";
import {
  Compass,
  CreditCard,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Gauge,
  Moon,
  PenTool,
  Plus,
  Settings,
  Sun,
  Zap,
} from "lucide-react";

const navItems = [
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

  return (
    <aside className={cn("fixed left-0 top-0 z-40 h-screen flex flex-col border-r border-border bg-card transition-all duration-300", sidebarCollapsed ? "w-[64px]" : "w-[220px]")}>
      {/* Logo */}
      <div className="flex items-center h-14 px-3 border-b border-border">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-600 to-sky-500 flex items-center justify-center flex-shrink-0 shadow-lg shadow-blue-500/20">
            <Zap className="w-4 h-4 text-white" />
          </div>
          {!sidebarCollapsed && (
            <span className="text-sm font-bold whitespace-nowrap text-foreground">
              ParkourForge
            </span>
          )}
        </div>
      </div>

      {/* Quick Create */}
      <div className={cn("px-2 pt-3 pb-1", sidebarCollapsed && "px-2")}>
        <Link href="/create" className={cn("flex items-center justify-center gap-2 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 transition-all", sidebarCollapsed ? "px-2" : "px-3")}>
          <Plus className="w-3.5 h-3.5" />
          {!sidebarCollapsed && "New Project"}
        </Link>
      </div>

      {/* Navigation */}
      <nav className="flex-1 py-2 px-2 space-y-0.5">
        {navItems.map((item) => {
          const isActive = pathname?.startsWith(item.href);
          return (
            <Link key={item.id} href={item.href} onClick={() => setActiveTab(item.id)} className={cn("flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-all duration-200 group relative", isActive ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" : "text-muted-foreground hover:text-foreground hover:bg-muted/50")}>
              {isActive && <div className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-r-full bg-blue-500" />}
              <item.icon className={cn("w-[18px] h-[18px] flex-shrink-0", isActive ? "text-blue-600 dark:text-blue-400" : "text-muted-foreground group-hover:text-foreground")} />
              {!sidebarCollapsed && (
                <div className="flex-1 min-w-0">
                  <span className="text-[13px] font-medium leading-tight block">{item.label}</span>
                  <span className={cn("text-[10px] leading-tight block truncate", isActive ? "text-blue-500/50" : "text-muted-foreground/60")}>{item.description}</span>
                </div>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Theme Toggle */}
      <div className={cn("px-2 pb-2", sidebarCollapsed && "px-1.5")}>
        <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className={cn("w-full flex items-center justify-center gap-2 py-2 rounded-lg border border-border text-muted-foreground text-xs font-medium hover:text-foreground hover:bg-muted/50 transition-all", sidebarCollapsed && "px-0")}>
          {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          {!sidebarCollapsed && (theme === "dark" ? "Light Mode" : "Dark Mode")}
        </button>
      </div>

      {/* Credits */}
      {user && (
        <div className={cn("px-2 pb-2", sidebarCollapsed && "px-1.5")}>
          <Link href="/settings" className={cn("block rounded-xl border border-border bg-muted/30 p-2.5 hover:border-blue-500/30 transition-all", sidebarCollapsed && "p-2")}>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-blue-500/10 flex items-center justify-center flex-shrink-0">
                <CreditCard className="w-3.5 h-3.5 text-blue-500" />
              </div>
              {!sidebarCollapsed && (
                <div className="flex-1 min-w-0">
                  <div className="text-[10px] text-muted-foreground">Credits</div>
                  <div className="text-xs font-bold">{user.credits.toLocaleString()}</div>
                </div>
              )}
            </div>
          </Link>
        </div>
      )}

      {/* User */}
      {user && (
        <div className={cn("px-2 pb-3", sidebarCollapsed && "px-1.5")}>
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-muted/50 transition-colors cursor-pointer">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-500 to-sky-500 flex items-center justify-center flex-shrink-0 text-[10px] font-bold text-white">
              {user.name?.[0] || "U"}
            </div>
            {!sidebarCollapsed && (
              <div className="flex-1 min-w-0">
                <div className="text-[12px] font-medium truncate">{user.name}</div>
                <div className="text-[10px] text-muted-foreground truncate">{user.tier}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Collapse Toggle */}
      <button onClick={() => setSidebarCollapsed(!sidebarCollapsed)} className="absolute -right-3 top-[72px] w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center hover:bg-muted transition-colors z-50">
        {sidebarCollapsed ? <ChevronRight className="w-3 h-3 text-muted-foreground" /> : <ChevronLeft className="w-3 h-3 text-muted-foreground" />}
      </button>
    </aside>
  );
}
