"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  Archive,
  CheckCircle2,
  CircleDashed,
  Copy,
  ImageIcon,
  RefreshCw,
  Send,
  Sparkles,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type {
  AccountAvatarAsset,
  PublicationTask,
  PublishingAccount,
  PublishingCopyAsset,
} from "@/lib/publishingStore";

type Payload = {
  accounts: PublishingAccount[];
  avatarCharacters: Array<{
    id: string;
    companyId: string;
    kind: "peter" | "stewie";
    label: string;
    description: string;
    source: "company-pipeline" | "workflow-upload";
  }>;
  avatars: AccountAvatarAsset[];
  copyAssets: PublishingCopyAsset[];
  tasks: PublicationTask[];
  stats: {
    taskStatus: Record<string, number>;
    accountStatus: Record<string, number>;
    avatars: number;
    copyAssets: number;
  };
};

const EMPTY: Payload = {
  accounts: [],
  avatarCharacters: [],
  avatars: [],
  copyAssets: [],
  tasks: [],
  stats: { taskStatus: {}, accountStatus: {}, avatars: 0, copyAssets: 0 },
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
  const [avatarCharacterByAccount, setAvatarCharacterByAccount] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const response = await fetch("/api/publishing/control", { cache: "no-store" });
    const payload = await response.json() as Partial<Payload> & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
    setData({
      ...EMPTY,
      ...payload,
      accounts: Array.isArray(payload.accounts) ? payload.accounts : [],
      avatarCharacters: Array.isArray(payload.avatarCharacters) ? payload.avatarCharacters : [],
      avatars: Array.isArray(payload.avatars) ? payload.avatars : [],
      copyAssets: Array.isArray(payload.copyAssets) ? payload.copyAssets : [],
      tasks: Array.isArray(payload.tasks) ? payload.tasks : [],
      stats: { ...EMPTY.stats, ...payload.stats },
    });
  }, []);

  useEffect(() => {
    load().catch((error) => toast.error(error instanceof Error ? error.message : String(error))).finally(() => setLoading(false));
  }, [load]);

  const selectedTasks = useMemo(() => data.tasks.filter((task) => selected.has(task.id)), [data.tasks, selected]);
  const avatarByAccount = useMemo(() => {
    const map = new Map<string, AccountAvatarAsset>();
    for (const avatar of data.avatars) {
      if (avatar.status === "ready" && !map.has(avatar.accountId)) map.set(avatar.accountId, avatar);
    }
    return map;
  }, [data.avatars]);
  const copyByTask = useMemo(
    () => new Map(data.copyAssets.map((asset) => [asset.taskId, asset])),
    [data.copyAssets],
  );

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
      const taskIds = selectedTasks.map((task) => task.id);
      for (let index = 0; index < taskIds.length; index += 20) {
        const result = await action({ action: "generate-copy", taskIds: taskIds.slice(index, index + 20) });
        if (result.errors?.length) throw new Error(result.errors[0].error);
      }
      const result = await action({ action: "package", taskIds: selectedTasks.map((task) => task.id) });
      setSelected(new Set());
      window.location.assign(result.bundle.href as string);
    });
  }

  async function copyText(value: string) {
    await navigator.clipboard.writeText(value);
    toast.success(t("Copied publishing copy"));
  }

  const activeAccounts = data.stats.accountStatus.active ?? 0;
  const waiting = (data.stats.taskStatus.queued ?? 0) + (data.stats.taskStatus.packaged ?? 0) + (data.stats.taskStatus.posting ?? 0);
  const posted = data.stats.taskStatus.posted ?? 0;

  return (
    <section id="publishing" data-spatial-surface="glass" className="scroll-mt-4 rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-base font-semibold">{t("Publishing workspace")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Account assignments, avatars, captions, hashtags, and posting packages.")}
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

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {([
          { label: "Active accounts", value: activeAccounts, Icon: Users },
          { label: "Waiting to post", value: waiting, Icon: CircleDashed },
          { label: "Ready avatars", value: data.stats.avatars, Icon: ImageIcon },
          { label: "Publishing copy", value: data.stats.copyAssets, Icon: Sparkles },
          { label: "Posted", value: posted, Icon: CheckCircle2 },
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
            <h3 className="text-sm font-semibold">{t("Accounts")}</h3>
            <div className="mt-3 max-h-72 overflow-auto">
              {data.accounts.length > 0 ? (
                <table className="w-full text-left text-xs">
                  <thead className="text-muted-foreground"><tr><th className="pb-2">{t("Account")}</th><th>{t("Vertical")}</th><th>{t("Platform")}</th><th>{t("Avatar")}</th></tr></thead>
                  <tbody>
                    {data.accounts.map((account) => {
                      const avatar = avatarByAccount.get(account.id);
                      const characterOptions = data.avatarCharacters.filter((option) => option.companyId === account.companyId);
                      const configuredCharacterId = typeof account.metadata.avatarCharacterId === "string"
                        ? account.metadata.avatarCharacterId
                        : "";
                      const generatedCharacterId = typeof avatar?.metadata.characterReferenceId === "string"
                        ? avatar.metadata.characterReferenceId
                        : "";
                      const configuredKindValue = typeof account.metadata.avatarCharacter === "string"
                        ? account.metadata.avatarCharacter.toLowerCase()
                        : "";
                      const configuredKind = configuredKindValue === "peter" || configuredKindValue === "stewie"
                        ? configuredKindValue
                        : undefined;
                      const configuredKindCharacter = characterOptions.find((option) => option.kind === configuredKind);
                      const unresolvedCharacterId = configuredCharacterId
                        ? `unavailable-id:${configuredCharacterId}`
                        : configuredKind && !configuredKindCharacter
                          ? `unavailable-kind:${configuredKind}`
                          : configuredKindValue && configuredKindValue !== "auto" && !configuredKind
                            ? `invalid-kind:${configuredKindValue}`
                            : "";
                      const preferredCharacterId = avatarCharacterByAccount[account.id]
                        ?? (configuredCharacterId
                          ? characterOptions.some((option) => option.id === configuredCharacterId)
                            ? configuredCharacterId
                            : unresolvedCharacterId
                          : configuredKind
                            ? configuredKindCharacter?.id ?? unresolvedCharacterId
                            : configuredKindValue && configuredKindValue !== "auto"
                              ? unresolvedCharacterId
                              : characterOptions.some((option) => option.id === generatedCharacterId)
                                ? generatedCharacterId
                                : characterOptions[0]?.id ?? "");
                      const preferredCharacter = characterOptions.find((option) => option.id === preferredCharacterId);
                      const unresolvedCharacterLabel = configuredCharacterId
                        ? t("Unavailable character: {id}", { id: configuredCharacterId })
                        : configuredKind
                          ? t("No approved {character}", { character: configuredKind === "peter" ? "Peter" : "Stewie" })
                          : t("Invalid avatar character: {character}", { character: configuredKindValue });
                      return (
                        <tr key={account.id} className="border-t border-border">
                          <td className="py-2 pr-2"><div className="font-semibold">{account.handle}</div><div className="text-muted-foreground">{account.companyId} · {account.deviceLabel || t("No device")}</div></td>
                          <td className="max-w-28 truncate pr-2" title={account.vertical}>{account.vertical || "-"}</td>
                          <td className="pr-2">{account.platform}</td>
                          <td>
                            <div className="flex min-w-48 items-center justify-end gap-2">
                              {avatar ? (
                                <Image src={avatar.href} alt="" width={36} height={36} unoptimized className="h-9 w-9 rounded-full border border-border object-cover" />
                              ) : (
                                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-border"><ImageIcon className="h-4 w-4" /></span>
                              )}
                              <select
                                value={preferredCharacterId}
                                disabled={characterOptions.length === 0 || busy === `avatar:${account.id}`}
                                onChange={(event) => setAvatarCharacterByAccount((current) => ({
                                  ...current,
                                  [account.id]: event.target.value,
                                }))}
                                title={characterOptions.length > 0 ? t("Approved character") : t("No approved character")}
                                aria-label={t("Approved character")}
                                className="h-8 max-w-32 rounded-lg border border-border bg-transparent px-2 text-[11px] disabled:opacity-50"
                              >
                                {characterOptions.length === 0 ? (
                                  <option value="">{t("No approved character")}</option>
                                ) : (
                                  <>
                                    {!preferredCharacter && preferredCharacterId && (
                                      <option value={preferredCharacterId}>{unresolvedCharacterLabel}</option>
                                    )}
                                    {characterOptions.map((option) => (
                                      <option key={option.id} value={option.id}>{option.label}</option>
                                    ))}
                                  </>
                                )}
                              </select>
                              <button
                                type="button"
                                disabled={busy === `avatar:${account.id}` || !preferredCharacter}
                                onClick={() => void run(`avatar:${account.id}`, async () => {
                                  await action({
                                    action: "generate-avatar",
                                    accountId: account.id,
                                    characterKind: preferredCharacter?.kind,
                                    characterReferenceId: preferredCharacter?.id,
                                  });
                                  toast.success(t("Avatar generated"));
                                })}
                                title={t(avatar ? "Regenerate avatar" : "Generate avatar")}
                                aria-label={t(avatar ? "Regenerate avatar" : "Generate avatar")}
                                data-spatial-control data-spatial-button="glass"
                                className="inline-flex h-8 w-8 items-center justify-center disabled:opacity-50"
                              >
                                <Sparkles className={cn("h-3.5 w-3.5", busy === `avatar:${account.id}` && "animate-pulse")} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : <div className="text-sm text-muted-foreground">{t("No publishing accounts.")}</div>}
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
                disabled={selectedTasks.length === 0 || busy === "generate-copy"}
                onClick={() => void run("generate-copy", async () => {
                  const taskIds = selectedTasks.map((task) => task.id);
                  let generated = 0;
                  for (let index = 0; index < taskIds.length; index += 20) {
                    const result = await action({ action: "generate-copy", taskIds: taskIds.slice(index, index + 20) });
                    if (result.errors?.length) throw new Error(result.errors[0].error);
                    generated += result.generated?.length ?? 0;
                  }
                  toast.success(t("Generated {count} publishing copy assets", { count: generated }));
                })}
                data-spatial-control data-spatial-button="glass"
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t("Generate copy ({count})", { count: selectedTasks.length })}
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
            {data.tasks.length > 0 ? data.tasks.map((task) => {
              const copyAsset = copyByTask.get(task.id);
              return (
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
                    {copyAsset && (
                      <pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap rounded-[10px] border border-border bg-background/50 p-2 text-[11px] leading-relaxed text-muted-foreground">
                        {copyAsset.fullText}
                      </pre>
                    )}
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
                    {copyAsset ? (
                      <button
                        type="button"
                        title={t("Copy caption and hashtags")}
                        aria-label={t("Copy caption and hashtags")}
                        data-spatial-control data-spatial-button="glass"
                        onClick={() => void copyText(copyAsset.fullText)}
                        className="inline-flex h-7 w-7 items-center justify-center"
                      ><Copy className="h-3.5 w-3.5" /></button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy === `copy:${task.id}`}
                        title={t("Generate caption and hashtags")}
                        aria-label={t("Generate caption and hashtags")}
                        data-spatial-control data-spatial-button="glass"
                        onClick={() => void run(`copy:${task.id}`, async () => {
                          await action({ action: "generate-copy", taskId: task.id });
                          toast.success(t("Publishing copy generated"));
                        })}
                        className="inline-flex h-7 w-7 items-center justify-center disabled:opacity-50"
                      ><Sparkles className={cn("h-3.5 w-3.5", busy === `copy:${task.id}` && "animate-pulse")} /></button>
                    )}
                    {task.status === "packaged" && (
                      <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void updateTask(task, "posting")} className="px-2 py-1 text-xs">{t("Posting")}</button>
                    )}
                    {(task.status === "packaged" || task.status === "posting") && (
                      <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void updateTask(task, "posted")} className="border-green-500/30 px-2 py-1 text-xs text-green-300 [.light_&]:text-[#167A53]">{t("Posted")}</button>
                    )}
                  </div>
                </div>
              </div>
              );
            }) : <div data-spatial-inset className="rounded-[14px] border border-dashed border-border p-5 text-sm text-muted-foreground">{t("No posting tasks.")}</div>}
          </div>
        </div>
      </div>
      {loading && <div className="mt-3 text-xs text-muted-foreground">{t("Loading...")}</div>}
    </section>
  );
}
