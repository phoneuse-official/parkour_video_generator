import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { VISIBLE_COMPANY_CONFIGS, getCompanyConfig, type CompanyId } from "@/config/brand";
import { listCompanyCharacterReferences } from "@/lib/companyCharacterAssets";
import { GENERATED_ACCOUNT_AVATARS_DIR } from "@/lib/generatedPaths";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import {
  generatePublishingProfileAvatar,
  generatePublishingProfileBundles,
  generatePublishingProfileCopy,
  generatePublishingProfileCopyBatch,
  publishingAssetProfileKey,
} from "@/lib/publishingAssetGeneration";
import {
  getPublishingProfileAvatar,
  getPublishingAssetProfile,
  listPublishingAssetProfiles,
  listPublishingProfileAvatars,
  listPublishingProfileCopyAssets,
  listPublishingProfileIdentityBundles,
  type PublishingPlatform,
  type PublishingProfileAvatarAsset,
  type PublishingProfileCopyAsset,
  type PublishingProfileIdentityBundle,
} from "@/lib/publishingStore";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function guard(request: Request): Promise<Response | null> {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) return proxied;
  return requireWorkerProxyAuthForLocalFallback(request);
}

function platform(value: unknown): PublishingPlatform | null {
  return value === "tiktok" || value === "instagram" || value === "youtube" ? value : null;
}

function requiredText(value: unknown, label: string, minimum: number, maximum: number): string {
  const text = typeof value === "string" ? value.normalize("NFKC").trim() : "";
  if (text.length < minimum || text.length > maximum) {
    throw new Error(`${label} must contain ${minimum} to ${maximum} characters.`);
  }
  return text;
}

function language(value: unknown): string {
  const result = typeof value === "string" && value.trim() ? value.trim() : "en";
  if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(result)) {
    throw new Error("language must be a short language code such as en or zh.");
  }
  return result;
}

function boundedCount(value: unknown, maximum: number): number {
  const count = typeof value === "number" ? value : Number.NaN;
  if (!Number.isInteger(count) || count < 1 || count > maximum) {
    throw new Error(`count must be an integer from 1 to ${maximum}.`);
  }
  return count;
}

function requestKey(value: unknown): string {
  const key = typeof value === "string" ? value.normalize("NFKC").trim() : "";
  if (!/^[a-zA-Z0-9:_-]{8,160}$/.test(key)) {
    throw new Error("requestKey must contain 8 to 160 letters, numbers, colons, underscores, or hyphens.");
  }
  return key;
}

function avatarDownloadHref(id: string): string {
  return `/api/publishing/assets?avatarId=${encodeURIComponent(id)}`;
}

function characterPreviewHref(companyId: string, referenceId: string): string {
  const query = new URLSearchParams({ characterCompanyId: companyId, characterReferenceId: referenceId });
  return `/api/publishing/assets?${query.toString()}`;
}

function selectedMetadata(
  metadata: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys.flatMap((key) => metadata[key] === undefined ? [] : [[key, metadata[key]]]),
  );
}

function publicAvatar(asset: PublishingProfileAvatarAsset) {
  return {
    id: asset.id,
    profileKey: asset.profileKey,
    companyId: asset.companyId,
    status: asset.status,
    provider: asset.provider,
    model: asset.model,
    metadata: selectedMetadata(asset.metadata, [
      "profileLabel",
      "platform",
      "vertical",
      "language",
      "characterKind",
      "characterReferenceId",
      "characterReferenceLabel",
      "characterReferenceSource",
      "brandName",
      "brandKitId",
      "brandLockMode",
      "brandLockCompliance",
      "visualQaModel",
      "displayName",
      "bio",
      "companyThemeKey",
      "themeLabel",
      "contentLane",
      "compositionKey",
      "visualSignature",
    ]),
    createdAt: asset.createdAt,
    downloadHref: avatarDownloadHref(asset.id),
  };
}

function publicCopy(asset: PublishingProfileCopyAsset) {
  return {
    id: asset.id,
    profileKey: asset.profileKey,
    companyId: asset.companyId,
    platform: asset.platform,
    vertical: asset.vertical,
    language: asset.language,
    captionBody: asset.captionBody,
    hashtags: asset.hashtags,
    fullText: asset.fullText,
    generator: asset.generator,
    metadata: selectedMetadata(asset.metadata, ["profileLabel", "model", "copyMode"]),
    generatedAt: asset.generatedAt,
  };
}

function publicIdentityBundle(bundle: PublishingProfileIdentityBundle) {
  return {
    id: bundle.id,
    batchKey: bundle.batchKey,
    batchOrdinal: bundle.batchOrdinal,
    status: bundle.status,
    profileKey: bundle.profileKey,
    avatarAssetId: bundle.avatarAssetId,
    companyId: bundle.companyId,
    platform: bundle.platform,
    language: bundle.language,
    displayName: bundle.displayName,
    bio: bundle.bio,
    themeKey: bundle.themeKey,
    themeLabel: bundle.themeLabel,
    visualSignature: bundle.visualSignature,
    characterReferenceId: bundle.characterReferenceId,
    attemptCount: bundle.attemptCount,
    metadata: selectedMetadata(bundle.metadata, [
      "identityGenerator",
      "identityModel",
      "identityPromptVersion",
      "imagePromptVersion",
      "characterKind",
      "compositionKey",
      "avatarProvider",
      "avatarModel",
      "visualQaModel",
    ]),
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
    readyAt: bundle.readyAt,
  };
}

async function readAvatarBytes(asset: PublishingProfileAvatarAsset): Promise<Buffer> {
  const candidate = path.resolve(asset.filePath);
  const info = await lstat(candidate).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) throw new Error("Avatar file is unavailable.");
  const root = await realpath(GENERATED_ACCOUNT_AVATARS_DIR).catch(() => path.resolve(GENERATED_ACCOUNT_AVATARS_DIR));
  const resolved = await realpath(candidate).catch(() => "");
  if (!resolved || !resolved.startsWith(`${root}${path.sep}`)) throw new Error("Avatar file is outside the generated avatar directory.");
  return readFile(resolved);
}

export async function GET(request: NextRequest) {
  const denied = await guard(request);
  if (denied) return denied;

  const avatarId = request.nextUrl.searchParams.get("avatarId")?.trim();
  if (avatarId) {
    if (!/^[0-9a-f-]{36}$/i.test(avatarId)) {
      return NextResponse.json({ error: "Invalid avatarId." }, { status: 400 });
    }
    const avatar = getPublishingProfileAvatar(avatarId);
    if (!avatar) {
      return NextResponse.json({ error: "Avatar not found." }, { status: 404 });
    }
    try {
      return new Response(new Uint8Array(await readAvatarBytes(avatar)), {
        headers: {
          "Content-Type": "image/png",
          "Content-Disposition": `inline; filename="publishing-avatar-${avatar.id.slice(0, 8)}.png"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 404 });
    }
  }

  const characterCompanyId = request.nextUrl.searchParams.get("characterCompanyId")?.trim();
  const characterReferenceId = request.nextUrl.searchParams.get("characterReferenceId")?.trim();
  if (characterCompanyId || characterReferenceId) {
    const company = getCompanyConfig(characterCompanyId);
    if (
      !company ||
      !VISIBLE_COMPANY_CONFIGS.some((candidate) => candidate.id === company.id) ||
      !characterReferenceId
    ) {
      return NextResponse.json({ error: "Character reference not found." }, { status: 404 });
    }
    const reference = (await listCompanyCharacterReferences(company.id))
      .find((candidate) => candidate.id === characterReferenceId);
    if (!reference) return NextResponse.json({ error: "Character reference not found." }, { status: 404 });
    try {
      const info = await lstat(reference.assetPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Character reference is unavailable.");
      const extension = path.extname(reference.assetPath).toLowerCase();
      const contentType = extension === ".webp"
        ? "image/webp"
        : extension === ".jpg" || extension === ".jpeg"
          ? "image/jpeg"
          : "image/png";
      return new Response(new Uint8Array(await readFile(reference.assetPath)), {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return NextResponse.json({ error: "Character reference is unavailable." }, { status: 404 });
    }
  }

  const catalogs = await Promise.all(VISIBLE_COMPANY_CONFIGS.map(async (company) => ({
    company,
    references: await listCompanyCharacterReferences(company.id),
  })));
  return NextResponse.json({
    companies: catalogs.map(({ company, references }) => ({
      id: company.id,
      name: company.name,
      availableCharacterCount: references.length,
    })),
    characters: catalogs.flatMap(({ references }) => references.map((reference) => ({
      id: reference.id,
      companyId: reference.companyId,
      kind: reference.kind,
      label: reference.label,
      description: reference.description,
      source: reference.source,
      previewHref: characterPreviewHref(reference.companyId, reference.id),
    }))),
    profiles: listPublishingAssetProfiles({ limit: 500 }),
    // The workspace filters by company/platform client-side. Keep a broad but
    // bounded window so activity from another brand cannot hide this brand's
    // most recent assets before that filter runs.
    recentAvatars: listPublishingProfileAvatars({ limit: 1_000 }).map(publicAvatar),
    recentCopy: listPublishingProfileCopyAssets({ limit: 1_000 }).map(publicCopy),
    recentBundles: listPublishingProfileIdentityBundles({ limit: 100 }).map(publicIdentityBundle),
  });
}

async function post(request: NextRequest) {
  const denied = await guard(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  let generationStarted = false;
  try {
    const action = typeof body.action === "string" ? body.action : "";
    const company = getCompanyConfig(body.companyId);
    if (!company || !VISIBLE_COMPANY_CONFIGS.some((candidate) => candidate.id === company.id)) {
      throw new Error("A visible companyId is required.");
    }
    const resolvedPlatform = platform(body.platform);
    if (!resolvedPlatform) throw new Error("platform must be tiktok, instagram, or youtube.");

    if (action === "generate-profile-bundles") {
      const characterReferenceId = requiredText(body.characterReferenceId, "characterReferenceId", 1, 120);
      const referenceExists = (await listCompanyCharacterReferences(company.id))
        .some((reference) => reference.id === characterReferenceId);
      if (!referenceExists) throw new Error("The selected company character reference is unavailable.");
      const count = boundedCount(body.count, 60);
      const resolvedLanguage = language(body.language);
      const resolvedRequestKey = requestKey(body.requestKey);
      generationStarted = true;
      const result = await generatePublishingProfileBundles({
        companyId: company.id as CompanyId,
        platform: resolvedPlatform,
        language: resolvedLanguage,
        characterReferenceId,
        count,
        requestKey: resolvedRequestKey,
        brief: typeof body.brief === "string" ? body.brief.normalize("NFKC").trim().slice(0, 1000) : undefined,
      });
      const bundles = result.bundles.map((bundle) => ({
        bundleId: bundle.bundleId,
        batchKey: bundle.batchKey,
        index: bundle.index,
        profile: bundle.profile,
        identity: bundle.identity,
        avatar: publicAvatar(bundle.avatar),
      }));
      const pending = result.errors.filter((error) => error.code === "bundle_in_progress").length;
      const failed = result.errors.length - pending;
      return NextResponse.json({
        batch: {
          id: result.batchKey,
          status: pending > 0 ? "running" : failed === 0 ? "completed" : bundles.length > 0 ? "partial" : "failed",
          requested: result.requested,
          completed: bundles.length,
          pending,
          failed,
        },
        bundles,
        errors: result.errors,
      });
    }

    if (action === "generate-copy-batch") {
      const mode = body.mode === "brand-auto" || body.mode === "guided" ? body.mode : null;
      if (!mode) throw new Error("mode must be brand-auto or guided.");
      const count = boundedCount(body.count, 60);
      const resolvedLanguage = language(body.language);
      const resolvedRequestKey = requestKey(body.requestKey);
      const topic = typeof body.topic === "string" ? body.topic.normalize("NFKC").trim().slice(0, 5000) : "";
      if (mode === "guided" && !topic) throw new Error("topic must contain at least 1 character in guided mode.");
      generationStarted = true;
      const result = await generatePublishingProfileCopyBatch({
        companyId: company.id as CompanyId,
        platform: resolvedPlatform,
        language: resolvedLanguage,
        mode,
        topic,
        count,
        requestKey: resolvedRequestKey,
      });
      const copies = result.copies.map(publicCopy);
      const errors = result.errors.map((error) => ({
        index: error.index,
        code: error.code,
        message: error.code === "copy_batch_in_progress"
          ? "This caption batch is still running. Retry with the same request."
          : "One caption and hashtag bundle could not be generated uniquely. Retry with the same request.",
      }));
      const pending = errors.filter((error) => error.code === "copy_batch_in_progress").length;
      const failed = errors.length - pending;
      return NextResponse.json({
        batch: {
          id: resolvedRequestKey,
          status: pending > 0 ? "running" : failed === 0 ? "completed" : copies.length > 0 ? "partial" : "failed",
          requested: count,
          completed: copies.length,
          pending,
          failed,
        },
        copies,
        errors,
        profile: result.profile,
      });
    }

    if (action !== "generate-avatar" && action !== "generate-copy") {
      throw new Error("Unknown action.");
    }

    const profileLabel = requiredText(body.profileLabel, "profileLabel", 1, 80);
    const vertical = requiredText(body.vertical, "vertical", 3, 160);
    const resolvedLanguage = language(body.language);
    const derivedProfileKey = publishingAssetProfileKey({
      companyId: company.id,
      platform: resolvedPlatform,
      profileLabel,
      vertical,
      language: resolvedLanguage,
    });
    const requestedProfileKey = typeof body.profileKey === "string"
      ? body.profileKey.normalize("NFKC").trim().toLowerCase()
      : "";
    if (requestedProfileKey && requestedProfileKey !== derivedProfileKey) {
      throw new Error("profileKey does not match the selected profile identity.");
    }
    const profileKey = requestedProfileKey || derivedProfileKey;
    const profile = {
      companyId: company.id as CompanyId,
      profileKey,
      profileLabel,
      platform: resolvedPlatform,
      vertical,
      language: resolvedLanguage,
    };

    if (action === "generate-avatar") {
      const characterReferenceId = requiredText(body.characterReferenceId, "characterReferenceId", 1, 120);
      const referenceExists = (await listCompanyCharacterReferences(company.id))
        .some((reference) => reference.id === characterReferenceId);
      if (!referenceExists) throw new Error("The selected company character reference is unavailable.");
      generationStarted = true;
      const avatar = await generatePublishingProfileAvatar({
        ...profile,
        characterReferenceId,
        brief: typeof body.brief === "string" ? body.brief.slice(0, 1000) : undefined,
      });
      return NextResponse.json({
        avatar: publicAvatar(avatar),
        downloadHref: avatarDownloadHref(avatar.id),
        profile: getPublishingAssetProfile(profileKey),
      });
    }
    if (action === "generate-copy") {
      const topic = requiredText(body.topic, "topic", 1, 5000);
      generationStarted = true;
      const copy = await generatePublishingProfileCopy({
        ...profile,
        topic,
        audience: typeof body.audience === "string" ? body.audience.slice(0, 500) : undefined,
      });
      return NextResponse.json({ copy: publicCopy(copy), profile: getPublishingAssetProfile(profileKey) });
    }
    throw new Error("Unknown action.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/requestKey is already bound to a different/i.test(message)) {
      return NextResponse.json({ error: "requestKey is already bound to a different batch payload." }, { status: 409 });
    }
    if (!generationStarted) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    console.error("[publishing-assets] generation failed", error);
    return NextResponse.json({
      error: body.action === "generate-avatar" || body.action === "generate-profile-bundles"
        ? "Avatar generation failed. Check the worker/provider status, then retry."
        : "Caption and hashtag generation failed. Check the worker/provider status, then retry.",
    }, { status: 500 });
  }
}

export const POST = auditedOperatorRoute(post);
