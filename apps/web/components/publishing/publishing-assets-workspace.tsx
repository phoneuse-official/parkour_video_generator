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

type Platform = "tiktok" | "instagram" | "youtube";
type CopyMode = "brand-auto" | "guided";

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
};

type AvatarAsset = {
  id: string;
  companyId?: string;
  profileKey?: string;
  provider?: string;
  model?: string;
  createdAt?: string;
  downloadHref?: string;
  href?: string;
  metadata?: Record<string, unknown>;
};

type CopyAsset = {
  id: string;
  companyId?: string;
  profileKey?: string;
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

type ProfileIdentity = {
  displayName: string;
  bio: string;
  contentLane: string;
  themeKey?: string;
  themeLabel?: string;
};

type IdentityBundle = {
  bundleId?: string;
  batchKey?: string;
  index: number;
  profile: PublishingProfile;
  identity: ProfileIdentity;
  avatar: AvatarAsset;
};

type BatchError = {
  index: number;
  code?: string;
  message: string;
};

type GroupedBatchError = BatchError & { count: number };

type AssetsPayload = {
  companies: CompanyOption[];
  characters: CharacterReference[];
  recentAvatars: AvatarAsset[];
  recentCopy: CopyAsset[];
};

const EMPTY_PAYLOAD: AssetsPayload = {
  companies: [],
  characters: [],
  recentAvatars: [],
  recentCopy: [],
};

const INPUT_CLASS = "h-10 w-full rounded-[10px] border border-border bg-transparent px-3 text-sm outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:cursor-not-allowed disabled:opacity-60";
const AVATAR_REQUEST_STORAGE_KEY = "parkourforge:publishing-assets:avatar-request";
const COPY_REQUEST_STORAGE_KEY = "parkourforge:publishing-assets:copy-request";

function groupBatchErrors(errors: BatchError[]): GroupedBatchError[] {
  const grouped = new Map<string, GroupedBatchError>();
  for (const error of errors) {
    const key = `${error.code ?? "unknown"}\u0000${error.message}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, { ...error, count: 1 });
    }
  }
  return Array.from(grouped.values());
}

type PersistedPublishingRequest = {
  requestKey: string;
  payload: Record<string, unknown>;
};

function readPersistedRequest(storageKey: string): PersistedPublishingRequest | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) || "null") as {
      requestKey?: unknown;
      payload?: unknown;
    } | null;
    if (
      !stored ||
      typeof stored.requestKey !== "string" ||
      !/^[a-zA-Z0-9:_-]{8,160}$/.test(stored.requestKey) ||
      !stored.payload ||
      typeof stored.payload !== "object" ||
      Array.isArray(stored.payload)
    ) return null;
    return {
      requestKey: stored.requestKey,
      payload: stored.payload as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

function persistedRequestKey(storageKey: string, payload: Record<string, unknown>): string {
  const stored = readPersistedRequest(storageKey);
  return stored && JSON.stringify(stored.payload) === JSON.stringify(payload)
    ? stored.requestKey
    : "";
}

function persistRequestKey(
  storageKey: string,
  requestKey: string,
  payload: Record<string, unknown>,
) {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify({ requestKey, payload }));
  } catch {
    // The in-memory key still protects ordinary retries when storage is unavailable.
  }
}

function clearPersistedRequestKey(storageKey: string) {
  try { window.sessionStorage.removeItem(storageKey); } catch { /* storage may be disabled */ }
}

function metadataText(asset: { metadata?: Record<string, unknown> }, key: string): string {
  const value = asset.metadata?.[key];
  return typeof value === "string" ? value : "";
}

function avatarUrl(avatar: AvatarAsset | null | undefined): string {
  return avatar?.downloadHref || avatar?.href || "";
}

function copyFullText(copy: CopyAsset): string {
  if (copy.fullText?.trim()) return copy.fullText.trim();
  return [copy.captionBody?.trim(), (copy.hashtags ?? []).join(" ")].filter(Boolean).join("\n\n");
}

function downloadStem(value: string): string {
  return value.normalize("NFKC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "profile";
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

class PublishingActionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PublishingActionError";
  }
}

async function postAction<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/publishing/assets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new PublishingActionError(
      typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`,
      response.status,
    );
  }
  return payload as T;
}

function bundleFromRecentAvatar(avatar: AvatarAsset, index: number): IdentityBundle | null {
  const displayName = metadataText(avatar, "displayName");
  const bio = metadataText(avatar, "bio");
  if (!displayName || !bio || !avatar.profileKey || !avatar.companyId) return null;
  return {
    index,
    profile: {
      profileKey: avatar.profileKey,
      companyId: avatar.companyId,
      profileLabel: displayName,
      platform: (metadataText(avatar, "platform") || "tiktok") as Platform,
      vertical: metadataText(avatar, "vertical"),
      language: metadataText(avatar, "language") || "en",
    },
    identity: {
      displayName,
      bio,
      contentLane: metadataText(avatar, "contentLane") || metadataText(avatar, "companyThemeKey"),
      themeLabel: metadataText(avatar, "themeLabel"),
    },
    avatar,
  };
}

export function PublishingAssetsWorkspace() {
  const t = useT();
  const { lang } = useLanguage();
  const outputLanguage = lang === "zh" ? "zh" : "en";
  const outputLanguageRef = useRef(outputLanguage);
  const [data, setData] = useState<AssetsPayload>(EMPTY_PAYLOAD);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);

  const [companyId, setCompanyId] = useState("");
  const companyIdRef = useRef("");
  const avatarRequestKeyRef = useRef("");
  const copyRequestKeyRef = useRef("");
  const [platform, setPlatform] = useState<Platform>("tiktok");
  const [characterReferenceId, setCharacterReferenceId] = useState("");
  const characterReferenceIdRef = useRef("");
  const [avatarCount, setAvatarCount] = useState(5);
  const [avatarBrief, setAvatarBrief] = useState("");
  const [copyMode, setCopyMode] = useState<CopyMode>("brand-auto");
  const [copyCount, setCopyCount] = useState(1);
  const [topic, setTopic] = useState("");

  const [avatarResults, setAvatarResults] = useState<IdentityBundle[]>([]);
  const [copyResults, setCopyResults] = useState<CopyAsset[]>([]);

  // Operator request: one-click plain-text document of every generated
  // caption/hashtag set, assembled client-side from the visible results.
  const downloadCopyResultsTxt = () => {
    const doc = copyResults
      .map((copy, index) => `#${index + 1}\n${copyFullText(copy)}`)
      .join("\n\n----------------\n\n");
    const blob = new Blob([doc], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `captions-${new Date().toISOString().slice(0, 10)}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const [avatarErrors, setAvatarErrors] = useState<BatchError[]>([]);
  const [copyErrors, setCopyErrors] = useState<BatchError[]>([]);
  const [avatarRecoveryReady, setAvatarRecoveryReady] = useState(false);
  const [copyRecoveryReady, setCopyRecoveryReady] = useState(false);

  const load = useCallback(async (kind: "initial" | "refresh" = "initial") => {
    if (kind === "refresh") setRefreshing(true);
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
        recentAvatars: Array.isArray(payload.recentAvatars) ? payload.recentAvatars as AvatarAsset[] : [],
        recentCopy: Array.isArray(payload.recentCopy) ? payload.recentCopy as CopyAsset[] : [],
      };
      const storedAvatar = readPersistedRequest(AVATAR_REQUEST_STORAGE_KEY);
      const storedCopy = readPersistedRequest(COPY_REQUEST_STORAGE_KEY);
      const storedContext = [storedAvatar, storedCopy].find((stored) =>
        typeof stored?.payload.companyId === "string" &&
        next.companies.some((company) => company.id === stored.payload.companyId) &&
        (stored.payload.platform === "tiktok" || stored.payload.platform === "instagram" || stored.payload.platform === "youtube") &&
        stored.payload.language === outputLanguageRef.current,
      );
      const storedCompanyId = typeof storedContext?.payload.companyId === "string"
        ? storedContext.payload.companyId
        : "";
      const nextCompanyId = storedCompanyId || (
        next.companies.some((company) => company.id === companyIdRef.current)
          ? companyIdRef.current
          : next.companies[0]?.id ?? ""
      );
      const nextPlatform = storedContext?.payload.platform === "tiktok" ||
        storedContext?.payload.platform === "instagram" ||
        storedContext?.payload.platform === "youtube"
        ? storedContext.payload.platform
        : undefined;
      const available = next.characters.filter((character) => character.companyId === nextCompanyId);
      const storedCharacterId = storedAvatar?.payload.companyId === nextCompanyId &&
        storedAvatar.payload.platform === nextPlatform &&
        storedAvatar.payload.language === outputLanguageRef.current &&
        typeof storedAvatar.payload.characterReferenceId === "string" &&
        available.some((character) => character.id === storedAvatar.payload.characterReferenceId)
        ? storedAvatar.payload.characterReferenceId
        : "";
      const nextCharacterId = storedCharacterId || (
        available.some((character) => character.id === characterReferenceIdRef.current)
          ? characterReferenceIdRef.current
          : available[0]?.id ?? ""
      );
      companyIdRef.current = nextCompanyId;
      characterReferenceIdRef.current = nextCharacterId;
      setData(next);
      setCompanyId(nextCompanyId);
      setCharacterReferenceId(nextCharacterId);
      if (nextPlatform) setPlatform(nextPlatform);

      const avatarCountValue = Number(storedAvatar?.payload.count);
      const avatarRestorable = Boolean(
        storedAvatar &&
        storedAvatar.payload.companyId === nextCompanyId &&
        storedAvatar.payload.platform === (nextPlatform ?? "tiktok") &&
        storedAvatar.payload.language === outputLanguageRef.current &&
        storedAvatar.payload.characterReferenceId === nextCharacterId &&
        [1, 5, 10, 30, 60].includes(avatarCountValue) &&
        typeof storedAvatar.payload.brief === "string",
      );
      if (storedAvatar && avatarRestorable) {
        avatarRequestKeyRef.current = storedAvatar.requestKey;
        setAvatarCount(avatarCountValue);
        setAvatarBrief(String(storedAvatar.payload.brief));
        setAvatarRecoveryReady(true);
      } else if (storedAvatar) {
        clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
        avatarRequestKeyRef.current = "";
        setAvatarRecoveryReady(false);
      }

      const copyCountValue = Number(storedCopy?.payload.count);
      const storedCopyMode = storedCopy?.payload.mode;
      const copyRestorable = Boolean(
        storedCopy &&
        storedCopy.payload.companyId === nextCompanyId &&
        storedCopy.payload.platform === (nextPlatform ?? "tiktok") &&
        storedCopy.payload.language === outputLanguageRef.current &&
        (storedCopyMode === "brand-auto" || storedCopyMode === "guided") &&
        [1, 5, 10, 30, 60].includes(copyCountValue) &&
        typeof storedCopy.payload.topic === "string" &&
        (storedCopyMode !== "guided" || String(storedCopy.payload.topic).trim().length > 0),
      );
      if (storedCopy && copyRestorable) {
        copyRequestKeyRef.current = storedCopy.requestKey;
        setCopyMode(storedCopyMode as CopyMode);
        setCopyCount(copyCountValue);
        setTopic(String(storedCopy.payload.topic));
        setCopyRecoveryReady(true);
      } else if (storedCopy) {
        clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
        copyRequestKeyRef.current = "";
        setCopyRecoveryReady(false);
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (outputLanguageRef.current !== outputLanguage) {
      outputLanguageRef.current = outputLanguage;
      avatarRequestKeyRef.current = "";
      copyRequestKeyRef.current = "";
      clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
      clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
      setAvatarResults([]);
      setCopyResults([]);
      setAvatarErrors([]);
      setCopyErrors([]);
      setAvatarRecoveryReady(false);
      setCopyRecoveryReady(false);
    }
  }, [outputLanguage]);

  const company = useMemo(
    () => data.companies.find((option) => option.id === companyId),
    [companyId, data.companies],
  );
  const characters = useMemo(
    () => data.characters.filter((character) => character.companyId === companyId),
    [companyId, data.characters],
  );
  const selectedCharacter = characters.find((character) => character.id === characterReferenceId);
  const recentBundles = useMemo(
    () => data.recentAvatars
      .map(bundleFromRecentAvatar)
      .filter((item): item is IdentityBundle => Boolean(
        item && item.profile.companyId === companyId && item.profile.platform === platform,
      )),
    [companyId, data.recentAvatars, platform],
  );
  const recentCopy = useMemo(
    () => data.recentCopy.filter((copy) =>
      copy.companyId === companyId && copy.platform === platform,
    ),
    [companyId, data.recentCopy, platform],
  );
  const groupedAvatarErrors = useMemo(() => groupBatchErrors(avatarErrors), [avatarErrors]);
  const groupedCopyErrors = useMemo(() => groupBatchErrors(copyErrors), [copyErrors]);

  function clearResults() {
    avatarRequestKeyRef.current = "";
    copyRequestKeyRef.current = "";
    clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
    clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
    setAvatarResults([]);
    setCopyResults([]);
    setAvatarErrors([]);
    setCopyErrors([]);
    setAvatarRecoveryReady(false);
    setCopyRecoveryReady(false);
  }

  function changeCompany(nextCompanyId: string) {
    const nextCharacterId = data.characters.find((character) => character.companyId === nextCompanyId)?.id ?? "";
    companyIdRef.current = nextCompanyId;
    characterReferenceIdRef.current = nextCharacterId;
    setCompanyId(nextCompanyId);
    setCharacterReferenceId(nextCharacterId);
    clearResults();
  }

  async function generateAvatarBundles() {
    setAvatarBusy(true);
    setAvatarErrors([]);
    try {
      const requestPayload = {
        companyId,
        platform,
        language: outputLanguage,
        characterReferenceId,
        count: avatarCount,
        brief: avatarBrief.trim(),
      };
      const requestKey = avatarRequestKeyRef.current ||
        persistedRequestKey(AVATAR_REQUEST_STORAGE_KEY, requestPayload) ||
        crypto.randomUUID();
      avatarRequestKeyRef.current = requestKey;
      persistRequestKey(AVATAR_REQUEST_STORAGE_KEY, requestKey, requestPayload);
      const result = await postAction<{ bundles?: IdentityBundle[]; errors?: BatchError[] }>({
        action: "generate-profile-bundles",
        ...requestPayload,
        requestKey,
        brief: requestPayload.brief || undefined,
      });
      const bundles = Array.isArray(result.bundles) ? result.bundles : [];
      const errors = Array.isArray(result.errors) ? result.errors : [];
      const inProgress = errors.some((error) => error.code === "bundle_in_progress");
      if (!inProgress) {
        avatarRequestKeyRef.current = "";
        clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
        setAvatarRecoveryReady(false);
      } else {
        setAvatarRecoveryReady(Boolean(avatarRequestKeyRef.current));
      }
      setAvatarResults(bundles);
      setAvatarErrors(errors);
      if (bundles.length === 0 && inProgress) {
        toast.info(t("This batch is still running. Use the same button to check it again."));
        return;
      }
      if (bundles.length === 0) throw new Error(t("Avatar generation returned no asset."));
      setData((current) => ({
        ...current,
        recentAvatars: [
          ...bundles.map((bundle) => bundle.avatar),
          ...current.recentAvatars.filter((avatar) => !bundles.some((bundle) => bundle.avatar.id === avatar.id)),
        ].slice(0, 1_000),
      }));
      toast.success(t("Generated {count} profile bundles", { count: bundles.length }));
    } catch (error) {
      if (error instanceof PublishingActionError && error.status < 500) {
        avatarRequestKeyRef.current = "";
        clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
        setAvatarRecoveryReady(false);
      } else {
        setAvatarRecoveryReady(Boolean(avatarRequestKeyRef.current));
      }
      const message = error instanceof Error ? error.message : String(error);
      setAvatarErrors((current) => current.length > 0 ? current : [{ index: 0, message }]);
      toast.error(message);
    } finally {
      setAvatarBusy(false);
    }
  }

  async function generateCopyBatch() {
    setCopyBusy(true);
    setCopyErrors([]);
    try {
      const requestPayload = {
        mode: copyMode,
        companyId,
        platform,
        language: outputLanguage,
        count: copyCount,
        topic: copyMode === "guided" ? topic.trim() : "",
      };
      const requestKey = copyRequestKeyRef.current ||
        persistedRequestKey(COPY_REQUEST_STORAGE_KEY, requestPayload) ||
        crypto.randomUUID();
      copyRequestKeyRef.current = requestKey;
      persistRequestKey(COPY_REQUEST_STORAGE_KEY, requestKey, requestPayload);
      const result = await postAction<{ copies?: CopyAsset[]; errors?: BatchError[] }>({
        action: "generate-copy-batch",
        ...requestPayload,
        topic: copyMode === "guided" ? requestPayload.topic : undefined,
        requestKey,
      });
      const copies = Array.isArray(result.copies) ? result.copies : [];
      const errors = Array.isArray(result.errors) ? result.errors : [];
      if (errors.length === 0) {
        copyRequestKeyRef.current = "";
        clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
        setCopyRecoveryReady(false);
      } else {
        setCopyRecoveryReady(Boolean(copyRequestKeyRef.current));
      }
      setCopyResults(copies);
      setCopyErrors(errors);
      if (copies.length === 0 && errors.some((error) => error.code === "copy_batch_in_progress")) {
        toast.info(t("This batch is still running. Use the same button to check it again."));
        return;
      }
      if (copies.length === 0) throw new Error(t("Copy generation returned no asset."));
      setData((current) => ({
        ...current,
        recentCopy: [
          ...copies,
          ...current.recentCopy.filter((copy) => !copies.some((candidate) => candidate.id === copy.id)),
        ].slice(0, 1_000),
      }));
      toast.success(t("Generated {count} caption bundles", { count: copies.length }));
    } catch (error) {
      if (error instanceof PublishingActionError && error.status < 500) {
        copyRequestKeyRef.current = "";
        clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
        setCopyRecoveryReady(false);
      } else {
        setCopyRecoveryReady(Boolean(copyRequestKeyRef.current));
      }
      const message = error instanceof Error ? error.message : String(error);
      setCopyErrors((current) => current.length > 0 ? current : [{ index: 0, message }]);
      toast.error(message);
    } finally {
      setCopyBusy(false);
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

  const canGenerateAvatar = Boolean(companyId && selectedCharacter);
  const canGenerateCopy = Boolean(companyId && (copyMode === "brand-auto" || topic.trim().length > 0));

  return (
    <div className="grid min-w-0 gap-5">
      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="grid flex-1 gap-4 sm:grid-cols-2">
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Company")}</span>
              <select className={INPUT_CLASS} value={companyId} disabled={avatarBusy || copyBusy} onChange={(event) => changeCompany(event.target.value)}>
                {data.companies.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Platform")}</span>
              <select className={INPUT_CLASS} value={platform} disabled={avatarBusy || copyBusy} onChange={(event) => {
                setPlatform(event.target.value as Platform);
                clearResults();
              }}>
                <option value="tiktok">{t("TikTok")}</option>
                <option value="instagram">{t("Instagram")}</option>
                <option value="youtube">{t("YouTube Shorts")}</option>
              </select>
            </label>
          </div>
          <button type="button" title={t("Refresh")} aria-label={t("Refresh")} disabled={refreshing || avatarBusy || copyBusy} onClick={() => void load("refresh")} data-spatial-control data-spatial-button="glass" className="inline-flex h-10 w-10 shrink-0 items-center justify-center disabled:opacity-50">
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
          </button>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          {t("ParkourForge automatically matches the brand lane, profile identity, output language, and deduplication history.")}
        </p>
      </section>

      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <section data-spatial-surface="glass" className="min-w-0 rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div data-spatial-inset className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] border border-border text-[#9FACFF] [.light_&]:text-[#4E63C6]">
              <UserRound className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold">{t("Avatar and profile bundles")}</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {t("Generate new scenes from the approved Peter or Stewie reference, together with a unique display name and bio.")}
              </p>
            </div>
          </div>

          <div className="mt-5 text-xs font-medium text-muted-foreground">{t("Approved character reference")}</div>
          {characters.length > 0 ? (
            <div role="group" aria-label={t("Approved character reference")} className="mt-2 grid gap-2 sm:grid-cols-2">
              {characters.map((character, index) => {
                const active = character.id === characterReferenceId;
                return (
                  <button key={character.id} type="button" aria-pressed={active} disabled={avatarBusy} onClick={() => {
                    avatarRequestKeyRef.current = "";
                    clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
                    setAvatarRecoveryReady(false);
                    characterReferenceIdRef.current = character.id;
                    setCharacterReferenceId(character.id);
                    setAvatarResults([]);
                    setAvatarErrors([]);
                  }} data-spatial-inset className={cn("relative min-h-24 rounded-[14px] border p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#7484FF]/40 disabled:cursor-not-allowed disabled:opacity-60", active ? "border-[#8492FF]/70 bg-[#7484FF]/[0.1] [.light_&]:border-[#596DCF]/60" : "border-border hover:border-white/20 [.light_&]:hover:border-black/20")}>
                    {character.previewHref && (
                      <div className="mb-3 overflow-hidden rounded-[10px] border border-border bg-[#090D13] [.light_&]:bg-[#ECEFF3]">
                        <Image src={character.previewHref} alt={t("{label} reference preview", { label: character.label })} width={320} height={240} loading={active || index === 0 ? "eager" : "lazy"} unoptimized className="aspect-[4/3] h-auto w-full object-contain" />
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-sm font-semibold">{character.label}</div>
                        <div className="mt-1 text-[11px] font-medium uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">
                          {character.kind} · {t(character.source === "company-pipeline" ? "Company pipeline" : "Workflow upload")}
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

          <div className="mt-4 grid gap-4 sm:grid-cols-[150px_1fr] sm:items-end">
            <label className="grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Bundle quantity")}</span>
              <select className={INPUT_CLASS} value={avatarCount} disabled={avatarBusy} onChange={(event) => {
                avatarRequestKeyRef.current = "";
                clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
                setAvatarRecoveryReady(false);
                setAvatarCount(Number(event.target.value));
                setAvatarResults([]);
                setAvatarErrors([]);
              }}>
                <option value={1}>1</option>
                <option value={5}>5</option>
                <option value={10}>10</option>
                <option value={30}>30</option>
                <option value={60}>60</option>
              </select>
            </label>
            <details className="rounded-[12px] border border-border px-3 py-2.5">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{t("Optional creative direction")}</summary>
              <textarea value={avatarBrief} maxLength={1000} disabled={avatarBusy} onChange={(event) => {
                avatarRequestKeyRef.current = "";
                clearPersistedRequestKey(AVATAR_REQUEST_STORAGE_KEY);
                setAvatarRecoveryReady(false);
                setAvatarBrief(event.target.value);
                setAvatarResults([]);
                setAvatarErrors([]);
              }} rows={3} placeholder={t("You may write this in any language")} className="mt-3 w-full resize-y rounded-[10px] border border-border bg-transparent px-3 py-2.5 text-sm leading-5 outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:opacity-60" />
            </details>
          </div>

          {avatarRecoveryReady && (
            <div role="status" className="mt-4 flex items-start gap-2 rounded-[12px] border border-[#8290FF]/25 bg-[#7484FF]/[0.08] p-3 text-xs leading-5 text-[#C6CCFF] [.light_&]:text-[#4057B6]">
              <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t("An interrupted batch was restored. Use the button below to resume or check it without creating a duplicate request.")}
            </div>
          )}

          {avatarErrors.length > 0 && (
            <div role="alert" className="mt-4 rounded-[12px] border border-amber-400/25 bg-amber-400/[0.06] p-3 text-xs leading-5 text-amber-100 [.light_&]:text-amber-800">
              {groupedAvatarErrors.map((error, index) => <div key={`${error.index}-${index}`} className="flex gap-2"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{error.message}{error.count > 1 && <span className="ml-1 font-semibold">×{error.count}</span>}</span></div>)}
            </div>
          )}

          <button type="button" disabled={!canGenerateAvatar || avatarBusy} onClick={() => void generateAvatarBundles()} data-spatial-primary className="mt-5 inline-flex min-h-10 w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {avatarBusy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {t(
              avatarBusy
                ? "Generating {count} profile bundles..."
                : avatarRecoveryReady
                  ? "Resume / check avatar batch"
                  : "Generate avatar + name + bio",
              { count: avatarCount },
            )}
          </button>

          {avatarResults.length > 0 && (
            <div role="status" className="mt-5 grid gap-3 sm:grid-cols-2">
              {avatarResults.map((bundle) => {
                const url = avatarUrl(bundle.avatar);
                return (
                  <article key={bundle.avatar.id} data-spatial-inset className="overflow-hidden rounded-[16px] border border-border">
                    {url && <Image src={url} alt={t("Generated avatar preview")} width={1024} height={1024} unoptimized className="aspect-square h-auto w-full object-cover" />}
                    <div className="p-3.5">
                      <div className="text-sm font-semibold">{bundle.identity.displayName}</div>
                      <div className="mt-1 text-[11px] font-medium uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">{bundle.identity.themeLabel || bundle.identity.contentLane}</div>
                      <p className="mt-2 text-xs leading-5 text-muted-foreground">{bundle.identity.bio}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {url && <a href={url} download={`${downloadStem(bundle.identity.displayName)}-avatar.png`} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-medium"><Download className="h-3.5 w-3.5" />{t("PNG")}</a>}
                        <button type="button" onClick={() => void copyToClipboard(bundle.identity.displayName, t("Display name copied"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-medium"><Copy className="h-3.5 w-3.5" />{t("Name")}</button>
                        <button type="button" onClick={() => void copyToClipboard(bundle.identity.bio, t("Bio copied"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-medium"><Copy className="h-3.5 w-3.5" />{t("Bio")}</button>
                        <button type="button" onClick={() => void copyToClipboard(`${bundle.identity.displayName}\n${bundle.identity.bio}`, t("Profile bundle copied"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-medium"><Copy className="h-3.5 w-3.5" />{t("Bundle")}</button>
                      </div>
                    </div>
                  </article>
                );
              })}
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
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("Generate unique platform-ready copy automatically, or guide it with a topic in any language.")}</p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 rounded-[12px] border border-border p-1" role="group" aria-label={t("Copy generation mode")}>
            {(["brand-auto", "guided"] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={copyMode === mode} disabled={copyBusy} onClick={() => {
                setCopyMode(mode);
                copyRequestKeyRef.current = "";
                clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
                setCopyRecoveryReady(false);
                setCopyResults([]);
                setCopyErrors([]);
              }} className={cn("rounded-[9px] px-3 py-2 text-xs font-semibold transition-colors", copyMode === mode ? "bg-[#7484FF] text-white" : "text-muted-foreground hover:text-foreground")}>
                {t(mode === "brand-auto" ? "Brand automatic" : "Use a topic")}
              </button>
            ))}
          </div>

          {copyMode === "brand-auto" ? (
            <div data-spatial-inset className="mt-4 rounded-[14px] border border-border p-4 text-sm leading-6 text-muted-foreground">
              {t("No prompt needed. ParkourForge rotates through the selected company's approved content lanes and avoids previous captions and hashtag sets.")}
            </div>
          ) : (
            <label className="mt-4 grid gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("Video topic or angle")}</span>
              <textarea value={topic} maxLength={5000} disabled={copyBusy} onChange={(event) => {
                setTopic(event.target.value);
                copyRequestKeyRef.current = "";
                clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
                setCopyRecoveryReady(false);
                setCopyResults([]);
              }} rows={5} placeholder={t("A short phrase is enough. Chinese and other languages are supported.")} className="w-full resize-y rounded-[10px] border border-border bg-transparent px-3 py-2.5 text-sm leading-5 outline-none focus-visible:border-[#8492FF]/70 focus-visible:ring-2 focus-visible:ring-[#7484FF]/25 disabled:opacity-60" />
            </label>
          )}

          <label className="mt-4 grid max-w-[150px] gap-2 text-xs font-medium text-muted-foreground">
            <span>{t("Copy quantity")}</span>
            <select className={INPUT_CLASS} value={copyCount} disabled={copyBusy} onChange={(event) => {
              copyRequestKeyRef.current = "";
              clearPersistedRequestKey(COPY_REQUEST_STORAGE_KEY);
              setCopyRecoveryReady(false);
              setCopyCount(Number(event.target.value));
              setCopyResults([]);
              setCopyErrors([]);
            }}>
              <option value={1}>1</option>
              <option value={5}>5</option>
              <option value={10}>10</option>
              <option value={30}>30</option>
              <option value={60}>60</option>
            </select>
          </label>

          {copyRecoveryReady && (
            <div role="status" className="mt-4 flex items-start gap-2 rounded-[12px] border border-[#8290FF]/25 bg-[#7484FF]/[0.08] p-3 text-xs leading-5 text-[#C6CCFF] [.light_&]:text-[#4057B6]">
              <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t("An interrupted batch was restored. Use the button below to resume or check it without creating a duplicate request.")}
            </div>
          )}

          {copyErrors.length > 0 && (
            <div role="alert" className="mt-4 rounded-[12px] border border-amber-400/25 bg-amber-400/[0.06] p-3 text-xs leading-5 text-amber-100 [.light_&]:text-amber-800">
              {groupedCopyErrors.map((error, index) => <div key={`${error.index}-${index}`} className="flex gap-2"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{error.message}{error.count > 1 && <span className="ml-1 font-semibold">×{error.count}</span>}</span></div>)}
            </div>
          )}

          <button type="button" disabled={!canGenerateCopy || copyBusy} onClick={() => void generateCopyBatch()} data-spatial-primary className="mt-5 inline-flex min-h-10 w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {copyBusy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {t(copyBusy ? "Generating caption bundles..." : copyRecoveryReady ? "Resume / check copy batch" : "Generate caption and hashtags")}
          </button>

          {copyResults.length > 0 && (
            <div role="status" className="mt-5 grid gap-3">
              <div className="flex justify-end">
                <button type="button" onClick={downloadCopyResultsTxt} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium">
                  <Download className="h-3.5 w-3.5" />
                  {t("Download all (.txt)")}
                </button>
              </div>
              {copyResults.map((copy) => (
                <article key={copy.id} data-spatial-inset className="rounded-[16px] border border-border p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-xs font-semibold uppercase tracking-[0.1em] text-[#9FACFF] [.light_&]:text-[#4E63C6]">{t(copyMode === "brand-auto" ? "Brand automatic" : "Guided copy")}</div>
                    <button type="button" onClick={() => void copyToClipboard(copyFullText(copy), t("Copied caption and hashtags"))} data-spatial-control data-spatial-button="glass" className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium"><Copy className="h-3.5 w-3.5" />{t("Copy all")}</button>
                  </div>
                  <div className="mt-3 text-sm leading-6 whitespace-pre-wrap">{copy.captionBody}</div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(copy.hashtags ?? []).map((hashtag) => <span key={hashtag} className="rounded-full border border-[#8290FF]/25 bg-[#7484FF]/[0.08] px-2.5 py-1 text-xs text-[#B8C0FF] [.light_&]:text-[#4057B6]">{hashtag.startsWith("#") ? hashtag : `#${hashtag}`}</span>)}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      <section data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
        <h2 className="text-base font-semibold">{t("Recent publishing assets")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("Reuse or download the latest assets created in this workspace.")}</p>
        <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold"><ImageIcon className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />{t("Recent profile bundles")}</div>
            {recentBundles.length > 0 ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {recentBundles.slice(0, 4).map((bundle) => {
                  const url = avatarUrl(bundle.avatar);
                  return (
                    <article key={bundle.avatar.id} data-spatial-inset className="overflow-hidden rounded-[14px] border border-border">
                      {url ? <Image src={url} alt="" width={320} height={320} unoptimized className="aspect-square h-auto w-full object-cover" /> : <div className="grid aspect-square place-items-center border-b border-border text-muted-foreground"><ImageIcon className="h-5 w-5" /></div>}
                      <div className="p-3">
                        <div className="truncate text-xs font-semibold">{bundle.identity.displayName}</div>
                        <div className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{bundle.identity.bio}</div>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="truncate text-[10px] text-muted-foreground">{formatDate(bundle.avatar.createdAt)}</span>
                          {url && <a href={url} download data-spatial-control data-spatial-button="glass" title={t("Download PNG")} aria-label={t("Download PNG")} className="grid h-8 w-8 shrink-0 place-items-center"><Download className="h-3.5 w-3.5" /></a>}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : <div data-spatial-inset className="mt-3 rounded-[14px] border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No profile bundles generated here yet.")}</div>}
          </div>

          <div>
            <div className="flex items-center gap-2 text-sm font-semibold"><Hash className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />{t("Recent captions and hashtags")}</div>
            {recentCopy.length > 0 ? (
              <div className="mt-3 grid gap-3">
                {recentCopy.slice(0, 4).map((copy) => (
                  <article key={copy.id} data-spatial-inset className="rounded-[14px] border border-border p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-xs font-medium leading-5">{copy.captionBody || t("Caption unavailable")}</div>
                        <div className="mt-2 truncate text-[11px] text-muted-foreground">{copy.platform} · {formatDate(copy.generatedAt)}</div>
                      </div>
                      <button type="button" onClick={() => void copyToClipboard(copyFullText(copy), t("Copied caption and hashtags"))} data-spatial-control data-spatial-button="glass" title={t("Copy all")} aria-label={t("Copy all")} className="grid h-8 w-8 shrink-0 place-items-center"><Copy className="h-3.5 w-3.5" /></button>
                    </div>
                  </article>
                ))}
              </div>
            ) : <div data-spatial-inset className="mt-3 rounded-[14px] border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No captions or hashtags generated here yet.")}</div>}
          </div>
        </div>
      </section>
    </div>
  );
}
