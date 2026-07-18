"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Hash,
  ImageIcon,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { useLanguage, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type CompanyOption = {
  id: string;
  name: string;
};

type CharacterReference = {
  id: string;
  companyId: string;
  kind: "peter" | "stewie";
  label: string;
  description: string;
  source: "company-pipeline" | "workflow-upload" | string;
  previewHref?: string;
};

type PublishingProfile = {
  profileKey: string;
  companyId: string;
  profileLabel: string;
  platform: Platform;
  vertical: string;
  language: string;
  createdAt?: string;
  updatedAt?: string;
};

type AvatarAsset = {
  id: string;
  companyId?: string;
  profileKey?: string;
  profileLabel?: string;
  provider?: string;
  model?: string;
  createdAt?: string;
  downloadHref?: string;
  href?: string;
  imageDataUrl?: string;
  metadata?: Record<string, unknown>;
};

type CopyAsset = {
  id: string;
  companyId?: string;
  profileKey?: string;
  profileLabel?: string;
  platform?: string;
  vertical?: string;
  language?: string;
  captionBody?: string;
  hashtags?: string[];
  fullText?: string;
  generator?: string;
  generatedAt?: string;
  metadata?: Record<string, unknown>;
};

type AssetsPayload = {
  companies: CompanyOption[];
  characters: CharacterReference[];
  profiles: PublishingProfile[];
  recentAvatars: AvatarAsset[];
  recentCopy: CopyAsset[];
};

type Platform = "tiktok" | "instagram" | "youtube";

const EMPTY_PAYLOAD: AssetsPayload = {
  companies: [],
  characters: [],
  profiles: [],
  recentAvatars: [],
  recentCopy: [],
};

const INPUT_CLASS = "h-10 w-full rounded-[10px] border border-border bg-transparent px-3 text-sm outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:cursor-not-allowed disabled:opacity-60";

function metadataText(asset: { metadata?: Record<string, unknown> }, key: string): string {
  const value = asset.metadata?.[key];
  return typeof value === "string" ? value : "";
}

function avatarUrl(avatar: AvatarAsset | null | undefined): string {
  return avatar?.downloadHref || avatar?.imageDataUrl || avatar?.href || "";
}

function copyFullText(copy: CopyAsset): string {
  if (copy.fullText?.trim()) return copy.fullText.trim();
  const hashtags = (copy.hashtags ?? []).join(" ");
  return [copy.captionBody?.trim(), hashtags].filter(Boolean).join("\n\n");
}

function downloadStem(value: string): string {
  return value.normalize("NFKC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "profile";
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

async function postAction<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/publishing/assets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`);
  }
  return payload as T;
}

export function PublishingAssetsWorkspace() {
  const t = useT();
  const { lang } = useLanguage();
  const [data, setData] = useState<AssetsPayload>(EMPTY_PAYLOAD);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"avatar" | "copy" | "refresh" | "">("");

  const [companyId, setCompanyId] = useState("");
  const companyIdRef = useRef("");
  const [profileLabel, setProfileLabel] = useState("primary");
  const [selectedProfileKey, setSelectedProfileKey] = useState("");
  const [platform, setPlatform] = useState<Platform>("tiktok");
  const [vertical, setVertical] = useState("");
  const [characterReferenceId, setCharacterReferenceId] = useState("");
  const characterReferenceIdRef = useRef("");
  const [avatarBrief, setAvatarBrief] = useState("");
  const [language, setLanguage] = useState<"en" | "zh">("en");
  const [topic, setTopic] = useState("");

  const [avatarResult, setAvatarResult] = useState<AvatarAsset | null>(null);
  const [copyResult, setCopyResult] = useState<CopyAsset | null>(null);
  const [avatarError, setAvatarError] = useState("");
  const [copyError, setCopyError] = useState("");

  const load = useCallback(async (kind: "initial" | "refresh" = "initial") => {
    if (kind === "refresh") setBusy("refresh");
    setLoadError("");
    try {
      const response = await fetch("/api/publishing/assets", { cache: "no-store" });
      const payload = await readJson(response);
      if (!response.ok) {
        throw new Error(typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`);
      }
      const next: AssetsPayload = {
        companies: Array.isArray(payload.companies) ? payload.companies as CompanyOption[] : [],
        characters: Array.isArray(payload.characters) ? payload.characters as CharacterReference[] : [],
        profiles: Array.isArray(payload.profiles) ? payload.profiles as PublishingProfile[] : [],
        recentAvatars: Array.isArray(payload.recentAvatars) ? payload.recentAvatars as AvatarAsset[] : [],
        recentCopy: Array.isArray(payload.recentCopy) ? payload.recentCopy as CopyAsset[] : [],
      };
      setData(next);
      setSelectedProfileKey((current) => next.profiles.some((profile) => profile.profileKey === current) ? current : "");
      const nextCompanyId = next.companies.some((company) => company.id === companyIdRef.current)
        ? companyIdRef.current
        : next.companies[0]?.id ?? "";
      const available = next.characters.filter((character) => character.companyId === nextCompanyId);
      const nextCharacterId = available.some((character) => character.id === characterReferenceIdRef.current)
        ? characterReferenceIdRef.current
        : available[0]?.id ?? "";
      companyIdRef.current = nextCompanyId;
      characterReferenceIdRef.current = nextCharacterId;
      setCompanyId(nextCompanyId);
      setCharacterReferenceId(nextCharacterId);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
      setBusy("");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const company = useMemo(
    () => data.companies.find((option) => option.id === companyId),
    [companyId, data.companies],
  );
  const characters = useMemo(
    () => data.characters.filter((character) => character.companyId === companyId),
    [companyId, data.characters],
  );
  const profiles = useMemo(
    () => data.profiles.filter((profile) => profile.companyId === companyId && profile.platform === platform),
    [companyId, data.profiles, platform],
  );
  const selectedCharacter = characters.find((character) => character.id === characterReferenceId);
  const selectedProfile = data.profiles.find((profile) => profile.profileKey === selectedProfileKey);

  function clearResults() {
    setAvatarResult(null);
    setCopyResult(null);
    setAvatarError("");
    setCopyError("");
  }

  function selectProfile(profileKey: string) {
    setSelectedProfileKey(profileKey);
    const profile = data.profiles.find((candidate) => candidate.profileKey === profileKey);
    if (profile) {
      setProfileLabel(profile.profileLabel);
      setVertical(profile.vertical);
      setLanguage(profile.language === "zh" ? "zh" : "en");
    }
    clearResults();
  }

  function changePlatform(nextPlatform: Platform) {
    setPlatform(nextPlatform);
    setSelectedProfileKey("");
    clearResults();
  }

  function changeCompany(nextCompanyId: string) {
    const nextCharacterId = data.characters.find((character) => character.companyId === nextCompanyId)?.id ?? "";
    companyIdRef.current = nextCompanyId;
    characterReferenceIdRef.current = nextCharacterId;
    setCompanyId(nextCompanyId);
    setCharacterReferenceId(nextCharacterId);
    setSelectedProfileKey("");
    clearResults();
  }

  function rememberProfile(profile: PublishingProfile | undefined) {
    if (!profile) return;
    setData((current) => ({
      ...current,
      profiles: [profile, ...current.profiles.filter((candidate) => candidate.profileKey !== profile.profileKey)],
    }));
    setSelectedProfileKey(profile.profileKey);
    setProfileLabel(profile.profileLabel);
    setVertical(profile.vertical);
    setLanguage(profile.language === "zh" ? "zh" : "en");
  }

  async function generateAvatar() {
    setBusy("avatar");
    setAvatarError("");
    try {
      const result = await postAction<{
        avatar?: AvatarAsset;
        profile?: PublishingProfile;
        imageDataUrl?: string;
        downloadHref?: string;
      }>({
        action: "generate-avatar",
        companyId,
        profileLabel: profileLabel.trim() || "primary",
        profileKey: selectedProfileKey || undefined,
        platform,
        vertical: vertical.trim(),
        language,
        characterReferenceId,
        brief: avatarBrief.trim(),
      });
      if (!result.avatar) throw new Error(t("Avatar generation returned no asset."));
      const avatar = {
        ...result.avatar,
        downloadHref: result.downloadHref || result.avatar.downloadHref,
        imageDataUrl: result.imageDataUrl || result.avatar.imageDataUrl,
      };
      setAvatarResult(avatar);
      rememberProfile(result.profile);
      setData((current) => ({
        ...current,
        recentAvatars: [avatar, ...current.recentAvatars.filter((item) => item.id !== avatar.id)].slice(0, 12),
      }));
      toast.success(t("Avatar generated"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAvatarError(message);
      toast.error(message);
    } finally {
      setBusy("");
    }
  }

  async function generateCopy() {
    setBusy("copy");
    setCopyError("");
    try {
      const result = await postAction<{ copy?: CopyAsset; profile?: PublishingProfile }>({
        action: "generate-copy",
        companyId,
        profileLabel: profileLabel.trim() || "primary",
        profileKey: selectedProfileKey || undefined,
        platform,
        vertical: vertical.trim(),
        language,
        topic: topic.trim(),
      });
      if (!result.copy) throw new Error(t("Copy generation returned no asset."));
      setCopyResult(result.copy);
      rememberProfile(result.profile);
      setData((current) => ({
        ...current,
        recentCopy: [result.copy!, ...current.recentCopy.filter((item) => item.id !== result.copy!.id)].slice(0, 12),
      }));
      toast.success(t("Publishing copy generated"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCopyError(message);
      toast.error(message);
    } finally {
      setBusy("");
    }
  }

  async function copyToClipboard(value: string, successMessage: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(successMessage);
    } catch {
      toast.error(t("Could not copy to clipboard."));
    }
  }

  function formatDate(value?: string): string {
    if (!value) return t("Recently generated");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return t("Recently generated");
    return date.toLocaleString(lang === "zh" ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  if (loading) {
    return (
      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-6">
        <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          <LoaderCircle className="h-5 w-5 animate-spin text-[#9FACFF]" />
          <span>{t("Loading publishing assets...")}</span>
        </div>
      </section>
    );
  }

  if (loadError) {
    return (
      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-6">
        <div data-spatial-inset className="flex min-h-64 flex-col items-center justify-center rounded-[16px] border border-dashed border-border p-8 text-center">
          <AlertCircle className="h-6 w-6 text-rose-300 [.light_&]:text-rose-600" />
          <h2 className="mt-3 text-sm font-semibold">{t("Publishing assets could not load.")}</h2>
          <p className="mt-1 max-w-xl text-xs leading-5 text-muted-foreground">{loadError}</p>
          <button type="button" data-spatial-control data-spatial-button="glass" onClick={() => void load("refresh")} className="mt-4 inline-flex items-center gap-2 px-3 py-2 text-xs font-medium">
            <RefreshCw className="h-3.5 w-3.5" />
            {t("Try again")}
          </button>
        </div>
      </section>
    );
  }

  const normalizedProfileLabel = profileLabel.trim();
  const normalizedVertical = vertical.trim();
  const canGenerateAvatar = Boolean(
    companyId &&
    normalizedProfileLabel.length >= 1 &&
    normalizedProfileLabel.length <= 80 &&
    normalizedVertical.length >= 3 &&
    selectedCharacter,
  );
  const canGenerateCopy = Boolean(
    companyId &&
    normalizedProfileLabel.length >= 1 &&
    normalizedProfileLabel.length <= 80 &&
    normalizedVertical.length >= 3 &&
    topic.trim().length >= 12,
  );
  const resultAvatarUrl = avatarUrl(avatarResult);
  const avatarResultProfileLabel = avatarResult
    ? avatarResult.profileLabel || metadataText(avatarResult, "profileLabel") || t("Profile")
    : "";
  const avatarResultCompanyName = avatarResult
    ? data.companies.find((option) => option.id === avatarResult.companyId)?.name || avatarResult.companyId
    : "";
  const copyResultCompanyName = copyResult
    ? data.companies.find((option) => option.id === copyResult.companyId)?.name || copyResult.companyId
    : "";
  const copyResultProfileLabel = copyResult
    ? copyResult.profileLabel || metadataText(copyResult, "profileLabel") || copyResult.profileKey || t("Profile")
    : "";

  return (
    <div className="grid min-w-0 gap-5">
      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <UserRound className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />
              <h2 className="text-base font-semibold">{t("Content identity")}</h2>
            </div>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {t("Use a profile label to keep every vertical's assets distinct. No account import is required.")}
            </p>
          </div>
          <button type="button" title={t("Refresh")} aria-label={t("Refresh")} disabled={busy !== ""} onClick={() => void load("refresh")} data-spatial-control data-spatial-button="glass" className="inline-flex h-9 w-9 shrink-0 items-center justify-center disabled:opacity-50">
            <RefreshCw className={cn("h-4 w-4", busy === "refresh" && "animate-spin")} />
          </button>
        </div>

        {data.companies.length === 0 ? (
          <div data-spatial-inset className="mt-5 rounded-[16px] border border-dashed border-border p-8 text-center">
            <ImageIcon className="mx-auto h-5 w-5 text-muted-foreground" />
            <p className="mt-3 text-sm font-medium">{t("No company character workflows are available yet.")}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("Create a company workflow with an approved Peter or Stewie reference first.")}</p>
          </div>
        ) : (
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Company")}</span>
              <select className={INPUT_CLASS} value={companyId} disabled={busy !== ""} onChange={(event) => changeCompany(event.target.value)}>
                {data.companies.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Profile label")}</span>
              <input className={INPUT_CLASS} value={profileLabel} maxLength={80} disabled={busy !== "" || Boolean(selectedProfile)} onChange={(event) => {
                setProfileLabel(event.target.value);
                clearResults();
              }} placeholder={t("primary")} />
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Platform")}</span>
              <select className={INPUT_CLASS} value={platform} disabled={busy !== ""} onChange={(event) => changePlatform(event.target.value as Platform)}>
                <option value="tiktok">{t("TikTok")}</option>
                <option value="instagram">{t("Instagram")}</option>
                <option value="youtube">{t("YouTube Shorts")}</option>
              </select>
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Saved profile")}</span>
              <select className={INPUT_CLASS} value={selectedProfileKey} disabled={busy !== ""} onChange={(event) => selectProfile(event.target.value)}>
                <option value="">{t("New profile")}</option>
                {profiles.map((profile) => (
                  <option key={profile.profileKey} value={profile.profileKey}>
                    {profile.profileLabel} · {profile.vertical} · {profile.language.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Vertical")}</span>
              <input className={INPUT_CLASS} value={vertical} maxLength={160} disabled={busy !== "" || Boolean(selectedProfile)} onChange={(event) => {
                setVertical(event.target.value);
                clearResults();
              }} placeholder={t("e.g. investing education")} />
            </label>
          </div>
        )}
      </section>

      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <section data-spatial-surface="glass" className="min-w-0 rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div data-spatial-inset className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] border border-border text-[#9FACFF] [.light_&]:text-[#4E63C6]">
              <ImageIcon className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold">{t("Account avatar")}</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("The approved character stays recognizable while clothing follows the selected company's brand format.")}</p>
            </div>
          </div>

          <div className="mt-5">
            <div className="text-xs font-medium text-muted-foreground">{t("Approved character reference")}</div>
            {characters.length > 0 ? (
              <div role="radiogroup" aria-label={t("Approved character reference")} className="mt-2 grid gap-2 sm:grid-cols-2">
                {characters.map((character, index) => {
                  const active = character.id === characterReferenceId;
                  return (
                    <button key={character.id} type="button" role="radio" aria-checked={active} disabled={busy !== ""} onClick={() => {
                      characterReferenceIdRef.current = character.id;
                      setCharacterReferenceId(character.id);
                      clearResults();
                    }} data-spatial-inset className={cn("relative min-h-24 rounded-[14px] border p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#7484FF]/40 disabled:cursor-not-allowed disabled:opacity-60", active ? "border-[#8492FF]/70 bg-[#7484FF]/[0.1] [.light_&]:border-[#596DCF]/60" : "border-border hover:border-white/20 [.light_&]:hover:border-black/20")}>
                      {character.previewHref && (
                        <div className="mb-3 overflow-hidden rounded-[10px] border border-border bg-[#090D13] [.light_&]:bg-[#ECEFF3]">
                          <Image
                            src={character.previewHref}
                            alt={t("{label} reference preview", { label: character.label })}
                            width={320}
                            height={240}
                            loading={active || index === 0 ? "eager" : "lazy"}
                            unoptimized
                            className="aspect-[4/3] h-auto w-full object-contain"
                          />
                        </div>
                      )}
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-sm font-semibold">{character.label}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">
                            <span>{character.kind}</span>
                            <span aria-hidden="true">·</span>
                            <span>{t(character.source === "company-pipeline" ? "Company pipeline" : "Workflow upload")}</span>
                          </div>
                        </div>
                        <span className={cn("grid h-5 w-5 place-items-center rounded-full border", active ? "border-[#8492FF] bg-[#6375F5] text-white" : "border-border text-transparent")}><Check className="h-3 w-3" /></span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{character.description}</p>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div data-spatial-inset className="mt-2 rounded-[14px] border border-dashed border-border p-5 text-sm text-muted-foreground">
                {company ? t("No approved Peter or Stewie reference is available for {company}.", { company: company.name }) : t("Select a company first.")}
              </div>
            )}
          </div>

          <label className="mt-4 grid gap-2 text-xs font-medium text-muted-foreground">
            <span>{t("Avatar direction (optional)")}</span>
            <textarea value={avatarBrief} maxLength={1000} disabled={busy !== ""} onChange={(event) => setAvatarBrief(event.target.value)} rows={3} placeholder={t("Mood, pose, or brand-safe visual direction")} className="w-full resize-y rounded-[10px] border border-border bg-transparent px-3 py-2.5 text-sm leading-5 outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:cursor-not-allowed disabled:opacity-60" />
          </label>

          {avatarError && <div role="alert" className="mt-4 flex gap-2 rounded-[12px] border border-rose-400/25 bg-rose-400/[0.06] p-3 text-xs leading-5 text-rose-200 [.light_&]:text-rose-700"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{avatarError}</div>}

          <button type="button" disabled={!canGenerateAvatar || busy !== ""} onClick={() => void generateAvatar()} data-spatial-primary className="mt-5 inline-flex min-h-10 w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy === "avatar" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {t(busy === "avatar" ? "Generating avatar..." : "Generate avatar")}
          </button>

          {avatarResult && (
            <div role="status" data-spatial-inset className="mt-5 rounded-[16px] border border-border p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">{t("Generated avatar")}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {avatarResultCompanyName} · {avatarResultProfileLabel} · {metadataText(avatarResult, "platform")} · {metadataText(avatarResult, "vertical")}
                  </div>
                </div>
                {resultAvatarUrl && (
                  <a href={resultAvatarUrl} download={`${downloadStem(avatarResult?.companyId || "company")}-${downloadStem(avatarResultProfileLabel)}-avatar.png`} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium">
                    <Download className="h-3.5 w-3.5" />{t("Download PNG")}
                  </a>
                )}
              </div>
              {resultAvatarUrl ? (
                <div className="mt-4 overflow-hidden rounded-[14px] border border-border bg-[#090D13] [.light_&]:bg-[#ECEFF3]">
                  <Image src={resultAvatarUrl} alt={t("Generated avatar preview")} width={1024} height={1024} unoptimized className="aspect-square h-auto w-full object-cover" />
                </div>
              ) : (
                <div className="mt-4 rounded-[14px] border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{t("Preview unavailable. Refresh to retrieve the asset.")}</div>
              )}
            </div>
          )}
        </section>

        <section data-spatial-surface="glass" className="min-w-0 rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div data-spatial-inset className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] border border-border text-[#9FACFF] [.light_&]:text-[#4E63C6]">
              <Hash className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold">{t("Caption and hashtags")}</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("Generate platform-ready copy that stays unique for this profile and vertical.")}</p>
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-[150px_1fr]">
            <label className="grid content-start gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Language")}</span>
              <select className={INPUT_CLASS} value={language} disabled={busy !== "" || Boolean(selectedProfile)} onChange={(event) => {
                setLanguage(event.target.value as "en" | "zh");
                clearResults();
              }}>
                <option value="en">{t("English")}</option>
                <option value="zh">中文</option>
              </select>
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Video topic or angle")}</span>
              <textarea value={topic} maxLength={5000} disabled={busy !== ""} onChange={(event) => {
                setTopic(event.target.value);
                setCopyResult(null);
              }} rows={5} placeholder={t("Paste the video's topic, hook, or a short summary")} className="w-full resize-y rounded-[10px] border border-border bg-transparent px-3 py-2.5 text-sm leading-5 outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:cursor-not-allowed disabled:opacity-60" />
              {topic.trim().length > 0 && topic.trim().length < 12 && (
                <span className="text-[11px] font-normal text-amber-300 [.light_&]:text-amber-700">
                  {t("Enter at least 12 characters.")}
                </span>
              )}
            </label>
          </div>

          {copyError && <div role="alert" className="mt-4 flex gap-2 rounded-[12px] border border-rose-400/25 bg-rose-400/[0.06] p-3 text-xs leading-5 text-rose-200 [.light_&]:text-rose-700"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{copyError}</div>}

          <button type="button" disabled={!canGenerateCopy || busy !== ""} onClick={() => void generateCopy()} data-spatial-primary className="mt-5 inline-flex min-h-10 w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy === "copy" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {t(busy === "copy" ? "Generating caption and hashtags..." : "Generate caption and hashtags")}
          </button>

          {copyResult && (
            <div role="status" data-spatial-inset className="mt-5 rounded-[16px] border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">{t("Generated copy")}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {copyResultCompanyName} · {copyResultProfileLabel} · {copyResult.platform} · {copyResult.vertical}
                  </div>
                </div>
                <button type="button" onClick={() => void copyToClipboard(copyFullText(copyResult), t("Copied caption and hashtags"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium">
                  <Copy className="h-3.5 w-3.5" />{t("Copy all")}
                </button>
              </div>
              <div className="mt-4 rounded-[12px] border border-border bg-black/[0.08] p-3 text-sm leading-6 whitespace-pre-wrap [.light_&]:bg-white/45">{copyResult.captionBody}</div>
              <div className="mt-3 flex flex-wrap gap-2">
                {(copyResult.hashtags ?? []).map((hashtag) => <span key={hashtag} className="rounded-full border border-[#8290FF]/25 bg-[#7484FF]/[0.08] px-2.5 py-1 text-xs text-[#B8C0FF] [.light_&]:text-[#4057B6]">{hashtag.startsWith("#") ? hashtag : `#${hashtag}`}</span>)}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => void copyToClipboard(copyResult.captionBody ?? "", t("Caption copied"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium"><Copy className="h-3.5 w-3.5" />{t("Copy caption")}</button>
                <button type="button" onClick={() => void copyToClipboard((copyResult.hashtags ?? []).join(" "), t("Hashtags copied"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium"><Hash className="h-3.5 w-3.5" />{t("Copy hashtags")}</button>
              </div>
            </div>
          )}
        </section>
      </div>

      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <h2 className="text-base font-semibold">{t("Recent publishing assets")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("Reuse or download the latest assets created in this workspace.")}</p>

        <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold"><ImageIcon className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />{t("Recent avatars")}</div>
            {data.recentAvatars.length > 0 ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {data.recentAvatars.slice(0, 4).map((avatar) => {
                  const url = avatarUrl(avatar);
                  const label = avatar.profileLabel || metadataText(avatar, "profileLabel") || avatar.profileKey || metadataText(avatar, "profileKey") || t("Profile");
                  return (
                    <article key={avatar.id} data-spatial-inset className="overflow-hidden rounded-[14px] border border-border">
                      {url ? <Image src={url} alt="" width={320} height={320} unoptimized className="aspect-square h-auto w-full object-cover" /> : <div className="grid aspect-square place-items-center border-b border-border text-muted-foreground"><ImageIcon className="h-5 w-5" /></div>}
                      <div className="flex items-center justify-between gap-2 p-3">
                        <div className="min-w-0"><div className="truncate text-xs font-semibold">{label}</div><div className="mt-1 truncate text-[11px] text-muted-foreground">{formatDate(avatar.createdAt)}</div></div>
                        {url && <a href={url} download data-spatial-control data-spatial-button="glass" title={t("Download PNG")} aria-label={t("Download PNG")} className="grid h-8 w-8 shrink-0 place-items-center"><Download className="h-3.5 w-3.5" /></a>}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : <div data-spatial-inset className="mt-3 rounded-[14px] border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No avatars generated here yet.")}</div>}
          </div>

          <div>
            <div className="flex items-center gap-2 text-sm font-semibold"><Hash className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />{t("Recent captions and hashtags")}</div>
            {data.recentCopy.length > 0 ? (
              <div className="mt-3 grid gap-3">
                {data.recentCopy.slice(0, 4).map((copy) => {
                  const copyCompany = data.companies.find((option) => option.id === copy.companyId)?.name || copy.companyId;
                  const copyProfile = copy.profileLabel || metadataText(copy, "profileLabel") || copy.profileKey || t("Profile");
                  return (
                    <article key={copy.id} data-spatial-inset className="rounded-[14px] border border-border p-3.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="line-clamp-2 text-xs font-medium leading-5">{copy.captionBody || t("Caption unavailable")}</div>
                          <div className="mt-2 truncate text-[11px] font-medium text-foreground/80">{copyCompany} · {copyProfile} · {copy.platform}</div>
                          <div className="mt-1 truncate text-[11px] text-muted-foreground">{copy.vertical || metadataText(copy, "vertical") || t("Vertical not set")} · {formatDate(copy.generatedAt)}</div>
                        </div>
                        <button type="button" onClick={() => void copyToClipboard(copyFullText(copy), t("Copied caption and hashtags"))} data-spatial-control data-spatial-button="glass" title={t("Copy all")} aria-label={t("Copy all")} className="grid h-8 w-8 shrink-0 place-items-center"><Copy className="h-3.5 w-3.5" /></button>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : <div data-spatial-inset className="mt-3 rounded-[14px] border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No captions or hashtags generated here yet.")}</div>}
          </div>
        </div>
      </section>
    </div>
  );
}
