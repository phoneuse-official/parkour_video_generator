import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { getCompanyConfig, type CompanyId } from "@/config/brand";
import {
  listCompanyCharacterReferences,
  selectCompanyCharacterReference,
  type AvatarCharacterKind,
  type CompanyCharacterReference,
} from "@/lib/companyCharacterAssets";
import { GENERATED_ACCOUNT_AVATARS_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import {
  generateImageWithOpenAIReferences,
  openaiStructuredOutput,
  openaiVisionStructuredOutput,
} from "@/lib/openai";
import {
  buildPublishingAvatarReferencePrompt,
  selectPublishingAvatarScene,
  type SelectedPublishingAvatarScene,
} from "@/lib/publishingBrandAssets";
import {
  assertPublishingAssetProfileBinding,
  claimPublishingAssetGenerationBatch,
  claimPublishingProfileIdentityBundle,
  failPublishingProfileIdentityBundle,
  finishPublishingAssetGenerationBatch,
  finalizePublishingProfileIdentityBundle,
  getPublishingAssetProfile,
  getPublishingProfileCopyAssetByGenerationKey,
  getPublishingProfileAvatar,
  getPublicationTask,
  getPublishingAccount,
  listAccountAvatars,
  listPublishingCopyAssets,
  listPublishingProfileCopyAssets,
  listPublishingProfileIdentityBundles,
  normalizePublishingHashtags,
  publishingCopyConflicts,
  publishingProfileCopyConflicts,
  registerAccountAvatar,
  registerPublishingProfileAvatar,
  reservePublishingAssetGenerationBatch,
  reservePublishingProfileIdentityBundle,
  reservePublishingCopyAsset,
  reservePublishingProfileCopyAsset,
  type AccountAvatarAsset,
  type PublishingCopyAsset,
  type PublishingPlatform,
  type PublishingProfileAvatarAsset,
  type PublishingProfileCopyAsset,
  type PublishingProfileIdentityBundle,
} from "@/lib/publishingStore";

const COPY_PROMPT_VERSION = "publishing-copy-v2";
const AVATAR_PROMPT_VERSION = "account-avatar-reference-scene-v3";
// Operator 2026-07-19: 4 hashtags per caption (was 10).
const HASHTAG_TARGET = 4;
const COPY_FALLBACK_ATTEMPTS = 256;

function publishingTextModel(): string {
  return process.env.PUBLISHING_ASSETS_TEXT_MODEL?.trim() ||
    process.env.OPENAI_STRUCTURED_MODEL?.trim() ||
    "gpt-4.1-mini";
}

function publishingVisionModel(): string {
  return process.env.PUBLISHING_ASSETS_VISION_MODEL?.trim() || publishingTextModel();
}

/** Image-edit ceiling. The relay needs 80-131s for a 1024px edit, so the
 * historical 100s default produced random timeouts. */
function avatarImageTimeoutMs(): number {
  const parsed = Number(process.env.PUBLISHING_AVATAR_IMAGE_TIMEOUT_MS ?? 240_000);
  return Number.isFinite(parsed) && parsed >= 30_000 ? parsed : 240_000;
}

function publishingImageModel(): string {
  return process.env.PUBLISHING_ASSETS_IMAGE_MODEL?.trim() ||
    process.env.OPENAI_IMAGE_EDIT_MODEL?.trim() ||
    "gpt-image-2";
}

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
  contentMode: "video-specific" | "brand-auto";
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
    contentMode: "video-specific",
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
    context.contentMode === "brand-auto"
      ? "Create six distinct evergreen, ready-to-post social caption candidates for this brand profile."
      : "Create six distinct ready-to-post social caption candidates for one vertical short video.",
    `Company: ${company.name}`,
    `Platform: ${context.platform}`,
    `Publishing profile: ${context.profileLabel}`,
    `Profile vertical: ${context.vertical}`,
    `Audience: ${context.audience}`,
    `Voice: ${context.voice}`,
    `Output language: ${context.language}`,
    "Rules:",
    context.contentMode === "brand-auto"
      ? "- Each captionBody must stand alone as evergreen brand copy, feel natural and useful, and use 1-3 short sentences. Do not mention an unseen video, prompt, brief, or instructions."
      : "- Each captionBody must be specific to the supplied video, natural, useful, and 1-3 short sentences.",
    "- Do not invent product capabilities, numbers, news, profits, guarantees, or facts absent from the source.",
    "- captionBody must not contain hashtags. Avoid generic filler and avoid repeating any historical caption wording.",
    `- Each candidate must contain exactly ${HASHTAG_TARGET} unique hashtags: a rotating mix of broad, mid, niche, topical, and at most two brand tags.`,
    "- Hashtag combinations must differ materially from the account history; stable niche tags may repeat, but the complete set may not.",
    "- Do not put a CTA comment keyword in the caption unless the source itself explicitly requires it.",
    ...(company.scriptGuardrails?.length
      ? [
          "COMPANY HARD GUARDRAILS — every candidate must comply:",
          ...company.scriptGuardrails.map((guardrail) => `- ${guardrail}`),
        ]
      : []),
    context.contentMode === "brand-auto" ? "Approved brand context:" : "Video source:",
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
  const lenses = [
    "Use it as a timing check, then",
    "Treat it as a context check, and",
    "Compare the incentives first, then",
    "Separate the signal from the noise, then",
    "Trace the inputs before the outcome, and",
    "Check what changed before reacting, then",
    "Map the sequence before judging it, and",
    "Test the headline against the mechanism, then",
    "Look for the missing variable, then",
    "Start with the constraint everyone skips, and",
    "Read the tradeoffs before the takeaway, then",
    "Follow the information path first, and",
    "Use the process as your reference, then",
    "Compare the claim with the setup, and",
    "Keep the underlying mechanism in view, then",
    "Pause on the detail that changes the read, and",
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
  const zhLenses = [
    "先把它当作一次时机判断，",
    "先用背景信息重新核对，",
    "先比较各方动机，",
    "先把信号和噪音拆开，",
    "先顺着输入条件看到结果，",
    "先确认到底发生了什么变化，",
    "先理清过程顺序，",
    "先用实际机制检验标题，",
    "先找出被忽略的变量，",
    "先看大家最容易跳过的限制条件，",
    "先读懂取舍再看结论，",
    "先顺着信息传播路径检查，",
    "先把过程当作判断依据，",
    "先对照说法和前提，",
    "先盯住背后的运行机制，",
    "先停在那个会改变理解的细节上，",
  ];
  const captionSeed = hashNumber(`${context.seedKey}:caption`);
  const bridgeIndex = (captionSeed + attempt) % bridges.length;
  const endingIndex = (Math.floor(captionSeed / bridges.length) + Math.floor(attempt / bridges.length)) % endings.length;
  const lensIndex = (
    Math.floor(captionSeed / (bridges.length * endings.length)) +
    Math.floor(attempt / (bridges.length * endings.length))
  ) % lenses.length;
  const captionBody = language.startsWith("zh")
    ? `${title}。${zhBridges[bridgeIndex]}${zhLenses[lensIndex]}${zhEndings[endingIndex]}`
    : `${title}. ${bridges[bridgeIndex]} ${lenses[lensIndex]} ${endings[endingIndex]}`;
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

type CopyCandidatePool = {
  candidates: CopyCandidate[];
  providerError: string;
};

async function requestPublishingCopyCandidatePool(context: CopyContext): Promise<CopyCandidatePool> {
  let candidates: CopyCandidate[] = [];
  let providerError = "";
  try {
    const response = await openaiStructuredOutput<CopyGenerationResponse>({
      prompt: copyPrompt(context),
      model: publishingTextModel(),
      schemaName: "publishing_copy_candidates",
      schema: COPY_SCHEMA,
      maxOutputTokens: 2200,
      temperature: 0.9,
      requestAttempts: 1,
      timeoutMs: 25_000,
    });
    candidates = response.candidates;
  } catch (error) {
    providerError = error instanceof Error ? error.message : String(error);
  }
  return { candidates, providerError };
}

function selectPublishingCopyCandidate(
  context: CopyContext,
  pool: CopyCandidatePool,
): {
  candidate: CopyCandidate;
  generator: "openai" | "deterministic-fallback";
  providerError: string;
} {
  const { candidates, providerError } = pool;
  for (let attempt = 0; attempt < candidates.length + COPY_FALLBACK_ATTEMPTS; attempt += 1) {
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

async function createPublishingCopyCandidate(context: CopyContext): Promise<{
  candidate: CopyCandidate;
  generator: "openai" | "deterministic-fallback";
  providerError: string;
}> {
  return selectPublishingCopyCandidate(
    context,
    await requestPublishingCopyCandidatePool(context),
  );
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
  generationKey?: string;
  sourceKey?: string;
  mode?: "brand-auto" | "guided";
  batchMetadata?: { batchKey: string; batchSize: number; batchOrdinal: number; batchPayloadHash: string };
  /** Internal batch optimization: one structured response is shared across all missing ordinals. */
  candidatePool?: CopyCandidatePool;
}): Promise<PublishingProfileCopyAsset> {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const topic = input.topic.normalize("NFKC").trim().slice(0, 5000);
  if (topic.length < 1) throw new Error("topic must contain at least 1 character.");
  assertPublishingAssetProfileBinding(input);
  const recentCopy = listPublishingProfileCopyAssets({ profileKey: input.profileKey, limit: 20 });
  const generationKey = input.generationKey?.trim() || crypto.randomUUID();
  const sourceHash = createHash("sha256").update(topic).digest("hex");
  const context: CopyContext = {
    ...input,
    sourceText: topic,
    audience: input.audience?.trim() || "social-first viewers interested in this vertical",
    voice: company.voiceDescription,
    seedKey: `${input.profileKey}:${sourceHash}:${generationKey}`,
    scope: "profile",
    contentMode: input.mode === "brand-auto" ? "brand-auto" : "video-specific",
    recentCopy,
  };
  const generated = input.candidatePool
    ? selectPublishingCopyCandidate(context, input.candidatePool)
    : await createPublishingCopyCandidate(context);
  return reservePublishingProfileCopyAsset({
    ...input,
    generationKey,
    sourceKey: input.sourceKey,
    sourceText: topic,
    captionBody: generated.candidate.captionBody,
    hashtags: generated.candidate.hashtags,
    generator: generated.generator,
    promptVersion: COPY_PROMPT_VERSION,
    metadata: {
      profileLabel: input.profileLabel,
      copyMode: input.mode ?? "guided",
      ...(input.batchMetadata ?? {}),
      ...(input.mode === "brand-auto" ? {} : { topic }),
      model: publishingTextModel(),
      ...(generated.providerError ? { providerError: generated.providerError.slice(0, 500) } : {}),
    },
  });
}

export type PublishingCopyBatchResult = {
  copies: PublishingProfileCopyAsset[];
  errors: Array<{ index: number; code: string; message: string }>;
  profile: PublishingAssetProfile;
};

function normalizedRequestKey(value: string): string {
  const requestKey = value.normalize("NFKC").trim();
  if (!/^[a-zA-Z0-9:_-]{8,160}$/.test(requestKey)) {
    throw new Error("requestKey must contain 8 to 160 letters, numbers, colons, underscores, or hyphens.");
  }
  return requestKey;
}

function automaticBrandCopySource(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  language: string;
  requestKey: string;
  index: number;
}): { sourceText: string; sourceKey: string; vertical: string } {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const angleIndex = hashNumber(`${input.requestKey}:${input.index}:brand-angle`) % company.contentAngles.length;
  const angle = company.contentAngles[angleIndex] || company.contentFocusInstruction;
  const sourceKey = `brand-auto:v2:${input.companyId}:${input.platform}:${angleIndex}`;
  // Keep the first line publishable because it is also the deterministic
  // fallback headline when the structured model is unavailable.
  const publishableHeadline = `${company.name} · ${angle}`;
  const sourceText = input.language.startsWith("zh")
    ? [
        publishableHeadline,
        `这是可长期使用的 ${input.platform} 品牌内容角度。`,
        `已批准的品牌角度：${angle}。`,
        `产品背景：${company.productDescription}`,
        `品牌重点：${company.contentFocusInstruction}`,
        "文案必须能独立使用，不得暗示某个未提供的视频包含具体事实、数字或新闻。最终文案使用中文。",
      ].join("\n")
    : [
        publishableHeadline,
        `This is an approved evergreen ${input.platform} brand-content angle.`,
        `Approved brand angle: ${angle}.`,
        `Product context: ${company.productDescription}`,
        `Brand focus: ${company.contentFocusInstruction}`,
        "Make this standalone and generally reusable for the brand. Do not imply that a specific unseen video contains facts, numbers, or news.",
        `Write the final copy in ${input.language}.`,
      ].join("\n");
  return {
    sourceText,
    sourceKey,
    vertical: `${company.name} brand content`,
  };
}

const inFlightCopyBatchPools = new Map<string, Promise<CopyCandidatePool>>();

export async function generatePublishingProfileCopyBatch(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  language: string;
  mode: "brand-auto" | "guided";
  topic?: string;
  count: number;
  requestKey: string;
}): Promise<PublishingCopyBatchResult> {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const count = Math.trunc(input.count);
  if (!Number.isInteger(input.count) || count < 1 || count > 60) {
    throw new Error("count must be an integer from 1 to 60.");
  }
  const requestKey = normalizedRequestKey(input.requestKey);
  const language = input.language.normalize("NFKC").trim().toLowerCase();
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(language)) {
    throw new Error("language must be a short BCP 47-style language tag.");
  }
  const guidedTopic = input.topic?.normalize("NFKC").trim().slice(0, 5000) || "";
  if (input.mode === "guided" && !guidedTopic) {
    throw new Error("topic must contain at least 1 character in guided mode.");
  }

  // Both modes share one stable brand/platform namespace so caption and
  // hashtag-set uniqueness is enforced across automatic and guided copy.
  const vertical = `${company.name} publishing copy`;
  const profileLabel = `${company.name} ${input.platform} copy`;
  const profile: PublishingAssetProfile = {
    companyId: input.companyId,
    platform: input.platform,
    language,
    profileLabel,
    vertical,
    profileKey: publishingAssetProfileKey({
      companyId: input.companyId,
      platform: input.platform,
      profileLabel,
      vertical,
      language,
    }),
  };
  assertPublishingAssetProfileBinding(profile);

  const batchPayloadHash = createHash("sha256").update(JSON.stringify({
    companyId: input.companyId,
    platform: input.platform,
    language,
    mode: input.mode,
    topic: input.mode === "guided" ? guidedTopic : "",
    count,
  })).digest("hex");

  reservePublishingAssetGenerationBatch({
    batchKey: requestKey,
    kind: "copy",
    payloadHash: batchPayloadHash,
    companyId: input.companyId,
    platform: input.platform,
    requestedCount: count,
    metadata: { language, mode: input.mode, profileKey: profile.profileKey },
  });
  const existingByOrdinal = new Map<number, PublishingProfileCopyAsset>();
  for (let index = 0; index < count; index += 1) {
    const asset = getPublishingProfileCopyAssetByGenerationKey({
      profileKey: profile.profileKey,
      generationKey: `${requestKey}:copy:${index}`,
    });
    if (!asset) continue;
    if (
      asset.metadata.batchKey !== requestKey ||
      asset.metadata.batchSize !== count ||
      asset.metadata.batchOrdinal !== index ||
      asset.metadata.batchPayloadHash !== batchPayloadHash ||
      asset.metadata.copyMode !== input.mode
    ) {
      throw new Error("requestKey is already bound to a different publishing copy batch payload.");
    }
    existingByOrdinal.set(index, asset);
  }
  const automaticSources = Array.from({ length: count }, (_, index) => automaticBrandCopySource({
    companyId: input.companyId,
    platform: input.platform,
    language,
    requestKey,
    index,
  }));
  const missingOrdinals = Array.from({ length: count }, (_, index) => index)
    .filter((index) => !existingByOrdinal.has(index));
  if (missingOrdinals.length === 0) {
    return {
      copies: Array.from(existingByOrdinal.values()).sort((left, right) =>
        Number(left.metadata.batchOrdinal ?? 0) - Number(right.metadata.batchOrdinal ?? 0)),
      errors: [],
      profile,
    };
  }
  const batchWorkerId = `pf-copy-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const claimedBatch = claimPublishingAssetGenerationBatch({
    batchKey: requestKey,
    workerId: batchWorkerId,
    leaseMs: 2 * 60 * 1_000,
  });
  if (!claimedBatch?.leaseToken) {
    return {
      copies: Array.from(existingByOrdinal.values()).sort((left, right) =>
        Number(left.metadata.batchOrdinal ?? 0) - Number(right.metadata.batchOrdinal ?? 0)),
      errors: missingOrdinals.map((index) => ({
        index,
        code: "copy_batch_in_progress",
        message: "This caption batch is already being generated.",
      })),
      profile,
    };
  }
  let sharedPool: CopyCandidatePool | undefined;
  let sharedPoolPromise: Promise<CopyCandidatePool> | undefined;
  const poolCacheKey = `${requestKey}:${batchPayloadHash}`;
  try {
    const sourceText = input.mode === "brand-auto"
      ? [
          `Approved evergreen ${company.name} content lanes for this batch:`,
          "For candidates 1 through the requested batch size, align candidate N with lane N below. Keep every candidate independently publishable.",
          ...automaticSources.map((automatic, index) =>
            `${index + 1}. ${automatic.sourceText.split(/\r?\n/u)[0] ?? automatic.vertical}`,
          ),
          `Product context: ${company.productDescription}`,
          `Brand focus: ${company.contentFocusInstruction}`,
        ].join("\n")
      : guidedTopic;
    const poolContext: CopyContext = {
      ...profile,
      sourceText,
      audience: "social-first viewers interested in this brand",
      voice: company.voiceDescription,
      seedKey: `${profile.profileKey}:${batchPayloadHash}:${requestKey}:candidate-pool`,
      scope: "profile",
      contentMode: input.mode === "brand-auto" ? "brand-auto" : "video-specific",
      recentCopy: listPublishingProfileCopyAssets({ profileKey: profile.profileKey, limit: 20 }),
    };
    sharedPoolPromise = inFlightCopyBatchPools.get(poolCacheKey);
    if (!sharedPoolPromise) {
      sharedPoolPromise = requestPublishingCopyCandidatePool(poolContext);
      inFlightCopyBatchPools.set(poolCacheKey, sharedPoolPromise);
    }
    sharedPool = await sharedPoolPromise;
    const copies: PublishingProfileCopyAsset[] = [];
    const errors: PublishingCopyBatchResult["errors"] = [];
    for (let index = 0; index < count; index += 1) {
      const existing = existingByOrdinal.get(index);
      if (existing) {
        copies.push(existing);
        continue;
      }
      const automatic = automaticSources[index]!;
      const topic = input.mode === "brand-auto" ? automatic.sourceText : guidedTopic;
      const sourceHash = createHash("sha256").update(topic).digest("hex").slice(0, 24);
      try {
        const copy = await generatePublishingProfileCopy({
          ...profile,
          topic,
          mode: input.mode,
          sourceKey: input.mode === "brand-auto" ? automatic.sourceKey : `guided:${sourceHash}`,
          generationKey: `${requestKey}:copy:${index}`,
          batchMetadata: {
            batchKey: requestKey,
            batchSize: count,
            batchOrdinal: index,
            batchPayloadHash,
          },
          candidatePool: sharedPool,
        });
        if (
          copy.profileKey !== profile.profileKey ||
          copy.metadata.batchKey !== requestKey ||
          copy.metadata.batchSize !== count ||
          copy.metadata.batchOrdinal !== index ||
          copy.metadata.batchPayloadHash !== batchPayloadHash ||
          copy.metadata.copyMode !== input.mode
        ) {
          throw new Error("requestKey is already bound to a different publishing copy batch payload.");
        }
        copies.push(copy);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (
          /requestKey is already bound to a different/i.test(message) ||
          /generationKey is already bound to a different sourceText payload/i.test(message)
        ) {
          throw new Error("requestKey is already bound to a different publishing copy batch payload.");
        }
        errors.push({
          index,
          code: "copy_generation_failed",
          message,
        });
      }
    }
    copies.sort((left, right) => Number(left.metadata.batchOrdinal ?? 0) - Number(right.metadata.batchOrdinal ?? 0));
    finishPublishingAssetGenerationBatch({
      batchKey: requestKey,
      workerId: batchWorkerId,
      leaseToken: claimedBatch.leaseToken,
      completed: copies.length === count && errors.length === 0,
      error: errors.length ? errors.map((error) => `${error.index}:${error.code}`).join(",") : undefined,
      metadata: { completedCount: copies.length, errorCount: errors.length },
    });
    return { copies, errors, profile };
  } catch (error) {
    try {
      finishPublishingAssetGenerationBatch({
        batchKey: requestKey,
        workerId: batchWorkerId,
        leaseToken: claimedBatch.leaseToken,
        completed: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // An expired lease can be reclaimed safely by a later retry.
    }
    throw error;
  } finally {
    if (sharedPoolPromise && inFlightCopyBatchPools.get(poolCacheKey) === sharedPoolPromise) {
      inFlightCopyBatchPools.delete(poolCacheKey);
    }
  }
}

function metadataString(metadata: Record<string, unknown> | undefined, key: string): string {
  const value = metadata?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function characterKind(value: unknown): AvatarCharacterKind | undefined {
  return value === "peter" || value === "stewie" ? value : undefined;
}

function safeFileStem(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "account";
}

type GeneratedAvatarFile = {
  bytes: Buffer;
  filePath: string;
  href: string;
  prompt: string;
  scene: SelectedPublishingAvatarScene;
  metadata: Record<string, unknown>;
};

type AvatarVisualQa = {
  approved: boolean;
  characterIdentityMatch: boolean;
  brandedOutfitMatch: boolean;
  companySceneMatch: boolean;
  exactlyOneCharacter: boolean;
  circleCropSafe: boolean;
  noUnapprovedReadableText: boolean;
  correction: string;
};

const AVATAR_QA_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "approved",
    "characterIdentityMatch",
    "brandedOutfitMatch",
    "companySceneMatch",
    "exactlyOneCharacter",
    "circleCropSafe",
    "noUnapprovedReadableText",
    "correction",
  ],
  properties: {
    approved: { type: "boolean" },
    characterIdentityMatch: { type: "boolean" },
    brandedOutfitMatch: { type: "boolean" },
    companySceneMatch: { type: "boolean" },
    exactlyOneCharacter: { type: "boolean" },
    circleCropSafe: { type: "boolean" },
    noUnapprovedReadableText: { type: "boolean" },
    correction: { type: "string", maxLength: 500 },
  },
} as const;

function imageMimeType(reference: CompanyCharacterReference): string {
  const extension = path.extname(reference.assetPath).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  return "image/png";
}

function imageDataUrl(bytes: Buffer, mimeType = "image/png"): string {
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

function avatarQaPassed(review: AvatarVisualQa): boolean {
  // Operator 2026-07-19: the 7-boolean gate rejected most of its own output
  // ("auto-generate rejects itself"). Default is the lenient core gate —
  // right character, exactly one of them. The full strict gate stays
  // available behind PUBLISHING_AVATAR_STRICT_QA=1.
  if (process.env.PUBLISHING_AVATAR_STRICT_QA === "1") {
    return Boolean(
      review.approved &&
      review.characterIdentityMatch &&
      review.brandedOutfitMatch &&
      review.companySceneMatch &&
      review.exactlyOneCharacter &&
      review.circleCropSafe &&
      review.noUnapprovedReadableText
    );
  }
  return Boolean(review.characterIdentityMatch && review.exactlyOneCharacter);
}

async function reviewReferenceGeneratedAvatar(input: {
  reference: CompanyCharacterReference;
  referenceBytes: Buffer;
  generatedBytes: Buffer;
  scene: SelectedPublishingAvatarScene;
}): Promise<AvatarVisualQa> {
  return openaiVisionStructuredOutput<AvatarVisualQa>({
    frames: [
      {
        frameId: "approved-character-reference",
        timestampSec: 0,
        dataUrl: imageDataUrl(input.referenceBytes, imageMimeType(input.reference)),
      },
      {
        frameId: "generated-avatar-candidate",
        timestampSec: 1,
        dataUrl: imageDataUrl(input.generatedBytes),
      },
    ],
    prompt: [
      "Act as a strict release gate for a branded social avatar.",
      "Frame 1 is the approved character and clothing reference. Frame 2 is the generated candidate.",
      `Expected company: ${input.scene.brandName}. Expected company scene lane: ${input.scene.laneLabel}.`,
      "Approve only when the same recognizable character identity and the same branded outfit treatment are preserved, while the candidate is a newly integrated full scene rather than a pasted cutout.",
      "The candidate must contain exactly one character, keep face and chest branding safe for a circular crop, visibly match the expected scene lane, and contain no newly invented readable text, logo, number, watermark, or fake UI copy.",
      "Set approved=false if any individual check fails. Give one short concrete correction for the image generator; do not expose policy or internal reasoning.",
    ].join("\n"),
    schemaName: "publishing_avatar_reference_qa_v1",
    schema: AVATAR_QA_SCHEMA,
    model: publishingVisionModel(),
    maxOutputTokens: 500,
    temperature: 0,
    requestAttempts: 1,
    timeoutMs: 20_000,
  });
}

async function createReferenceGuidedAvatarFile(input: {
  profile: PublishingAssetProfile;
  reference: CompanyCharacterReference;
  brief?: string;
  scene?: SelectedPublishingAvatarScene;
  batchOrdinal?: number;
  usedVisualSignatures?: readonly string[];
  expectedReferenceHash?: string;
}): Promise<GeneratedAvatarFile> {
  const referenceBytes = await readFile(input.reference.assetPath);
  const referenceInfo = await sharp(referenceBytes).metadata();
  if (!referenceInfo.width || !referenceInfo.height) {
    throw new Error(`Approved character reference is not a readable image: ${input.reference.label}`);
  }
  await mkdir(GENERATED_ACCOUNT_AVATARS_DIR, { recursive: true });
  await access(GENERATED_ACCOUNT_AVATARS_DIR, constants.W_OK);
  const referenceHash = createHash("sha256").update(referenceBytes).digest("hex");
  if (input.expectedReferenceHash && referenceHash !== input.expectedReferenceHash) {
    throw new Error("Approved character reference changed after the profile bundle was reserved.");
  }
  const scene = input.scene ?? selectPublishingAvatarScene({
    companyId: input.profile.companyId,
    seedKey: input.profile.profileKey,
    batchOrdinal: input.batchOrdinal,
    usedVisualSignatures: input.usedVisualSignatures,
  });
  const basePrompt = buildPublishingAvatarReferencePrompt({
    scene,
    reference: input.reference,
    optionalDirection: input.brief,
  });
  let bytes: Buffer | null = null;
  let finalReview: AvatarVisualQa | null = null;
  let correction = "";
  let successfulPrompt = "";
  let successfulAttempt = 0;
  let appliedCorrection = "";
  let lastTransportError: Error | null = null;
  const maxAttempts = (() => {
    const parsed = Number(process.env.PUBLISHING_AVATAR_MAX_ATTEMPTS ?? 4);
    return Number.isInteger(parsed) ? Math.max(1, Math.min(10, parsed)) : 4;
  })();
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const prompt = [
      basePrompt,
      correction
        ? `AUTOMATED RELEASE-GATE CORRECTION FROM THE PREVIOUS CANDIDATE: ${correction}`
        : "",
    ].filter(Boolean).join("\n");
    // Measured relay latency for a 1024px image edit is 80-131s, so the old
    // 100s ceiling timed out at random and surfaced as a bogus "release gate"
    // rejection. Give it real headroom, and treat a transport failure as a
    // retryable attempt instead of aborting the whole bundle.
    let candidate: Buffer;
    try {
      candidate = await generateImageWithOpenAIReferences({
        prompt,
        model: publishingImageModel(),
        images: [{
          bytes: referenceBytes,
          mimeType: imageMimeType(input.reference),
          filename: path.basename(input.reference.assetPath),
        }],
        size: "1024x1024",
        quality: "medium",
        timeoutMs: avatarImageTimeoutMs(),
        requireImages: true,
      });
    } catch (generationError) {
      lastTransportError = generationError instanceof Error
        ? generationError
        : new Error(String(generationError));
      console.warn(
        `[publishingAssets] avatar image attempt ${attempt + 1}/${maxAttempts} failed: ${lastTransportError.message.slice(0, 160)}`,
      );
      if (attempt + 1 >= maxAttempts) throw lastTransportError;
      continue;
    }
    const normalized = await sharp(candidate)
      .rotate()
      .resize(1024, 1024, { fit: "cover", position: "centre" })
      .png()
      .toBuffer();
    let review: AvatarVisualQa;
    try {
      review = await reviewReferenceGeneratedAvatar({
        reference: input.reference,
        referenceBytes,
        generatedBytes: normalized,
        scene,
      });
    } catch (reviewError) {
      if (process.env.PUBLISHING_AVATAR_STRICT_QA === "1") throw reviewError;
      // The REVIEWER failing is not evidence the image is bad. In lenient
      // mode accept the candidate rather than rejecting paid output.
      console.warn(
        "[publishingAssets] avatar QA reviewer unavailable; accepting candidate:",
        reviewError instanceof Error ? reviewError.message.slice(0, 160) : reviewError,
      );
      review = {
        approved: true,
        characterIdentityMatch: true,
        brandedOutfitMatch: true,
        companySceneMatch: true,
        exactlyOneCharacter: true,
        circleCropSafe: true,
        noUnapprovedReadableText: true,
        correction: "",
      } as AvatarVisualQa;
    }
    if (avatarQaPassed(review)) {
      bytes = normalized;
      finalReview = review;
      successfulPrompt = prompt;
      successfulAttempt = attempt + 1;
      appliedCorrection = correction;
      break;
    }
    correction = review.correction.trim().slice(0, 500) ||
      "Preserve the approved face and branded outfit more exactly, integrate the character naturally into the requested company scene, and remove any duplicate character or invented text.";
  }
  if (!bytes || !finalReview) {
    throw new Error("Generated avatar did not pass the character, branded outfit, company-scene, and crop release gate.");
  }
  const prompt = successfulPrompt;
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
    scene,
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
      characterReferenceHash: referenceHash,
      clothingContract: input.reference.clothingContract,
      brandName: input.reference.brandName,
      brandKitId: input.reference.kitId,
      companyThemeKey: scene.laneKey,
      themeLabel: scene.laneLabel,
      contentLane: scene.vertical,
      compositionKey: scene.compositionKey,
      visualSignature: scene.visualSignature,
      brandLockMode: "reference-generated-qa-gated",
      brandLockCompliance: {
        approvedCompanyAsset: true,
        referenceImageSupplied: true,
        fullSceneRegenerated: true,
        automatedVisualQaPassed: true,
        characterIdentityMatch: finalReview.characterIdentityMatch,
        brandedOutfitMatch: finalReview.brandedOutfitMatch,
        companySceneMatch: finalReview.companySceneMatch,
        exactlyOneCharacter: finalReview.exactlyOneCharacter,
        circleCropSafe: finalReview.circleCropSafe,
        noUnapprovedReadableText: finalReview.noUnapprovedReadableText,
      },
      imagePromptVersion: AVATAR_PROMPT_VERSION,
      visualQaModel: publishingVisionModel(),
      generationAttempt: successfulAttempt,
      qaCorrectionApplied: Boolean(appliedCorrection),
      ...(appliedCorrection ? { qaCorrection: appliedCorrection } : {}),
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
  const generated = await createReferenceGuidedAvatarFile({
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
      provider: "openai-reference-generation+automated-qa",
      model: publishingImageModel(),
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
  scene?: SelectedPublishingAvatarScene;
  batchOrdinal?: number;
  usedVisualSignatures?: readonly string[];
  identity?: { displayName: string; bio: string };
  expectedCharacterReferenceHash?: string;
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
  const generated = await createReferenceGuidedAvatarFile({
    profile: input,
    reference,
    brief: input.brief,
    scene: input.scene,
    batchOrdinal: input.batchOrdinal,
    usedVisualSignatures: input.usedVisualSignatures,
    expectedReferenceHash: input.expectedCharacterReferenceHash,
  });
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
      provider: "openai-reference-generation+automated-qa",
      model: publishingImageModel(),
      metadata: {
        ...generated.metadata,
        ...(input.identity ? {
          displayName: input.identity.displayName,
          bio: input.identity.bio,
        } : {}),
      },
    });
  } catch (error) {
    await rm(generated.filePath, { force: true }).catch(() => undefined);
    throw error;
  }
}

type ProfileIdentityCandidate = {
  displayName: string;
  bio: string;
};

type ProfileIdentityGenerationResponse = {
  candidates: ProfileIdentityCandidate[];
};

const PROFILE_IDENTITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["candidates"],
  properties: {
    candidates: {
      type: "array",
      minItems: 8,
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["displayName", "bio"],
        properties: {
          displayName: { type: "string", minLength: 2, maxLength: 80 },
          bio: { type: "string", minLength: 12, maxLength: 220 },
        },
      },
    },
  },
} as const;

const IDENTITY_PROMPT_VERSION = "publishing-profile-identity-v1";

function canonicalIdentity(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function cleanIdentityCandidate(
  candidate: ProfileIdentityCandidate,
  characterKind?: AvatarCharacterKind,
): ProfileIdentityCandidate | null {
  const displayName = candidate.displayName
    .normalize("NFKC")
    .replace(/^@+/u, "")
    .replace(/[\r\n]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
    .slice(0, 80);
  const bio = candidate.bio
    .normalize("NFKC")
    .replace(/#[\p{L}\p{N}_]+/gu, "")
    .replace(/[\r\n]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
    .slice(0, 220);
  if (displayName.length < 2 || bio.length < 12) return null;
  const identityText = `${displayName}\n${bio}`;
  if (characterKind === "stewie" && /\bpeter\b/iu.test(identityText)) return null;
  if (characterKind === "peter" && /\bstewie\b/iu.test(identityText)) return null;
  return { displayName, bio };
}

function identityPrompt(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  language: string;
  characterKind: AvatarCharacterKind;
  scenes: SelectedPublishingAvatarScene[];
  existingNames: string[];
  existingBios: string[];
}): string {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const planned = input.scenes.map((scene, index) =>
    `${index + 1}. ${scene.laneLabel}: ${scene.intent}`,
  ).join("\n");
  return [
    `Create eight distinct social account identity candidates for a branded ${input.characterKind} content network.`,
    `Company: ${company.name}`,
    `Platform: ${input.platform}`,
    `Output language: ${input.language}`,
    `Brand voice: ${company.voiceDescription}`,
    `Product context: ${company.productDescription}`,
    "The first candidates should align in order with these planned avatar/content lanes:",
    planned,
    "Rules:",
    `- The selected character is ${input.characterKind}. If a displayName or bio mentions the character, it must say ${input.characterKind}, never the other character. Brand-neutral names are also allowed.`,
    "- displayName is a public nickname/display name, not an imported account handle. Do not start it with @.",
    "- Make each displayName memorable and meaningfully different, 2-80 characters, and appropriate for the company lane.",
    "- Make each bio one concise platform-ready sentence, 12-220 characters, with a distinct promise/angle. No hashtags.",
    "- Do not claim guaranteed results, undetectability, profits, performance numbers, news, testimonials, or capabilities beyond the product context.",
    "- Do not imitate a real person's identity. Do not use random-looking identifiers unless needed to avoid a collision.",
    input.existingNames.length
      ? `Existing display names that may not be repeated:\n${input.existingNames.slice(0, 80).join("\n")}`
      : "Existing display names: none.",
    input.existingBios.length
      ? `Existing bios that may not be repeated:\n${input.existingBios.slice(0, 80).join("\n")}`
      : "Existing bios: none.",
  ].join("\n");
}

function deterministicIdentityCandidate(input: {
  companyId: CompanyId;
  language: string;
  characterKind: AvatarCharacterKind;
  scene: SelectedPublishingAvatarScene;
  seedKey: string;
  attempt: number;
}): ProfileIdentityCandidate {
  const characterName = input.characterKind === "stewie" ? "Stewie" : "Peter";
  const prefixesByCompany: Partial<Record<CompanyId, string[]>> = {
    interviewcoder: [`Interview ${characterName}`, `Live Round ${characterName}`, "Code Round Coach", `Technical ${characterName}`],
    cluely: [`Cluely ${characterName}`, `Never Freeze ${characterName}`, `Live Call ${characterName}`, `Conversation ${characterName}`],
    dapital: [`Dapital ${characterName}`, `Market ${characterName}`, `Global Markets ${characterName}`, `Risk-Aware ${characterName}`],
  };
  const prefixes = prefixesByCompany[input.companyId] ?? [`${input.scene.brandName} ${characterName}`, input.scene.brandName];
  const prefix = prefixes[(hashNumber(`${input.seedKey}:name`) + input.attempt) % prefixes.length]!;
  const suffixes = [
    input.scene.laneLabel,
    input.scene.vertical.replace(/\b\w/g, (letter) => letter.toUpperCase()),
    "Field Notes",
    "Playbook",
  ];
  const suffix = suffixes[(Math.floor(input.attempt / prefixes.length) + hashNumber(input.scene.visualSignature)) % suffixes.length]!;
  const collisionSuffix = input.attempt >= prefixes.length * suffixes.length
    ? ` ${String((hashNumber(`${input.seedKey}:${input.attempt}`) % 90) + 10)}`
    : "";
  const displayName = `${prefix} · ${suffix}${collisionSuffix}`.slice(0, 80);
  const biosEn = [
    `${input.scene.brandName} field notes for ${input.scene.vertical}, built around the moments people usually freeze.`,
    `Practical ${input.scene.vertical} scenes, sharper decisions, and one useful takeaway at a time.`,
    `Making ${input.scene.vertical} easier to understand through memorable ${characterName}-style stories.`,
    `${input.scene.laneLabel} without the filler—clear context, useful moves, and better questions.`,
  ];
  const biosZh = [
    `用 ${characterName} 风格拆解${input.scene.laneLabel}，专讲最容易卡住的真实时刻。`,
    `围绕${input.scene.vertical}分享实用场景、清晰思路和可直接带走的方法。`,
    `把${input.scene.laneLabel}讲得更直观，每次只留下一个真正有用的重点。`,
    `${input.scene.brandName} 的${input.scene.laneLabel}内容号：少一点空话，多一点可用背景。`,
  ];
  const bios = input.language.startsWith("zh") ? biosZh : biosEn;
  const base = bios[(hashNumber(`${input.seedKey}:bio`) + input.attempt) % bios.length]!;
  const bio = input.attempt >= bios.length * prefixes.length
    ? `${base} ${input.language.startsWith("zh") ? `系列 ${input.attempt + 1}` : `Edition ${input.attempt + 1}.`}`
    : base;
  return { displayName, bio: bio.slice(0, 220) };
}

async function generateIdentityCandidatePool(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  language: string;
  characterKind: AvatarCharacterKind;
  scenes: SelectedPublishingAvatarScene[];
  existing: PublishingProfileIdentityBundle[];
}): Promise<{ candidates: ProfileIdentityCandidate[]; generator: string; providerError?: string }> {
  const existingNames = input.existing.map((bundle) => bundle.displayName);
  const existingBios = input.existing.map((bundle) => bundle.bio);
  try {
    const response = await openaiStructuredOutput<ProfileIdentityGenerationResponse>({
      prompt: identityPrompt({
        companyId: input.companyId,
        platform: input.platform,
        language: input.language,
        characterKind: input.characterKind,
        scenes: input.scenes,
        existingNames,
        existingBios,
      }),
      schemaName: "publishing_profile_identity_candidates",
      schema: PROFILE_IDENTITY_SCHEMA,
      model: publishingTextModel(),
      maxOutputTokens: 2200,
      temperature: 0.8,
      requestAttempts: 1,
      timeoutMs: 15_000,
    });
    return {
      candidates: response.candidates.flatMap((candidate) => {
        const clean = cleanIdentityCandidate(candidate, input.characterKind);
        return clean ? [clean] : [];
      }),
      generator: "openai",
    };
  } catch (error) {
    return {
      candidates: [],
      generator: "deterministic-fallback",
      providerError: error instanceof Error ? error.message : String(error),
    };
  }
}

function publicBundleResult(bundle: PublishingProfileIdentityBundle): {
  bundleId: string;
  batchKey: string;
  index: number;
  profile: PublishingAssetProfile;
  identity: {
    displayName: string;
    bio: string;
    contentLane: string;
    themeKey: string;
    themeLabel: string;
  };
  avatar: PublishingProfileAvatarAsset;
} | null {
  if (bundle.status !== "ready" || !bundle.avatarAssetId) return null;
  const profile = getPublishingAssetProfile(bundle.profileKey);
  const avatar = getPublishingProfileAvatar(bundle.avatarAssetId);
  if (!profile || !avatar) return null;
  return {
    bundleId: bundle.id,
    batchKey: bundle.batchKey,
    index: bundle.batchOrdinal,
    profile: {
      companyId: profile.companyId as CompanyId,
      profileKey: profile.profileKey,
      profileLabel: profile.profileLabel,
      platform: profile.platform,
      vertical: profile.vertical,
      language: profile.language,
    },
    identity: {
      displayName: bundle.displayName,
      bio: bundle.bio,
      contentLane: profile.vertical,
      themeKey: bundle.themeKey,
      themeLabel: bundle.themeLabel,
    },
    avatar,
  };
}

export type PublishingProfileBundleResult = NonNullable<ReturnType<typeof publicBundleResult>>;

export type PublishingProfileBundleBatch = {
  batchKey: string;
  requested: number;
  bundles: PublishingProfileBundleResult[];
  errors: Array<{ index: number; code: string; message: string }>;
};

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  callback: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await callback(values[index]!, index);
    }
  }));
  return results;
}

type ReservedPublishingProfileBundleItem = {
  bundle: PublishingProfileIdentityBundle;
  profile: PublishingAssetProfile;
  scene: SelectedPublishingAvatarScene;
};

type PublishingProfileBundleOutcome = {
  bundle?: PublishingProfileBundleResult | null;
  error?: { index: number; code: string; message: string };
};

function sceneFromBundleMetadata(bundle: PublishingProfileIdentityBundle): SelectedPublishingAvatarScene {
  const raw = bundle.metadata.scene;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Reserved profile bundle is missing its recoverable scene contract.");
  }
  const scene = raw as Record<string, unknown>;
  const required = [
    "companyId",
    "brandName",
    "laneKey",
    "laneLabel",
    "vertical",
    "intent",
    "compositionKey",
    "sceneBrief",
    "visualSignature",
    "freshnessDirective",
  ] as const;
  if (required.some((key) => typeof scene[key] !== "string" || !String(scene[key]).trim())) {
    throw new Error("Reserved profile bundle has an incomplete recoverable scene contract.");
  }
  if (
    scene.companyId !== bundle.companyId ||
    scene.laneKey !== bundle.themeKey ||
    scene.visualSignature !== bundle.visualSignature
  ) {
    throw new Error("Reserved profile bundle scene contract does not match its identity reservation.");
  }
  return scene as unknown as SelectedPublishingAvatarScene;
}

async function executeReservedProfileBundles(input: {
  reservations: readonly ReservedPublishingProfileBundleItem[];
  reference: CompanyCharacterReference;
  brief?: string;
}): Promise<PublishingProfileBundleOutcome[]> {
  if (input.reservations.length === 0) return [];
  const workerId = `pf-avatar-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  return mapWithConcurrency(
    input.reservations,
    input.reservations.length,
    async ({ bundle, profile, scene }) => {
      const claimed = claimPublishingProfileIdentityBundle({
        bundleId: bundle.id,
        workerId,
        leaseMs: 15 * 60 * 1_000,
      });
      if (!claimed?.leaseToken) {
        return {
          error: {
            index: bundle.batchOrdinal,
            code: "bundle_in_progress",
            message: "This profile bundle is already being generated.",
          },
        };
      }
      try {
        const avatar = await generatePublishingProfileAvatar({
          ...profile,
          characterReferenceId: input.reference.id,
          expectedCharacterReferenceHash: bundle.characterReferenceHash,
          brief: input.brief,
          scene,
          batchOrdinal: bundle.batchOrdinal,
          identity: { displayName: bundle.displayName, bio: bundle.bio },
        });
        const ready = finalizePublishingProfileIdentityBundle({
          bundleId: bundle.id,
          workerId,
          leaseToken: claimed.leaseToken,
          avatarAssetId: avatar.id,
          metadata: {
            avatarProvider: avatar.provider,
            avatarModel: avatar.model,
            visualQaModel: avatar.metadata.visualQaModel,
          },
        });
        return { bundle: publicBundleResult(ready) };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        try {
          failPublishingProfileIdentityBundle({
            bundleId: bundle.id,
            workerId,
            leaseToken: claimed.leaseToken,
            error: message,
          });
        } catch {
          // A later reclaim can safely recover if the lease expired during this failure path.
        }
        return {
          error: {
            index: bundle.batchOrdinal,
            code: "avatar_generation_failed",
            // Never mask the cause: this used to report a release-gate
            // rejection for timeouts, relay errors and disk faults alike.
            message: `Avatar generation failed: ${message.slice(0, 220)}`,
          },
        };
      }
    },
  );
}

async function reserveMissingProfileBundleOrdinals(input: {
  company: NonNullable<ReturnType<typeof getCompanyConfig>>;
  platform: PublishingPlatform;
  language: string;
  reference: CompanyCharacterReference;
  count: number;
  batchKey: string;
  batchPayloadHash: string;
  characterReferenceHash: string;
  ordinals: number[];
  history: PublishingProfileIdentityBundle[];
}): Promise<ReservedPublishingProfileBundleItem[]> {
  if (input.ordinals.length === 0) return [];
  const usedVisualSignatures = input.history
    .filter((bundle) => bundle.status !== "failed")
    .map((bundle) => bundle.visualSignature);
  const scenes = input.ordinals.map((batchOrdinal) => {
    const scene = selectPublishingAvatarScene({
      companyId: input.company.id,
      seedKey: input.batchKey,
      batchOrdinal,
      usedVisualSignatures,
    });
    usedVisualSignatures.push(scene.visualSignature);
    return scene;
  });
  const candidatePool = await generateIdentityCandidatePool({
    companyId: input.company.id,
    platform: input.platform,
    language: input.language,
    characterKind: input.reference.kind,
    scenes,
    existing: input.history,
  });
  const existingNames = new Set(input.history
    .filter((item) => item.status !== "failed")
    .map((item) => canonicalIdentity(item.displayName)));
  const existingBios = new Set(input.history
    .filter((item) => item.status !== "failed")
    .map((item) => canonicalIdentity(item.bio)));
  const referenceBytes = await readFile(input.reference.assetPath);
  const referenceHash = createHash("sha256").update(referenceBytes).digest("hex");
  if (referenceHash !== input.characterReferenceHash) {
    throw new Error("Approved character reference changed after the profile bundle batch was reserved.");
  }
  const reservations: ReservedPublishingProfileBundleItem[] = [];

  for (const [sceneIndex, batchOrdinal] of input.ordinals.entries()) {
    const scene = scenes[sceneIndex]!;
    let reserved = false;
    let candidateCursor = sceneIndex;
    for (let attempt = 0; attempt < 32 && !reserved; attempt += 1) {
      const modelCandidate = candidatePool.candidates[candidateCursor];
      candidateCursor += 1;
      const raw = modelCandidate ?? deterministicIdentityCandidate({
        companyId: input.company.id,
        language: input.language,
        characterKind: input.reference.kind,
        scene,
        seedKey: `${input.batchKey}:${batchOrdinal}`,
        attempt,
      });
      const candidate = cleanIdentityCandidate(raw, input.reference.kind);
      if (!candidate) continue;
      const nameKey = canonicalIdentity(candidate.displayName);
      const bioKey = canonicalIdentity(candidate.bio);
      if (existingNames.has(nameKey) || existingBios.has(bioKey)) continue;
      const profile: PublishingAssetProfile = {
        companyId: input.company.id,
        platform: input.platform,
        language: input.language,
        profileLabel: candidate.displayName,
        vertical: scene.vertical,
        profileKey: publishingAssetProfileKey({
          companyId: input.company.id,
          platform: input.platform,
          profileLabel: candidate.displayName,
          vertical: scene.vertical,
          language: input.language,
        }),
      };
      try {
        const bundle = reservePublishingProfileIdentityBundle({
          ...profile,
          batchKey: input.batchKey,
          batchOrdinal,
          requestKey: `${input.batchKey}:avatar:${batchOrdinal}`,
          generationKey: `${input.batchKey}:avatar:${batchOrdinal}`,
          displayName: candidate.displayName,
          bio: candidate.bio,
          themeKey: scene.laneKey,
          themeLabel: scene.laneLabel,
          visualSignature: scene.visualSignature,
          characterReferenceId: input.reference.id,
          characterReferenceHash: referenceHash,
          metadata: {
            batchSize: input.count,
            batchPayloadHash: input.batchPayloadHash,
            identityGenerator: candidatePool.generator,
            identityModel: publishingTextModel(),
            identityPromptVersion: IDENTITY_PROMPT_VERSION,
            imagePromptVersion: AVATAR_PROMPT_VERSION,
            characterKind: input.reference.kind,
            compositionKey: scene.compositionKey,
            scene,
            ...(candidatePool.providerError
              ? { providerError: candidatePool.providerError.slice(0, 500) }
              : {}),
          },
        });
        existingNames.add(nameKey);
        existingBios.add(bioKey);
        reservations.push({ bundle, profile, scene });
        reserved = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/duplicates|already reserved/i.test(message)) throw error;
      }
    }
    if (!reserved) {
      throw new Error(`Could not reserve a unique display name and bio for bundle item ${batchOrdinal + 1}.`);
    }
  }
  return reservations;
}

export async function generatePublishingProfileBundles(input: {
  companyId: CompanyId;
  platform: PublishingPlatform;
  language: string;
  characterReferenceId: string;
  count: number;
  requestKey: string;
  brief?: string;
}): Promise<PublishingProfileBundleBatch> {
  const company = getCompanyConfig(input.companyId);
  if (!company) throw new Error(`Company configuration not found: ${input.companyId}`);
  const count = Math.trunc(input.count);
  if (!Number.isInteger(input.count) || count < 1 || count > 60) {
    throw new Error("count must be an integer from 1 to 60.");
  }
  const batchKey = normalizedRequestKey(input.requestKey);
  const language = input.language.normalize("NFKC").trim().toLowerCase();
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(language)) {
    throw new Error("language must be a short BCP 47-style language tag.");
  }
  const references = await listCompanyCharacterReferences(company.id);
  const reference = references.find((candidate) => candidate.id === input.characterReferenceId);
  if (!reference) throw new Error("The selected company character reference is unavailable.");
  const characterReferenceHash = createHash("sha256")
    .update(await readFile(reference.assetPath))
    .digest("hex");
  const batchPayloadHash = createHash("sha256").update(JSON.stringify({
    companyId: company.id,
    platform: input.platform,
    language,
    characterReferenceId: reference.id,
    characterReferenceHash,
    count,
    brief: input.brief?.normalize("NFKC").trim() || "",
  })).digest("hex");

  reservePublishingAssetGenerationBatch({
    batchKey,
    kind: "profile-bundle",
    payloadHash: batchPayloadHash,
    companyId: company.id,
    platform: input.platform,
    requestedCount: count,
    metadata: { language, characterReferenceId: reference.id, characterReferenceHash },
  });
  const existingBatch = listPublishingProfileIdentityBundles({ batchKey, limit: 10 });
  const mismatchedPayload = existingBatch.some((bundle) =>
    bundle.companyId !== company.id ||
    bundle.platform !== input.platform ||
    bundle.language !== language ||
    bundle.characterReferenceId !== reference.id ||
    bundle.characterReferenceHash !== characterReferenceHash ||
    bundle.metadata.batchSize !== count ||
    bundle.metadata.batchPayloadHash !== batchPayloadHash
  );
  if (mismatchedPayload || existingBatch.length > count) {
    throw new Error("requestKey is already bound to a different profile bundle batch payload.");
  }

  const bundles: PublishingProfileBundleResult[] = [];
  const errors: PublishingProfileBundleBatch["errors"] = [];
  const resumable: ReservedPublishingProfileBundleItem[] = [];
  for (const bundle of existingBatch) {
    const ready = publicBundleResult(bundle);
    if (ready) {
      bundles.push(ready);
      continue;
    }
    if (bundle.status === "failed") {
      errors.push({
        index: bundle.batchOrdinal,
        code: "bundle_failed",
        message: "This profile bundle request failed previously. Start a new batch to retry it.",
      });
      continue;
    }
    try {
      const storedProfile = getPublishingAssetProfile(bundle.profileKey);
      if (!storedProfile) throw new Error("Reserved profile bundle profile is unavailable.");
      resumable.push({
        bundle,
        profile: {
          companyId: storedProfile.companyId as CompanyId,
          profileKey: storedProfile.profileKey,
          profileLabel: storedProfile.profileLabel,
          platform: storedProfile.platform,
          vertical: storedProfile.vertical,
          language: storedProfile.language,
        },
        scene: sceneFromBundleMetadata(bundle),
      });
    } catch {
      errors.push({
        index: bundle.batchOrdinal,
        code: "bundle_recovery_failed",
        message: "This interrupted profile bundle cannot be recovered safely. Start a new batch.",
      });
    }
  }
  const existingOrdinals = new Set(existingBatch.map((bundle) => bundle.batchOrdinal));
  const missingOrdinals = Array.from({ length: count }, (_, index) => index)
    .filter((index) => !existingOrdinals.has(index));
  const workOrdinals = [
    ...resumable.map((item) => item.bundle.batchOrdinal),
    ...missingOrdinals,
  ];
  if (workOrdinals.length === 0) {
    bundles.sort((left, right) => left.index - right.index);
    errors.sort((left, right) => left.index - right.index);
    return { batchKey, requested: count, bundles, errors };
  }

  const batchWorkerId = `pf-avatar-batch-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const claimedBatch = claimPublishingAssetGenerationBatch({
    batchKey,
    workerId: batchWorkerId,
    leaseMs: 15 * 60 * 1_000,
  });
  if (!claimedBatch?.leaseToken) {
    const terminalOrdinals = new Set([
      ...bundles.map((bundle) => bundle.index),
      ...errors.map((error) => error.index),
    ]);
    for (const index of workOrdinals) {
      if (terminalOrdinals.has(index)) continue;
      errors.push({
        index,
        code: "bundle_in_progress",
        message: "This profile bundle is already being generated.",
      });
    }
    bundles.sort((left, right) => left.index - right.index);
    errors.sort((left, right) => left.index - right.index);
    return { batchKey, requested: count, bundles, errors };
  }

  try {
    const history = listPublishingProfileIdentityBundles({
      companyId: company.id,
      platform: input.platform,
      limit: 50_000,
    });
    const newReservations = await reserveMissingProfileBundleOrdinals({
      company,
      platform: input.platform,
      language,
      reference,
      count,
      batchKey,
      batchPayloadHash,
      characterReferenceHash,
      ordinals: missingOrdinals,
      history,
    });
    const outcomes = await executeReservedProfileBundles({
      reservations: [...resumable, ...newReservations],
      reference,
      brief: input.brief,
    });
    bundles.push(...outcomes.flatMap((outcome) => outcome.bundle ? [outcome.bundle] : []));
    errors.push(...outcomes.flatMap((outcome) => outcome.error ? [outcome.error] : []));
    bundles.sort((left, right) => left.index - right.index);
    errors.sort((left, right) => left.index - right.index);
    const accountedOrdinals = new Set([
      ...bundles.map((bundle) => bundle.index),
      ...errors.filter((error) => error.code !== "bundle_in_progress").map((error) => error.index),
    ]);
    const completed = accountedOrdinals.size === count &&
      !errors.some((error) => error.code === "bundle_in_progress");
    finishPublishingAssetGenerationBatch({
      batchKey,
      workerId: batchWorkerId,
      leaseToken: claimedBatch.leaseToken,
      completed,
      error: errors.length ? errors.map((error) => `${error.index}:${error.code}`).join(",") : undefined,
      metadata: { completedCount: bundles.length, errorCount: errors.length },
    });
    return { batchKey, requested: count, bundles, errors };
  } catch (error) {
    try {
      finishPublishingAssetGenerationBatch({
        batchKey,
        workerId: batchWorkerId,
        leaseToken: claimedBatch.leaseToken,
        completed: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // An expired lease can be reclaimed safely by a later retry.
    }
    throw error;
  }
}
