import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { getCompanyConfig, type CompanyId } from "@/config/brand";
import { assertTransparentCharacterAsset, composeBrandLockedAvatar } from "@/lib/brandLockedAvatar";
import {
  listCompanyCharacterReferences,
  selectCompanyCharacterReference,
  type AvatarCharacterKind,
  type CompanyCharacterReference,
} from "@/lib/companyCharacterAssets";
import { GENERATED_ACCOUNT_AVATARS_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import {
  generateImageWithOpenAI,
  openaiStructuredOutput,
} from "@/lib/openai";
import {
  assertPublishingAssetProfileBinding,
  getPublicationTask,
  getPublishingAccount,
  listAccountAvatars,
  listPublishingCopyAssets,
  listPublishingProfileCopyAssets,
  normalizePublishingHashtags,
  publishingCopyConflicts,
  publishingProfileCopyConflicts,
  registerAccountAvatar,
  registerPublishingProfileAvatar,
  reservePublishingCopyAsset,
  reservePublishingProfileCopyAsset,
  type AccountAvatarAsset,
  type PublishingCopyAsset,
  type PublishingPlatform,
  type PublishingProfileAvatarAsset,
  type PublishingProfileCopyAsset,
} from "@/lib/publishingStore";

const COPY_PROMPT_VERSION = "publishing-copy-v1";
const AVATAR_PROMPT_VERSION = "account-avatar-brand-lock-v2";
const HASHTAG_TARGET = 10;

type CopyCandidate = {
  captionBody: string;
  hashtags: string[];
};

type CopyGenerationResponse = {
  candidates: CopyCandidate[];
};

export type PublishingAssetProfile = {
  companyId: CompanyId;
  profileKey: string;
  profileLabel: string;
  platform: PublishingPlatform;
  vertical: string;
  language: string;
};

type CopyContext = PublishingAssetProfile & {
  sourceText: string;
  audience: string;
  voice: string;
  seedKey: string;
  scope: "account" | "profile";
  recentCopy: Array<{ captionBody: string; hashtags: string[] }>;
};

export function publishingAssetProfileKey(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  profileLabel: string;
  vertical: string;
  language: string;
}): string {
  const label = input.profileLabel
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/\s+/g, " ");
  if (label.length < 1 || label.length > 80) {
    throw new Error("profileLabel must contain 1 to 80 characters.");
  }
  const vertical = input.vertical.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (vertical.length < 1 || vertical.length > 160) {
    throw new Error("vertical must contain 1 to 160 characters.");
  }
  const language = input.language.normalize("NFKC").trim().toLowerCase();
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(language)) {
    throw new Error("language must be a short BCP 47-style language tag.");
  }
  const digest = createHash("sha256")
    .update(`${input.companyId}\n${input.platform}\n${label}\n${vertical}\n${language}`)
    .digest("hex")
    .slice(0, 20);
  return `asset-profile:${input.companyId}:${input.platform}:${digest}`;
}

function compact(value: unknown, max = 1600): string {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (value === undefined || value === null) return "";
  try { return JSON.stringify(value).slice(0, max); } catch { return ""; }
}

function accountString(account: ReturnType<typeof getPublishingAccount>, key: string): string {
  const value = account?.metadata[key];
  return typeof value === "string" ? value.trim() : "";
}

function accountVertical(account: NonNullable<ReturnType<typeof getPublishingAccount>>): string {
  return account.vertical.trim() || accountString(account, "vertical") || "brand education and entertainment";
}

function accountLanguage(account: NonNullable<ReturnType<typeof getPublishingAccount>>): string {
  return accountString(account, "language") || "en";
}

function copySourceText(task: NonNullable<ReturnType<typeof getPublicationTask>>): string {
  const metadata = task.artifact?.metadata ?? {};
  return [
    task.artifact?.title,
    metadata.hook,
    metadata.script,
    metadata.summary,
    metadata.caption,
  ].map((value) => compact(value)).filter(Boolean).join("\n\n").slice(0, 5000);
}

function taskCopyContext(task: NonNullable<ReturnType<typeof getPublicationTask>>): CopyContext {
  const account = task.account ?? getPublishingAccount(task.accountId);
  if (!account) throw new Error(`Publishing account not found: ${task.accountId}`);
  const company = getCompanyConfig(task.companyId);
  if (!company) throw new Error(`Company configuration not found: ${task.companyId}`);
  return {
    companyId: company.id,
    profileKey: account.id,
    profileLabel: account.handle,
    platform: task.platform,
    vertical: accountVertical(account),
    language: accountLanguage(account),
    audience: accountString(account, "audience") || "social-first viewers interested in this vertical",
    voice: accountString(account, "voice") || company.voiceDescription,
    sourceText: copySourceText(task) || task.artifact?.title || task.artifactId,
    seedKey: task.id,
    scope: "account",
    recentCopy: listPublishingCopyAssets({ accountId: account.id, limit: 20 }),
  };
}

function copyPrompt(context: CopyContext): string {
  const company = getCompanyConfig(context.companyId);
  if (!company) throw new Error(`Company configuration not found: ${context.companyId}`);
  const history = context.recentCopy.map((asset, index) =>
    `${index + 1}. ${asset.captionBody}\n   ${asset.hashtags.join(" ")}`,
  ).join("\n");

  return [
    "Create six distinct ready-to-post social caption candidates for one vertical short video.",
    `Company: ${company.name}`,
    `Platform: ${context.platform}`,
    `Publishing profile: ${context.profileLabel}`,
    `Profile vertical: ${context.vertical}`,
    `Audience: ${context.audience}`,
    `Voice: ${context.voice}`,
    `Output language: ${context.language}`,
    "Rules:",
    "- Each captionBody must be specific to the supplied video, natural, useful, and 1-3 short sentences.",
    "- Do not invent product capabilities, numbers, news, profits, guarantees, or facts absent from the source.",
    "- captionBody must not contain hashtags. Avoid generic filler and avoid repeating any historical caption wording.",
    `- Each candidate must contain exactly ${HASHTAG_TARGET} unique hashtags: a rotating mix of broad, mid, niche, topical, and at most two brand tags.`,
    "- Hashtag combinations must differ materially from the account history; stable niche tags may repeat, but the complete set may not.",
    "- Do not put a CTA comment keyword in the caption unless the source itself explicitly requires it.",
    "Video source:",
    context.sourceText,
    history ? `Recent profile history to avoid:\n${history}` : "Recent profile history: none.",
  ].join("\n");
}

const COPY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["candidates"],
  properties: {
    candidates: {
      type: "array",
      minItems: 6,
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["captionBody", "hashtags"],
        properties: {
          captionBody: { type: "string", minLength: 20, maxLength: 700 },
          hashtags: {
            type: "array",
            minItems: HASHTAG_TARGET,
            maxItems: HASHTAG_TARGET,
            items: { type: "string", pattern: "^#[A-Za-z0-9_]+$" },
          },
        },
      },
    },
  },
} as const;

function hashNumber(value: string): number {
  return Number.parseInt(createHash("sha256").update(value).digest("hex").slice(0, 8), 16);
}

function tagFromText(value: string): string[] {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g)?.map((token) => `#${token.replace(/[^a-z0-9_]/g, "")}`) ?? [];
}

const GENERAL_TAGS = [
  "#learnontiktok", "#contentcreator", "#didyouknow", "#explained", "#deepdive",
  "#socialmedia", "#shortformvideo", "#storytelling", "#learnsomething", "#savethis",
  "#internetculture", "#creatorstrategy", "#dailyinsight", "#smartcontent", "#trendbreakdown",
  "#behindthescenes", "#howitworks", "#quicktips", "#mustknow", "#watchthis",
];

const COMPANY_TAGS: Record<string, string[]> = {
  dapital: ["#dapital", "#trading", "#cryptotwitter", "#socialtrading", "#marketinsights", "#globalmarkets", "#fintech"],
  cluely: ["#cluely", "#aitools", "#meetings", "#careertips", "#productivity", "#futureofwork"],
  interviewcoder: ["#interviewcoder", "#codinginterview", "#leetcode", "#softwareengineer", "#techtok", "#careeradvice"],
  levelsfyi: ["#levelsfyi", "#techsalary", "#salarynegotiation", "#totalcomp", "#techcareers"],
  luel: ["#luel", "#aitraining", "#datasets", "#machinelearning", "#creatorincome"],
  kled: ["#kled", "#creatorincome", "#sidehustle", "#cameraroll", "#phonehacks"],
};

function fallbackCandidate(
  context: CopyContext,
  attempt: number,
): CopyCandidate {
  const title = context.sourceText.split(/\r?\n/)[0]?.trim().slice(0, 240) || "the part everyone misses";
  const language = context.language.toLowerCase();
  const bridges = [
    "the useful part is the context most clips leave out.",
    "the obvious takeaway is not always the accurate one.",
    "one small detail changes how the whole story reads.",
    "this makes more sense once the information order is visible.",
    "the mechanism matters more than the headline.",
    "watch the sequence, not just the final result.",
    "the real lesson sits between the first claim and the outcome.",
    "this is easier to use when the moving parts are separated.",
  ];
  const endings = [
    "save this before the next scroll buries it.",
    "the useful part is in the detail most people skip.",
    "which part would you check first?",
    "keep this one nearby when the topic comes up again.",
    "small context, very different conclusion.",
    "this is the angle worth remembering.",
    "send it to the person who keeps asking about this.",
    "come back to this before making the quick assumption.",
  ];
  const zhBridges = [
    "真正有用的是大多数短视频会省略的背景。",
    "最显眼的结论不一定是最准确的结论。",
    "一个小细节会改变整件事的理解方式。",
    "把信息出现的顺序理清后，这件事就更容易看懂。",
    "机制比标题更值得记住。",
    "先看过程顺序，不要只看最后结果。",
    "真正的重点藏在最初说法和最后结果之间。",
    "把几个变量拆开看，这个方法才真正可用。",
  ];
  const zhEndings = [
    "先收藏，之后再回来验证。",
    "下次遇到同类话题时可以直接拿来对照。",
    "你会先检查哪一部分？",
    "把它留在手边，别让下一次刷新把它埋掉。",
    "补上这段背景，结论会很不一样。",
    "这是最值得记住的角度。",
    "可以发给那个一直在问这件事的人。",
    "在快速下结论之前，再回来对照一次。",
  ];
  const captionSeed = hashNumber(`${context.seedKey}:caption`);
  const bridgeIndex = (captionSeed + attempt) % bridges.length;
  const endingIndex = (Math.floor(captionSeed / bridges.length) + Math.floor(attempt / bridges.length)) % endings.length;
  const captionBody = language.startsWith("zh")
    ? `${title}。${zhBridges[bridgeIndex]}${zhEndings[endingIndex]}`
    : `${title}. ${bridges[bridgeIndex]} ${endings[endingIndex]}`;
  const pool = normalizePublishingHashtags([
    ...tagFromText(title),
    ...tagFromText(context.vertical),
    ...(COMPANY_TAGS[context.companyId] ?? []),
    ...GENERAL_TAGS,
  ]);
  const primaryBrandTag = normalizePublishingHashtags(COMPANY_TAGS[context.companyId] ?? [])[0];
  const ranked = pool
    .filter((tag) => tag !== primaryBrandTag)
    .sort((left, right) => hashNumber(`${context.seedKey}:${attempt}:${left}`) - hashNumber(`${context.seedKey}:${attempt}:${right}`));
  const hashtags = normalizePublishingHashtags([
    ...(primaryBrandTag ? [primaryBrandTag] : []),
    ...ranked,
  ]).slice(0, HASHTAG_TARGET);
  return { captionBody, hashtags };
}

function acceptableCandidate(context: CopyContext, candidate: CopyCandidate): CopyCandidate | null {
  const hashtags = normalizePublishingHashtags(candidate.hashtags);
  if (hashtags.length !== HASHTAG_TARGET) return null;
  const captionBody = candidate.captionBody.replace(/#[\p{L}\p{N}_]+/gu, "").trim();
  if (context.scope === "profile") {
    const conflicts = publishingProfileCopyConflicts({
      profileKey: context.profileKey,
      captionBody,
      hashtags,
    });
    if (
      conflicts.duplicateCaption ||
      conflicts.duplicateHashtagSet ||
      conflicts.maxRecentProfileOverlap > 0.7
    ) return null;
  } else {
    const conflicts = publishingCopyConflicts({ accountId: context.profileKey, captionBody, hashtags });
    if (
      conflicts.duplicateCaption ||
      conflicts.duplicateHashtagSet ||
      conflicts.maxRecentAccountOverlap > 0.7
    ) return null;
  }
  return { captionBody, hashtags };
}

async function createPublishingCopyCandidate(context: CopyContext): Promise<{
  candidate: CopyCandidate;
  generator: "openai" | "deterministic-fallback";
  providerError: string;
}> {
  let candidates: CopyCandidate[] = [];
  let providerError = "";
  try {
    const response = await openaiStructuredOutput<CopyGenerationResponse>({
      prompt: copyPrompt(context),
      schemaName: "publishing_copy_candidates",
      schema: COPY_SCHEMA,
      maxOutputTokens: 2200,
      temperature: 0.9,
      requestAttempts: 2,
    });
    candidates = response.candidates;
  } catch (error) {
    providerError = error instanceof Error ? error.message : String(error);
  }
  for (let attempt = 0; attempt < candidates.length + 24; attempt += 1) {
    const raw = attempt < candidates.length ? candidates[attempt]! : fallbackCandidate(context, attempt);
    const candidate = acceptableCandidate(context, raw);
    if (!candidate) continue;
    return {
      candidate,
      generator: attempt < candidates.length ? "openai" : "deterministic-fallback",
      providerError,
    };
  }
  throw new Error("Could not create a unique caption and hashtag set after bounded retries.");
}

export async function generatePublishingCopy(taskId: string): Promise<PublishingCopyAsset> {
  const task = getPublicationTask(taskId);
  if (!task) throw new Error(`Publication task not found: ${taskId}`);
  const existing = listPublishingCopyAssets({ taskId, limit: 1 })[0];
  if (existing) return existing;
  const context = taskCopyContext(task);
  const generated = await createPublishingCopyCandidate(context);
  return reservePublishingCopyAsset({
    taskId,
    vertical: context.vertical,
    language: context.language,
    captionBody: generated.candidate.captionBody,
    hashtags: generated.candidate.hashtags,
    generator: generated.generator,
    promptVersion: COPY_PROMPT_VERSION,
    metadata: generated.providerError ? { providerError: generated.providerError.slice(0, 500) } : {},
  });
}

export async function generatePublishingProfileCopy(input: PublishingAssetProfile & {
  topic: string;
  audience?: string;
}): Promise<PublishingProfileCopyAsset> {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const topic = input.topic.normalize("NFKC").trim().slice(0, 5000);
  if (topic.length < 12) throw new Error("topic must contain at least 12 characters.");
  assertPublishingAssetProfileBinding(input);
  const recentCopy = listPublishingProfileCopyAssets({ profileKey: input.profileKey, limit: 20 });
  const generationKey = crypto.randomUUID();
  const sourceHash = createHash("sha256").update(topic).digest("hex");
  const context: CopyContext = {
    ...input,
    sourceText: topic,
    audience: input.audience?.trim() || "social-first viewers interested in this vertical",
    voice: company.voiceDescription,
    seedKey: `${input.profileKey}:${sourceHash}:${generationKey}`,
    scope: "profile",
    recentCopy,
  };
  const generated = await createPublishingCopyCandidate(context);
  return reservePublishingProfileCopyAsset({
    ...input,
    generationKey,
    sourceText: topic,
    captionBody: generated.candidate.captionBody,
    hashtags: generated.candidate.hashtags,
    generator: generated.generator,
    promptVersion: COPY_PROMPT_VERSION,
    metadata: {
      profileLabel: input.profileLabel,
      topic,
      model: process.env.OPENAI_STRUCTURED_MODEL || "gpt-4.1-mini",
      ...(generated.providerError ? { providerError: generated.providerError.slice(0, 500) } : {}),
    },
  });
}

function avatarPalette(companyId: string): string {
  if (companyId === "dapital") return "black, premium gold, restrained electric green and blue accents";
  if (companyId === "cluely") return "soft sky blue, white, navy, and a small warm accent";
  if (companyId === "interviewcoder") return "black, white, cobalt blue, and restrained neon accents";
  return "brand-aware dark neutrals with two distinctive accent colors";
}

const AVATAR_VISUAL_SIGNATURES = [
  "an asymmetric orbit of small symbols with one bright upper-right accent",
  "a restrained radial network with a subtle lower-left glow",
  "two layered arcs with sparse edge markers and a calm center",
  "a diagonal constellation of niche symbols with generous negative space",
  "a clean halo system with three unevenly spaced edge accents",
  "a split-depth backdrop with one soft geometric frame and small corner motifs",
];

function metadataString(metadata: Record<string, unknown> | undefined, key: string): string {
  const value = metadata?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function characterKind(value: unknown): AvatarCharacterKind | undefined {
  return value === "peter" || value === "stewie" ? value : undefined;
}

function avatarBackgroundPrompt(
  profile: PublishingAssetProfile,
  reference: CompanyCharacterReference,
  brief?: string,
): string {
  const company = getCompanyConfig(profile.companyId);
  if (!company) throw new Error(`Company configuration not found: ${profile.companyId}`);
  const custom = brief?.trim();
  const visualSignature = AVATAR_VISUAL_SIGNATURES[hashNumber(`${profile.profileKey}:avatar-signature`) % AVATAR_VISUAL_SIGNATURES.length]!;
  return [
    "Use case: stylized-concept",
    "Asset type: background-only layer for a 1024x1024 social-media account avatar.",
    `Primary request: create one distinctive background for the ${profile.profileLabel} publishing profile in the ${profile.vertical} vertical.`,
    `Brand context: ${company.name}. Approved foreground will be ${reference.label}; do not draw or imitate that character.`,
    custom ? `Account art direction: ${custom}` : "Account art direction: confident, curious, smart, and slightly playful.",
    `Account-specific visual signature: ${visualSignature}. Keep this signature distinct from sibling accounts, but do not render the account handle or seed as text.`,
    `Scene/backdrop: clean premium backdrop with 3-5 small abstract or symbolic elements related to ${profile.vertical}; keep the central and lower safe area calm for a foreground cutout.`,
    "Composition/framing: square canvas, edge-weighted details, circular-crop safe, strong separation behind the future foreground.",
    `Color palette: ${avatarPalette(profile.companyId)}.`,
    "Lighting/mood: premium editorial illustration, optimistic, high-contrast, and uncluttered.",
    "Constraints: background only. No people, characters, faces, bodies, silhouettes, hands, clothing, products, fake UI, numeric claims, or profit claims.",
    "Avoid: words, letters, logos, wordmarks, watermarks, signatures, tiny unreadable details, money rain, and guaranteed-profit imagery.",
  ].join("\n");
}

function avatarPipelinePrompt(input: {
  backgroundPrompt: string;
  reference: CompanyCharacterReference;
  referenceHash: string;
}): string {
  return [
    "Avatar pipeline: account-avatar-brand-lock-v2",
    "Stage 1 — generated background only:",
    input.backgroundPrompt,
    "Stage 2 — deterministic approved foreground:",
    `Character reference: ${input.reference.id} (${input.reference.label}, ${input.reference.kind}).`,
    `Reference SHA-256: ${input.referenceHash}.`,
    `Brand clothing contract: ${input.reference.clothingContract}`,
    "Enforcement: composite the approved transparent source as the foreground after generation. The image model never redraws the character, clothing, logo, wordmark, or props.",
  ].join("\n");
}

function safeFileStem(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "account";
}

type GeneratedAvatarFile = {
  bytes: Buffer;
  filePath: string;
  href: string;
  prompt: string;
  metadata: Record<string, unknown>;
};

async function createBrandLockedAvatarFile(input: {
  profile: PublishingAssetProfile;
  reference: CompanyCharacterReference;
  brief?: string;
}): Promise<GeneratedAvatarFile> {
  const referenceBytes = await readFile(input.reference.assetPath);
  await assertTransparentCharacterAsset(referenceBytes, input.reference.label);
  await mkdir(GENERATED_ACCOUNT_AVATARS_DIR, { recursive: true });
  await access(GENERATED_ACCOUNT_AVATARS_DIR, constants.W_OK);
  const referenceHash = createHash("sha256").update(referenceBytes).digest("hex");
  const backgroundPrompt = avatarBackgroundPrompt(input.profile, input.reference, input.brief);
  const background = await generateImageWithOpenAI(backgroundPrompt, {
    size: "1024x1024",
    requestAttempts: 2,
  });
  const composed = await composeBrandLockedAvatar({
    background,
    foreground: referenceBytes,
    characterKind: input.reference.kind,
    characterLabel: input.reference.label,
  });
  const bytes = composed.bytes;
  const prompt = avatarPipelinePrompt({ backgroundPrompt, reference: input.reference, referenceHash });
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const filename = `${safeFileStem(input.profile.profileKey)}-${digest}-${crypto.randomUUID().slice(0, 8)}.png`;
  const filePath = path.join(GENERATED_ACCOUNT_AVATARS_DIR, filename);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, bytes, { mode: 0o600 });
  await rename(tempPath, filePath);
  return {
    bytes,
    filePath,
    href: generatedAssetUrl("account-avatars", filename),
    prompt,
    metadata: {
      profileKey: input.profile.profileKey,
      profileLabel: input.profile.profileLabel,
      platform: input.profile.platform,
      vertical: input.profile.vertical,
      language: input.profile.language,
      usedReference: true,
      characterKind: input.reference.kind,
      characterReferenceId: input.reference.id,
      characterReferenceLabel: input.reference.label,
      characterReferenceSource: input.reference.source,
      characterReferencePath: input.reference.assetPath,
      characterReferenceHash: referenceHash,
      clothingContract: input.reference.clothingContract,
      brandName: input.reference.brandName,
      brandKitId: input.reference.kitId,
      brandLockMode: "exact-foreground-composite",
      brandLockCompliance: {
        approvedCompanyAsset: true,
        transparentCutout: true,
        generativeForegroundEdits: false,
      },
      foregroundTransform: composed.placement,
      backgroundPrompt,
    },
  };
}

export async function generateAccountAvatar(input: {
  accountId: string;
  brief?: string;
  characterKind?: AvatarCharacterKind | "auto";
  characterReferenceId?: string;
}): Promise<AccountAvatarAsset> {
  const account = getPublishingAccount(input.accountId);
  if (!account) throw new Error(`Publishing account not found: ${input.accountId}`);
  const company = getCompanyConfig(account.companyId);
  if (!company) throw new Error(`Company configuration not found: ${account.companyId}`);
  const latestAvatar = listAccountAvatars({ accountId: account.id, limit: 1 })[0];
  const explicitKind = input.characterKind && input.characterKind !== "auto"
    ? input.characterKind
    : undefined;
  const explicitReferenceId = input.characterReferenceId?.trim() || "";
  const accountReferenceId = accountString(account, "avatarCharacterId");
  const accountKindValue = accountString(account, "avatarCharacter").toLowerCase();
  const accountKind = characterKind(accountKindValue);
  if (accountKindValue && accountKindValue !== "auto" && !accountKind && !explicitReferenceId && !explicitKind) {
    throw new Error(`Invalid avatarCharacter on account ${account.id}: use peter, stewie, or auto.`);
  }
  const preferredReferenceId = explicitReferenceId
    || (!explicitKind && accountReferenceId ? accountReferenceId : "")
    || (!explicitKind && !accountKind
      ? metadataString(latestAvatar?.metadata, "characterReferenceId")
      : "");
  const preferredKind = explicitKind
    ?? (!preferredReferenceId
      ? accountKind
        ?? characterKind(metadataString(latestAvatar?.metadata, "characterKind"))
        ?? "auto"
      : "auto");
  const references = await listCompanyCharacterReferences(company.id);
  const reference = selectCompanyCharacterReference(references, {
    preferredId: preferredReferenceId || undefined,
    preferredKind,
    selectionKey: `${account.companyId}:${account.id}`,
  });
  const generated = await createBrandLockedAvatarFile({
    profile: {
      companyId: company.id,
      profileKey: account.id,
      profileLabel: account.handle,
      platform: account.platform,
      vertical: accountVertical(account),
      language: accountLanguage(account),
    },
    reference,
    brief: input.brief?.trim() || accountString(account, "avatarBrief") || undefined,
  });
  try {
    return registerAccountAvatar({
      accountId: account.id,
      filePath: generated.filePath,
      href: generated.href,
      prompt: generated.prompt,
      promptVersion: AVATAR_PROMPT_VERSION,
      content: generated.bytes,
      provider: "openai-background+sharp-brand-lock",
      model: process.env.OPENAI_IMAGE_GENERATION_MODEL || "gpt-image-2",
      metadata: generated.metadata,
    });
  } catch (error) {
    await rm(generated.filePath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function generatePublishingProfileAvatar(input: PublishingAssetProfile & {
  characterReferenceId: string;
  brief?: string;
}): Promise<PublishingProfileAvatarAsset> {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  assertPublishingAssetProfileBinding(input);
  const references = await listCompanyCharacterReferences(company.id);
  const reference = selectCompanyCharacterReference(references, {
    preferredId: input.characterReferenceId,
    preferredKind: "auto",
    selectionKey: input.profileKey,
  });
  const generated = await createBrandLockedAvatarFile({ profile: input, reference, brief: input.brief });
  try {
    return registerPublishingProfileAvatar({
      profileKey: input.profileKey,
      companyId: input.companyId,
      profileLabel: input.profileLabel,
      platform: input.platform,
      vertical: input.vertical,
      language: input.language,
      filePath: generated.filePath,
      href: generated.href,
      prompt: generated.prompt,
      promptVersion: AVATAR_PROMPT_VERSION,
      content: generated.bytes,
      provider: "openai-background+sharp-brand-lock",
      model: process.env.OPENAI_IMAGE_GENERATION_MODEL || "gpt-image-2",
      metadata: generated.metadata,
    });
  } catch (error) {
    await rm(generated.filePath, { force: true }).catch(() => undefined);
    throw error;
  }
}
