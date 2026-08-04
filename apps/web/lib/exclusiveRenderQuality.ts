import "server-only";

import { textLooksLikeCallToAction } from "@/lib/ctaAudio";
import {
  buildExclusiveVisualContract,
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveTopicScopeAuthorityForContract,
  isExclusiveVisualContractAuthority,
  isExclusiveVisualContract,
  isTopicAuthoredExclusiveContract,
  type ExclusiveVisualContract,
  type ExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
} from "@/lib/exclusiveVisualContract";
import { getBrandPlaybook } from "@/lib/brandPlaybooks";
import { parseScript } from "@/lib/parseScript";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import {
  validateProductionInventoryScript,
  validateStrictSourceFreeCanonicalCopy,
} from "@/lib/scriptGeneration";
import { validateTopicBoundScriptFacts } from "@/lib/topicCardAuthoring";
import type { ScriptMode } from "@/lib/types";

export type ExclusiveRenderPreflightCode =
  | "EXCLUSIVE_SCRIPT_MODE_MISMATCH"
  | "EXCLUSIVE_BROLL_REQUIRED"
  | "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED"
  | "EXCLUSIVE_VISUAL_CONTRACT_INVALID"
  | "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED"
  | "EXCLUSIVE_VISUAL_PREFLIGHT_FAILED";

export class ExclusiveRenderPreflightError extends Error {
  readonly code: ExclusiveRenderPreflightCode;
  readonly issues: string[];

  constructor(params: {
    message: string;
    code: ExclusiveRenderPreflightCode;
    issues?: readonly string[];
  }) {
    super(params.message);
    this.name = "ExclusiveRenderPreflightError";
    this.code = params.code;
    this.issues = [...(params.issues ?? [])];
  }
}

export function isGoldenExclusiveRenderCompany(companyId: string): boolean {
  return companyId === "dapital" || companyId === "cluely";
}

export function isBrandedGoldenExclusiveScript(companyId: string, script: string): boolean {
  if (!isGoldenExclusiveRenderCompany(companyId)) return false;
  const company = resolveCompanyConfig(companyId);
  if (!company) return false;
  const aliases = [company.id, company.name, ...company.mentionAliases]
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return (aliases.length > 0 && new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i").test(script)) ||
    textLooksLikeCallToAction(script);
}

/**
 * Non-ad technical explainers remain compatible with historical read/repair
 * paths. Every soft-ad/inferred Dapital or Cluely render, and every branded
 * technical request, must rebuild the server-owned visual contract.
 */
export function requiresExclusiveRenderQuality(params: {
  companyId: string;
  script: string;
  scriptMode?: ScriptMode;
}): boolean {
  if (!isGoldenExclusiveRenderCompany(params.companyId)) return false;
  return params.scriptMode !== "technical_explainer" ||
    isBrandedGoldenExclusiveScript(params.companyId, params.script);
}

/**
 * Resolves the persisted authoring authority used by segment repair.
 * Props and the sidecar are written in different phases by generation paths,
 * so two distinct valid digests are a torn state, not a basis for choosing
 * whichever version happens to match caller-supplied script text. Failing
 * closed prevents a stale client from rolling newer props back through
 * another paid planner/TTS/media pass.
 */
export function resolveStoredExclusiveAuthoringAuthority(params: {
  companyId: string;
  script: string;
  propsAuthority?: unknown;
  sidecarAuthority?: unknown;
}): ExclusiveVisualContractAuthority | undefined {
  for (const [label, value] of [
    ["props", params.propsAuthority],
    ["sidecar", params.sidecarAuthority],
  ] as const) {
    if (value !== undefined && !isExclusiveVisualContractAuthority(value)) {
      throw new ExclusiveRenderPreflightError({
        message: `Existing visual contract ${label} authority is malformed or its digest does not match.`,
        code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
      });
    }
  }
  const candidates = [...new Map(
    [params.propsAuthority, params.sidecarAuthority]
      .filter((authority): authority is ExclusiveVisualContractAuthority =>
        isExclusiveVisualContractAuthority(authority)
      )
      .map((authority) => [authority.digest, authority] as const),
  ).values()];
  if (candidates.length === 0) return undefined;
  if (candidates.length > 1) {
    throw new ExclusiveRenderPreflightError({
      message: "Existing props and visual contract sidecar contain conflicting authorities; segment repair stopped before paid work.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }
  const authority = candidates[0];
  const issues = validateExclusiveVisualContractBinding(
    authority.contract,
    params.companyId,
    params.script,
  );
  if (issues.length > 0) {
    throw new ExclusiveRenderPreflightError({
      message: "Existing visual authority does not bind the pre-edit script.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
      issues: issues.map((issue) => `${authority.digest.slice(0, 12)}: ${issue}`),
    });
  }
  return authority;
}

type CandidateLoader = NonNullable<
  Parameters<typeof buildExclusiveVisualContract>[0]["candidateLoader"]
>;

/**
 * Rebuilds authority from the current server-side asset inventory. Call this
 * before planners, TTS, AI media, or rendering. `sourceUrl`/post text are not
 * accepted here and can never become evidence receipts by accident.
 */
export async function rebuildExclusiveRenderQualityContract(params: {
  companyId: string;
  script: string;
  scriptMode?: ScriptMode;
  enableBroll: boolean;
  submittedContract?: unknown;
  /** A digest-verified prior authority whose reference and current plan
   * version may be inherited while rebuilding a user-edited script. The
   * caller must first verify that it binds the pre-edit script. */
  authoringAuthority?: unknown;
  referenceId?: string;
  candidateLoader?: CandidateLoader;
}): Promise<ExclusiveVisualContract | undefined> {
  const qualityRequired = requiresExclusiveRenderQuality(params) ||
    params.authoringAuthority !== undefined;
  if (!qualityRequired) return undefined;

  if (
    params.scriptMode === "technical_explainer" &&
    isBrandedGoldenExclusiveScript(params.companyId, params.script)
  ) {
    throw new ExclusiveRenderPreflightError({
      message: "Branded Dapital/Cluely scripts cannot use technical_explainer to bypass the exclusive quality contract.",
      code: "EXCLUSIVE_SCRIPT_MODE_MISMATCH",
    });
  }
  if (!params.enableBroll) {
    throw new ExclusiveRenderPreflightError({
      message: "Dapital/Cluely soft-ad renders require approved B-roll.",
      code: "EXCLUSIVE_BROLL_REQUIRED",
    });
  }
  if (params.submittedContract !== undefined && !isExclusiveVisualContract(params.submittedContract)) {
    throw new ExclusiveRenderPreflightError({
      message: "qualityContract is malformed.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }
  if (
    params.authoringAuthority !== undefined &&
    !isExclusiveVisualContractAuthority(params.authoringAuthority)
  ) {
    throw new ExclusiveRenderPreflightError({
      message: "authoringAuthority is malformed or its digest does not match.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }
  if (params.submittedContract !== undefined && params.authoringAuthority !== undefined) {
    throw new ExclusiveRenderPreflightError({
      message: "Provide either a script-bound qualityContract or a prior authoringAuthority, not both.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }

  const submittedContract = isExclusiveVisualContract(params.submittedContract)
    ? params.submittedContract
    : undefined;
  const authoringAuthority = isExclusiveVisualContractAuthority(params.authoringAuthority)
    ? params.authoringAuthority as ExclusiveVisualContractAuthority
    : undefined;
  const authoringContract = submittedContract ?? authoringAuthority?.contract;
  if (
    authoringAuthority &&
    (
      authoringContract?.companyId !== params.companyId ||
      !authoringContract.approved ||
      authoringContract.errors.length > 0 ||
      authoringContract.authoringPlanVersion !==
        EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION
    )
  ) {
    throw new ExclusiveRenderPreflightError({
      message: "Prior authoring authority is not approved current semantic visual authority for this company.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }
  if (
    !authoringContract ||
    authoringContract.authoringPlanVersion !==
      EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION
  ) {
    throw new ExclusiveRenderPreflightError({
      message: `Exclusive paid production requires exact same-reference ${EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION} visual authority.`,
      code: "EXCLUSIVE_AUTHORING_AUTHORITY_REQUIRED",
    });
  }
  const dialogueLineCount = parseScript(params.script).length;
  if (dialogueLineCount !== 12) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive script failed the pre-TTS production gate.",
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: [
        `${EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION} requires exactly 12 dialogue lines (got ${dialogueLineCount}).`,
      ],
    });
  }
  const company = resolveCompanyConfig(params.companyId);
  if (!company) {
    throw new ExclusiveRenderPreflightError({
      message: `Unknown company ${params.companyId}.`,
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: [`Unknown company ${params.companyId}.`],
    });
  }
  const playbook = getBrandPlaybook(company);
  const approvedCtaTokens = [
    ...(playbook?.cta_library.comment_keywords.map((item) => item.keyword) ?? []),
    ...(playbook?.cta_library.discount_codes.map((item) => item.code) ?? []),
  ];
  const contentOnly = authoringContract.integrationStyle === "none";
  const topicScopeAuthority = exclusiveTopicScopeAuthorityForContract(authoringContract);
  const deterministicIssues = [...new Set([
    ...validateProductionInventoryScript(
      params.companyId,
      params.script,
      submittedContract,
      // On the segment-repair path the authority arrives as authoringAuthority
      // and submittedContract is undefined, so the topic scope has to be read
      // from the resolved authoring contract instead.
      topicScopeAuthority
        ? {
            topicSourced: true,
            topicFactClaims: topicScopeAuthority.factClaims,
          }
        : {},
    ),
    ...(topicScopeAuthority
      ? validateTopicBoundScriptFacts(
          params.script,
          topicScopeAuthority.factClaims,
          { forbidUnreceiptedPlainCounts: params.companyId === "cluely" },
        )
      : []),
    ...validateStrictSourceFreeCanonicalCopy(
      params.companyId,
      params.script,
      approvedCtaTokens,
      true,
      contentOnly ? { contentOnly: true } : {},
    ),
  ])];
  if (deterministicIssues.length > 0) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive script failed the pre-TTS production gate.",
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: deterministicIssues,
    });
  }
  const rebuilt = await buildExclusiveVisualContract({
    companyId: params.companyId,
    referenceId: authoringContract?.referenceId ?? params.referenceId ?? "runtime",
    script: params.script,
    approvedCtaTokens,
    authoringPlanVersion: authoringContract.authoringPlanVersion,
    ...(authoringContract.integrationStyle
      ? { integrationStyle: authoringContract.integrationStyle }
      : {}),
    // Topic provenance MUST survive the rebuild. Without it the rebuilt
    // contract no longer knows it came from a news card, and every topic-card
    // relaxation would re-block here — after the script already passed
    // authoring. Absent on every legacy contract, so the rebuild stays
    // byte-identical (and digest-identical) for evergreen scripts.
    ...(topicScopeAuthority
      ? {
          topicScope: {
            topicId: topicScopeAuthority.topicId,
            factClaims: topicScopeAuthority.factClaims,
          },
        }
      : {}),
    sourceReceipts: authoringContract.lines.flatMap((line) =>
      line.sourceReceiptId && line.assetIds[0]
        ? [{
            receiptId: line.sourceReceiptId,
            proofAssetId: line.assetIds[0],
            claim: line.spokenText,
          }]
        : []
    ),
    candidateLoader: params.candidateLoader,
  });
  if (!rebuilt.approved) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive script has no complete approved visual plan, so generation stopped before paid work.",
      code: "EXCLUSIVE_VISUAL_PREFLIGHT_FAILED",
      issues: rebuilt.errors,
    });
  }
  if (
    rebuilt.authoringPlanVersion !== authoringContract.authoringPlanVersion ||
    rebuilt.authoringPlanVersion !== EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION
  ) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive visual rebuild did not preserve the current authoring plan authority.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }
  const rebuiltDeterministicIssues = validateProductionInventoryScript(
    params.companyId,
    params.script,
    rebuilt,
  );
  if (rebuiltDeterministicIssues.length > 0) {
    throw new ExclusiveRenderPreflightError({
      message: "Rebuilt exclusive script failed the final pre-TTS production gate.",
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: rebuiltDeterministicIssues,
    });
  }
  // topicId is a build input, but the rest of the topic attribution is accept-
  // time metadata the rebuild never sees. Dropping it left every rebuilt news
  // render with blank hookFamily/niche/score in forgeFeatureSync's attribution
  // scan. Carried only alongside a resolved topic scope, so evergreen rebuilds
  // stay byte- and digest-identical.
  if (!isTopicAuthoredExclusiveContract(rebuilt)) return rebuilt;
  return {
    ...rebuilt,
    ...(authoringContract.hookFamily !== undefined
      ? { hookFamily: authoringContract.hookFamily }
      : {}),
    ...(authoringContract.topicNicheFrame !== undefined
      ? { topicNicheFrame: authoringContract.topicNicheFrame }
      : {}),
    ...(authoringContract.topicScore !== undefined
      ? { topicScore: authoringContract.topicScore }
      : {}),
  };
}
