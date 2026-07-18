import "server-only";

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { getCompanyConfig } from "@/config/brand";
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
  getPublicationTask,
  getPublishingAccount,
  listAccountAvatars,
  listPublishingCopyAssets,
  normalizePublishingHashtags,
  publishingCopyConflicts,
  registerAccountAvatar,
  reservePublishingCopyAsset,
  type AccountAvatarAsset,
  type PublishingCopyAsset,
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

function copyPrompt(task: NonNullable<ReturnType<typeof getPublicationTask>>): string {
  const account = task.account ?? getPublishingAccount(task.accountId);
  if (!account) throw new Error(`Publishing account not found: ${task.accountId}`);
  const company = getCompanyConfig(task.companyId);
  if (!company) throw new Error(`Company configuration not found: ${task.companyId}`);
  const vertical = accountVertical(account);
  const language = accountLanguage(account);
  const audience = accountString(account, "audience") || "social-first viewers interested in this vertical";
  const voice = accountString(account, "voice") || company.voiceDescription;
  const recent = listPublishingCopyAssets({ accountId: account.id, limit: 20 });
  const history = recent.map((asset, index) =>
    `${index + 1}. ${asset.captionBody}\n   ${asset.hashtags.join(" ")}`,
  ).join("\n");

  return [
    "Create six distinct ready-to-post social caption candidates for one vertical short video.",
    `Company: ${company.name}`,
    `Platform: ${task.platform}`,
    `Account: ${account.handle}`,
    `Account vertical: ${vertical}`,
    `Audience: ${audience}`,
    `Voice: ${voice}`,
    `Output language: ${language}`,
    "Rules:",
    "- Each captionBody must be specific to the supplied video, natural, useful, and 1-3 short sentences.",
    "- Do not invent product capabilities, numbers, news, profits, guarantees, or facts absent from the source.",
    "- captionBody must not contain hashtags. Avoid generic filler and avoid repeating any historical caption wording.",
    `- Each candidate must contain exactly ${HASHTAG_TARGET} unique hashtags: a rotating mix of broad, mid, niche, topical, and at most two brand tags.`,
    "- Hashtag combinations must differ materially from the account history; stable niche tags may repeat, but the complete set may not.",
    "- Do not put a CTA comment keyword in the caption unless the source itself explicitly requires it.",
    "Video source:",
    copySourceText(task) || task.artifact?.title || task.artifactId,
    history ? `Recent account history to avoid:\n${history}` : "Recent account history: none.",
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
  task: NonNullable<ReturnType<typeof getPublicationTask>>,
  attempt: number,
): CopyCandidate {
  const account = task.account ?? getPublishingAccount(task.accountId)!;
  const title = task.artifact?.title?.trim() || "the part everyone misses";
  const vertical = accountVertical(account);
  const language = accountLanguage(account).toLowerCase();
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
  const captionSeed = hashNumber(`${task.id}:caption`);
  const bridgeIndex = (captionSeed + attempt) % bridges.length;
  const endingIndex = (Math.floor(captionSeed / bridges.length) + Math.floor(attempt / bridges.length)) % endings.length;
  const captionBody = language.startsWith("zh")
    ? `${title}。${zhBridges[bridgeIndex]}${zhEndings[endingIndex]}`
    : `${title}. ${bridges[bridgeIndex]} ${endings[endingIndex]}`;
  const pool = normalizePublishingHashtags([
    ...tagFromText(title),
    ...tagFromText(vertical),
    ...(COMPANY_TAGS[task.companyId] ?? []),
    ...GENERAL_TAGS,
  ]);
  const primaryBrandTag = normalizePublishingHashtags(COMPANY_TAGS[task.companyId] ?? [])[0];
  const ranked = pool
    .filter((tag) => tag !== primaryBrandTag)
    .sort((left, right) => hashNumber(`${task.id}:${attempt}:${left}`) - hashNumber(`${task.id}:${attempt}:${right}`));
  const hashtags = normalizePublishingHashtags([
    ...(primaryBrandTag ? [primaryBrandTag] : []),
    ...ranked,
  ]).slice(0, HASHTAG_TARGET);
  return { captionBody, hashtags };
}

function acceptableCandidate(taskId: string, candidate: CopyCandidate): CopyCandidate | null {
  const task = getPublicationTask(taskId);
  if (!task) return null;
  const hashtags = normalizePublishingHashtags(candidate.hashtags);
  if (hashtags.length !== HASHTAG_TARGET) return null;
  const captionBody = candidate.captionBody.replace(/#[\p{L}\p{N}_]+/gu, "").trim();
  const conflicts = publishingCopyConflicts({ accountId: task.accountId, captionBody, hashtags });
  if (conflicts.duplicateCaption || conflicts.duplicateHashtagSet || conflicts.maxRecentAccountOverlap > 0.7) return null;
  return { captionBody, hashtags };
}

export async function generatePublishingCopy(taskId: string): Promise<PublishingCopyAsset> {
  const task = getPublicationTask(taskId);
  if (!task) throw new Error(`Publication task not found: ${taskId}`);
  const existing = listPublishingCopyAssets({ taskId, limit: 1 })[0];
  if (existing) return existing;
  const account = task.account ?? getPublishingAccount(task.accountId);
  if (!account) throw new Error(`Publishing account not found: ${task.accountId}`);
  let candidates: CopyCandidate[] = [];
  let providerError = "";
  try {
    const response = await openaiStructuredOutput<CopyGenerationResponse>({
      prompt: copyPrompt(task),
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
    const raw = attempt < candidates.length ? candidates[attempt]! : fallbackCandidate(task, attempt);
    const candidate = acceptableCandidate(taskId, raw);
    if (!candidate) continue;
    return reservePublishingCopyAsset({
      taskId,
      vertical: accountVertical(account),
      language: accountLanguage(account),
      captionBody: candidate.captionBody,
      hashtags: candidate.hashtags,
      generator: attempt < candidates.length ? "openai" : "deterministic-fallback",
      promptVersion: COPY_PROMPT_VERSION,
      metadata: providerError ? { providerError: providerError.slice(0, 500) } : {},
    });
  }
  throw new Error("Could not create a unique caption and hashtag set after bounded retries.");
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
  account: NonNullable<ReturnType<typeof getPublishingAccount>>,
  reference: CompanyCharacterReference,
  brief?: string,
): string {
  const company = getCompanyConfig(account.companyId);
  if (!company) throw new Error(`Company configuration not found: ${account.companyId}`);
  const vertical = accountVertical(account);
  const custom = brief?.trim() || accountString(account, "avatarBrief");
  const visualSignature = AVATAR_VISUAL_SIGNATURES[hashNumber(`${account.id}:avatar-signature`) % AVATAR_VISUAL_SIGNATURES.length]!;
  return [
    "Use case: stylized-concept",
    "Asset type: background-only layer for a 1024x1024 social-media account avatar.",
    `Primary request: create one distinctive background for an account in the ${vertical} vertical.`,
    `Brand context: ${company.name}. Approved foreground will be ${reference.label}; do not draw or imitate that character.`,
    custom ? `Account art direction: ${custom}` : "Account art direction: confident, curious, smart, and slightly playful.",
    `Account-specific visual signature: ${visualSignature}. Keep this signature distinct from sibling accounts, but do not render the account handle or seed as text.`,
    `Scene/backdrop: clean premium backdrop with 3-5 small abstract or symbolic elements related to ${vertical}; keep the central and lower safe area calm for a foreground cutout.`,
    "Composition/framing: square canvas, edge-weighted details, circular-crop safe, strong separation behind the future foreground.",
    `Color palette: ${avatarPalette(account.companyId)}.`,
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
  const referenceBytes = await readFile(reference.assetPath);
  await assertTransparentCharacterAsset(referenceBytes, reference.label);
  const referenceHash = createHash("sha256").update(referenceBytes).digest("hex");
  const backgroundPrompt = avatarBackgroundPrompt(account, reference, input.brief);
  const background = await generateImageWithOpenAI(backgroundPrompt, {
    size: "1024x1024",
    requestAttempts: 2,
  });
  const composed = await composeBrandLockedAvatar({
    background,
    foreground: referenceBytes,
    characterKind: reference.kind,
    characterLabel: reference.label,
  });
  const bytes = composed.bytes;
  const prompt = avatarPipelinePrompt({ backgroundPrompt, reference, referenceHash });
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const filename = `${safeFileStem(account.id)}-${digest}-${crypto.randomUUID().slice(0, 8)}.png`;
  const filePath = path.join(GENERATED_ACCOUNT_AVATARS_DIR, filename);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(GENERATED_ACCOUNT_AVATARS_DIR, { recursive: true });
  await writeFile(tempPath, bytes, { mode: 0o600 });
  await rename(tempPath, filePath);
  try {
    return registerAccountAvatar({
      accountId: account.id,
      filePath,
      href: generatedAssetUrl("account-avatars", filename),
      prompt,
      promptVersion: AVATAR_PROMPT_VERSION,
      content: bytes,
      provider: "openai-background+sharp-brand-lock",
      model: process.env.OPENAI_IMAGE_GENERATION_MODEL || "gpt-image-2",
      metadata: {
        vertical: accountVertical(account),
        usedReference: true,
        characterKind: reference.kind,
        characterReferenceId: reference.id,
        characterReferenceLabel: reference.label,
        characterReferenceSource: reference.source,
        characterReferencePath: reference.assetPath,
        characterReferenceHash: referenceHash,
        clothingContract: reference.clothingContract,
        brandName: reference.brandName,
        brandKitId: reference.kitId,
        brandLockMode: "exact-foreground-composite",
        brandLockCompliance: {
          approvedCompanyAsset: true,
          transparentCutout: true,
          generativeForegroundEdits: false,
        },
        foregroundTransform: composed.placement,
        backgroundPrompt,
      },
    });
  } catch (error) {
    await rm(filePath, { force: true }).catch(() => undefined);
    throw error;
  }
}
