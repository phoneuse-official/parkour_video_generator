"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  CheckCircle2,
  CircleDashed,
  RefreshCw,
  Send,
  Upload,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { PublicationTask, PublishingAccount } from "@/lib/publishingStore";
import type { PerformanceFeedback } from "@/lib/discovery/performanceFeedback";

type Payload = {
  accounts: PublishingAccount[];
  tasks: PublicationTask[];
  stats: {
    taskStatus: Record<string, number>;
    accountStatus: Record<string, number>;
    snapshots: number;
  };
  feedback: PerformanceFeedback;
};

const EMPTY: Payload = {
  accounts: [],
  tasks: [],
  stats: { taskStatus: {}, accountStatus: {}, snapshots: 0 },
  feedback: { version: 1, generatedAt: new Date(0).toISOString(), snapshotCount: 0, companies: {} },
};

async function action(body: Record<string, unknown>) {
  const response = await fetch("/api/publishing/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

export function PublishingConsole() {
  const t = useT();
  const [data, setData] = useState<Payload>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [postedUrls, setPostedUrls] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const response = await fetch("/api/publishing/control", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
    setData(payload as Payload);
  }, []);

  useEffect(() => {
    load().catch((error) => toast.error(error instanceof Error ? error.message : String(error))).finally(() => setLoading(false));
  }, [load]);

  const selectedTasks = useMemo(() => data.tasks.filter((task) => selected.has(task.id)), [data.tasks, selected]);

  async function run(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    try {
      await fn();
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy("");
    }
  }

  async function importFile(file: File | undefined, kind: "import-accounts" | "import-metrics") {
    if (!file) return;
    await run(kind, async () => {
      const result = await action({ action: kind, csv: await file.text() });
      const count = kind === "import-accounts" ? result.imported : result.imported?.length;
      toast.success(t("Imported {count} rows", { count: Number(count ?? 0) }));
    });
  }

  async function updateTask(task: PublicationTask, status: PublicationTask["status"]) {
    await run(task.id, async () => {
      await action({
        action: "update-task",
        taskId: task.id,
        status,
        postedUrl: status === "posted" ? postedUrls[task.id] ?? task.postedUrl ?? "" : undefined,
      });
    });
  }

  async function packageSelected() {
    await run("package", async () => {
      const result = await action({ action: "package", taskIds: selectedTasks.map((task) => task.id) });
      setSelected(new Set());
      window.location.assign(result.bundle.href as string);
    });
  }

  const activeAccounts = data.stats.accountStatus.active ?? 0;
  const waiting = (data.stats.taskStatus.queued ?? 0) + (data.stats.taskStatus.packaged ?? 0) + (data.stats.taskStatus.posting ?? 0);
  const posted = data.stats.taskStatus.posted ?? 0;

  return (
    <section id="publishing" data-spatial-surface="glass" className="scroll-mt-4 rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-base font-semibold">{t("Publishing and feedback")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Account assignments, posting packages, publish status, and performance feedback.")}
          </p>
        </div>
        <button
          type="button"
          title={t("Refresh")}
          aria-label={t("Refresh")}
          onClick={() => void run("refresh", load)}
          data-spatial-control data-spatial-button="glass"
          className="inline-flex h-9 w-9 items-center justify-center"
        >
          <RefreshCw className={cn("h-4 w-4", busy === "refresh" && "animate-spin")} />
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {([
          { label: "Active accounts", value: activeAccounts, Icon: Users },
          { label: "Waiting to post", value: waiting, Icon: CircleDashed },
          { label: "Posted", value: posted, Icon: CheckCircle2 },
          { label: "Metric snapshots", value: data.stats.snapshots, Icon: Send },
        ] satisfies Array<{ label: string; value: number; Icon: typeof Users }>).map(({ label, value, Icon }) => (
          <div key={label} data-spatial-surface="content" className="rounded-[14px] border border-border p-3.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t(label)}</span>
              <Icon className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />
            </div>
            <div className="mt-2 text-2xl font-semibold">{String(value)}</div>
          </div>
        ))}
      </div>

      <div className="mt-5 grid gap-4 xl:grid-cols-[0.9fr_1.4fr]">
        <div className="grid content-start gap-4">
          <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{t("Accounts")}</h3>
              <div className="flex items-center gap-2">
                <a href="/api/publishing/control?template=accounts" className="text-xs font-medium text-[#9FACFF] hover:text-[#C0C8FF] [.light_&]:text-[#4E63C6]">
                  {t("CSV template")}
                </a>
                <label data-spatial-control data-spatial-button="glass" className="inline-flex cursor-pointer items-center gap-2 px-3 py-2 text-xs font-medium">
                  <Upload className="h-3.5 w-3.5" />
                  {t("Import")}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void importFile(event.target.files?.[0], "import-accounts")} />
                </label>
              </div>
            </div>
            <div className="mt-3 max-h-72 overflow-auto">
              {data.accounts.length > 0 ? (
                <table className="w-full text-left text-xs">
                  <thead className="text-muted-foreground"><tr><th className="pb-2">{t("Account")}</th><th>{t("Platform")}</th><th>{t("Device")}</th><th>{t("Limit")}</th></tr></thead>
                  <tbody>
                    {data.accounts.map((account) => (
                      <tr key={account.id} className="border-t border-border">
                        <td className="py-2 pr-2"><div className="font-semibold">{account.handle}</div><div className="text-muted-foreground">{account.companyId}</div></td>
                        <td className="pr-2">{account.platform}</td>
                        <td className="pr-2">{account.deviceLabel || "-"}</td>
                        <td>{account.dailyLimit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <div className="text-sm text-muted-foreground">{t("No publishing accounts.")}</div>}
            </div>
          </div>

          <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{t("Performance data")}</h3>
              <div className="flex items-center gap-2">
                <a href="/api/publishing/control?template=metrics" className="text-xs font-medium text-[#9FACFF] hover:text-[#C0C8FF] [.light_&]:text-[#4E63C6]">
                  {t("CSV template")}
                </a>
                <label data-spatial-control data-spatial-button="glass" className="inline-flex cursor-pointer items-center gap-2 px-3 py-2 text-xs font-medium">
                  <Upload className="h-3.5 w-3.5" />
                  {t("Import")}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void importFile(event.target.files?.[0], "import-metrics")} />
                </label>
              </div>
            </div>
            <div className="mt-3 grid gap-2">
              {Object.entries(data.feedback.companies).map(([companyId, feedback]) => (
                <div key={companyId} data-spatial-inset className="rounded-[12px] border border-border p-3 text-xs">
                  <div className="flex items-center justify-between"><span className="font-semibold">{companyId}</span><span className="text-muted-foreground">{feedback.sampleCount} {t("samples")}</span></div>
                  <div className="mt-2 line-clamp-2 text-muted-foreground">{feedback.winningTerms.join(" · ") || t("No learned terms yet")}</div>
                </div>
              ))}
              {Object.keys(data.feedback.companies).length === 0 && <div className="text-sm text-muted-foreground">{t("No performance feedback yet.")}</div>}
            </div>
          </div>
        </div>

        <div data-spatial-surface="content" className="rounded-[16px] border border-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("Posting queue")}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy === "enqueue" || activeAccounts === 0}
                onClick={() => void run("enqueue", async () => {
                  const result = await action({ action: "enqueue", limit: 200 });
                  toast.success(t("Assigned {count} posting tasks", { count: result.enqueued?.length ?? 0 }));
                })}
                data-spatial-primary
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {t("Assign QA-pass videos")}
              </button>
              <button
                type="button"
                disabled={selectedTasks.length === 0 || busy === "package"}
                onClick={() => void packageSelected()}
                data-spatial-control data-spatial-button="glass"
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium disabled:opacity-50"
              >
                <Archive className="h-3.5 w-3.5" />
                {t("Package selected ({count})", { count: selectedTasks.length })}
              </button>
            </div>
          </div>
          <div className="mt-3 grid max-h-[640px] gap-2 overflow-auto">
            {data.tasks.length > 0 ? data.tasks.map((task) => (
              <div key={task.id} data-spatial-inset className="rounded-[14px] border border-border p-3">
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(task.id)}
                    onChange={() => setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(task.id)) next.delete(task.id); else next.add(task.id);
                      return next;
                    })}
                    className="mt-1 h-4 w-4"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold">{task.artifact?.title ?? task.artifactId}</span>
                      <span className="rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-[10px] font-medium">{t(task.status)}</span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">{task.platform} · {task.account?.handle ?? task.accountId} · {task.account?.deviceLabel || t("No device")}</div>
                    {(task.status === "packaged" || task.status === "posting") && (
                      <input
                        value={postedUrls[task.id] ?? task.postedUrl ?? ""}
                        onChange={(event) => setPostedUrls((current) => ({ ...current, [task.id]: event.target.value }))}
                        placeholder={t("Published URL")}
                        className="mt-2 h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
                      />
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {task.status === "packaged" && (
                      <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void updateTask(task, "posting")} className="px-2 py-1 text-xs">{t("Posting")}</button>
                    )}
                    {(task.status === "packaged" || task.status === "posting") && (
                      <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void updateTask(task, "posted")} className="border-green-500/30 px-2 py-1 text-xs text-green-300 [.light_&]:text-[#167A53]">{t("Posted")}</button>
                    )}
                  </div>
                </div>
              </div>
            )) : <div data-spatial-inset className="rounded-[14px] border border-dashed border-border p-5 text-sm text-muted-foreground">{t("No posting tasks.")}</div>}
          </div>
        </div>
      </div>
      {loading && <div className="mt-3 text-xs text-muted-foreground">{t("Loading...")}</div>}
    </section>
  );
}
