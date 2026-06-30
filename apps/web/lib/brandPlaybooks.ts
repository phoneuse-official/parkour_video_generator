import "server-only";

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import type { CompanyConfig, CompanyId } from "@/config/brand";

type HookTerritory = {
  id: string;
  hook_types: string[];
  bridge_fit: string;
};

type CtaKeyword = {
  keyword: string;
  use_when: string;
  promise: string;
};

type SlotRule = {
  preferred_asset_intents: string[];
  banned_asset_intents?: string[];
  max_slots_default?: number;
  readable_text_allowed?: boolean;
  hook_graphic_mode?: string;
};

type SlotDistributionRule = {
  min_pct: number;
  max_pct: number;
};

type ScriptMode = "soft_ad_short" | "fix_tutorial" | "technical_explainer" | "tool_or_resource";

type ScriptModeRule = {
  semantic_beats: [number, number];
  rendered_lines: [number, number];
  product_placement_pct: { min: number; max: number };
};

type ModeSlotDistribution = Record<
  ScriptMode,
  Record<
    "hook_graphic" | "proof_source" | "screen_recording_ui" | "concept_diagram" | "reaction_meme" | "product_cta",
    SlotDistributionRule
  >
>;

export type VisualQualityRules = {
  recommended_slot_distribution: Record<string, SlotDistributionRule>;
  mode_slot_distribution: ModeSlotDistribution;
  broll_reuse_rules: {
    require_reuse_reason: boolean;
    allowed_reasons: Array<"same_mechanism_new_step" | "before_after_comparison" | "source_reinforcement">;
    fail_if_reused_without_reason: boolean;
  };
  meme_rules: {
    max_slots_default: number;
    require_reaction_context: boolean;
    allowed_contexts: string[];
    banned_families: string[];
  };
  generated_visual_rules: {
    generated_text_allowed: boolean;
    fake_ui_allowed: boolean;
    fake_chart_allowed: boolean;
    use_when: string[];
  };
  proof_visual_rules: {
    generated_proof_allowed: boolean;
    require_readable_real_source: boolean;
    preferred_sources: string[];
  };
  product_bridge_rules: {
    generated_product_ui_allowed: boolean;
    required_asset_types: string[];
  };
  cta_visual_rules: {
    prefer_branded_card: boolean;
    allowed_asset_types: string[];
  };
};

export type BrandPlaybook = {
  version: string;
  source_markdown: string;
  brand_id: CompanyId;
  brand_name: string;
  aliases: string[];
  asset_folder: string;
  default_discount_code?: string;
  website_url?: string;
  positioning: {
    one_line: string;
    core_user: string;
    core_pain: string;
    desired_outcome: string;
    must_not_be_described_as: string[];
  };
  claims: {
    official_facts: string[];
    authorized_claims: string[];
    banned_claims: string[];
    source_required_for: string[];
  };
  target_users: Array<{
    id: string;
    likely_hooks: string[];
  }>;
  hook_territories: HookTerritory[];
  product_bridge_patterns: string[];
  broll_slot_rules: Record<string, SlotRule>;
  script_rules: {
    default_line_count: number[];
    script_modes: Record<ScriptMode, ScriptModeRule>;
    required_labels: string[];
    product_placement_pct: { min: number; max: number };
    direct_ad_can_override_product_placement: boolean;
    wrong_brand_checks: string[];
  };
  broll_defaults: {
    density: string;
    default_structure: string;
    hook_window_sec: number[];
    proof_readable_text_allowed: boolean;
    generated_text_allowed: boolean;
    generated_fake_ui_allowed: boolean;
    generated_fake_logo_allowed: boolean;
    generated_fake_chart_allowed: boolean;
    product_generated_ui_allowed: boolean;
    source_enhanced_ai_hook_graphic: boolean;
  };
  acquisition_rules: {
    discovery_scope: string;
    default_auto_use: boolean;
    priority: string[];
    proof_slots_require_real_source: boolean;
    product_slots_require_approved_brand_asset: boolean;
  };
  video_broll_rules: {
    preferred_types: string[];
    use_when: string[];
    banned: string[];
  };
  source_policy: {
    real_screenshot_text_allowed: boolean;
    real_video_text_allowed: boolean;
    generated_visual_text_allowed: boolean;
    generated_visual_can_satisfy_proof: boolean;
  };
  publish_safety_metadata: {
    required_fields: string[];
    blocking_failures: string[];
  };
  visual_quality_rules: VisualQualityRules;
  sop_gate_policy: {
    mode: "observe_only" | "warn_only" | "enforce";
    blocking_enabled: boolean;
    status_actions: {
      pass: "pass" | "observe" | "warn" | "would_block" | "block";
      needs_review: "pass" | "observe" | "warn" | "would_block" | "block";
      fail: "pass" | "observe" | "warn" | "would_block" | "block";
    };
    hard_block_candidates: string[];
    notes?: string;
  };
  cta_library: {
    comment_keywords: CtaKeyword[];
    discount_codes: Array<{
      code: string;
      offer: string;
      use_when: string;
    }>;
    banned_ctas: string[];
  };
  qa_rules: {
    fail_if: string[];
    pass_if: string[];
  };
};

const PLAYBOOK_IDS = new Set<CompanyId>([
  "interviewcoder",
  "cluely",
  "levelsfyi",
  "dapital",
]);

const cache = new Map<CompanyId, BrandPlaybook | null>();

function findRepoRoot(startDir = process.cwd()): string {
  let current = startDir;
  while (true) {
    if (
      existsSync(path.join(current, "brand_playbooks")) &&
      existsSync(path.join(current, "pnpm-workspace.yaml"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return startDir;
    }
    current = parent;
  }
}

function parseYamlWithRuby(filePath: string): unknown {
  const script = "require 'yaml'; require 'json'; puts JSON.generate(YAML.load_file(ARGV[0]))";
  const output = execFileSync("ruby", ["-e", script, filePath], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  return JSON.parse(output);
}

function isSupportedPlaybookId(id: CompanyId): boolean {
  return PLAYBOOK_IDS.has(id);
}

export function getBrandPlaybook(companyOrId: CompanyConfig | CompanyId): BrandPlaybook | null {
  const brandId = typeof companyOrId === "string" ? companyOrId : companyOrId.id;
  if (!isSupportedPlaybookId(brandId)) {
    return null;
  }

  if (cache.has(brandId)) {
    return cache.get(brandId) ?? null;
  }

  const repoRoot = findRepoRoot();
  const playbookPath = path.join(repoRoot, "brand_playbooks", `${brandId}.yaml`);
  if (!existsSync(playbookPath)) {
    cache.set(brandId, null);
    return null;
  }

  const parsed = parseYamlWithRuby(playbookPath) as BrandPlaybook;
  cache.set(brandId, parsed);
  return parsed;
}

export function getScriptRules(companyOrId: CompanyConfig | CompanyId): BrandPlaybook["script_rules"] | null {
  return getBrandPlaybook(companyOrId)?.script_rules ?? null;
}

export function getBrollRules(companyOrId: CompanyConfig | CompanyId): Pick<
  BrandPlaybook,
  "broll_defaults" | "broll_slot_rules" | "video_broll_rules" | "source_policy" | "acquisition_rules" | "publish_safety_metadata" | "visual_quality_rules"
> | null {
  const playbook = getBrandPlaybook(companyOrId);
  if (!playbook) return null;
  return {
    broll_defaults: playbook.broll_defaults,
    broll_slot_rules: playbook.broll_slot_rules,
    video_broll_rules: playbook.video_broll_rules,
    source_policy: playbook.source_policy,
    acquisition_rules: playbook.acquisition_rules,
    publish_safety_metadata: playbook.publish_safety_metadata,
    visual_quality_rules: playbook.visual_quality_rules,
  };
}

function compactList(items: string[], maxItems = 10): string {
  return items.slice(0, maxItems).join(" | ");
}

export function formatPlaybookScriptRulesForPrompt(company: CompanyConfig): string {
  const playbook = getBrandPlaybook(company);
  if (!playbook) return "";

  const placement = playbook.script_rules.product_placement_pct;
  const territories = playbook.hook_territories
    .slice(0, 20)
    .map((territory) => `${territory.id} (${territory.hook_types.join("/")}: ${territory.bridge_fit})`)
    .join("; ");
  const ctas = playbook.cta_library.comment_keywords
    .map((cta) => `${cta.keyword}: ${cta.promise} when ${cta.use_when}`)
    .join("; ");
  const scriptModes = Object.entries(playbook.script_rules.script_modes)
    .map(([mode, rule]) => `${mode}: semantic beats ${rule.semantic_beats.join("-")}, rendered lines ${rule.rendered_lines.join("-")}, product ${rule.product_placement_pct.min}-${rule.product_placement_pct.max}%`)
    .join("; ");

  return [
    `[BRAND PLAYBOOK SCRIPT RULES: ${playbook.brand_id}]`,
    `Required line labels: ${playbook.script_rules.required_labels.join(", ")}.`,
    `Default dialogue length: ${playbook.script_rules.default_line_count.join("-")} lines.`,
    `Supported script modes: ${scriptModes}.`,
    `Default product placement: ${placement.min}-${placement.max}% of script progress unless direct-ad brief overrides.`,
    `Approved hook territories: ${territories}.`,
    `CTA library: ${ctas}.`,
    `Banned claims: ${compactList(playbook.claims.banned_claims, 8)}.`,
    `Wrong-brand checks: ${playbook.script_rules.wrong_brand_checks.join(", ")}.`,
    `Script QA fail conditions: ${compactList(playbook.qa_rules.fail_if, 8)}.`,
  ].join("\n");
}

export function formatActiveScriptModeForPrompt(
  company: CompanyConfig,
  scriptMode: ScriptMode,
): string {
  const playbook = getBrandPlaybook(company);
  const modeRule = playbook?.script_rules.script_modes[scriptMode];
  if (!playbook || !modeRule) {
    return [
      `[ACTIVE SCRIPT MODE: ${scriptMode}]`,
      "Follow the global SOP for this script mode.",
      scriptMode === "soft_ad_short"
        ? "Use hook -> proof/context -> tension -> late product bridge -> CTA."
        : "",
      scriptMode === "tool_or_resource"
        ? "Lead with resource value. Preserve repo/site/tool proof before the product bridge."
        : "",
      scriptMode === "technical_explainer"
        ? "Explain the mechanism with concrete cause/effect and a tension line before the product bridge."
        : "",
      scriptMode === "fix_tutorial"
        ? "Use step/workflow lines with concrete actions before the product bridge."
        : "",
    ].filter(Boolean).join("\n");
  }

  return [
    `[ACTIVE SCRIPT MODE: ${scriptMode}]`,
    `Semantic beats: ${modeRule.semantic_beats.join("-")}. Rendered lines: ${modeRule.rendered_lines.join("-")}.`,
    `Product placement must land at ${modeRule.product_placement_pct.min}-${modeRule.product_placement_pct.max}% of script progress.`,
    "Write only for this active mode; do not blend in another mode unless the source explicitly requires it.",
    scriptMode === "soft_ad_short"
      ? "Required structure: outside hook, proof/context, tension, natural product bridge, CTA."
      : "",
    scriptMode === "tool_or_resource"
      ? "Required structure: useful resource/tool hook, real proof/source, why the resource alone is not enough, product bridge, resource-themed CTA."
      : "",
    scriptMode === "technical_explainer"
      ? "Required structure: mechanism hook, concrete concept explanation, failure/tension scenario, product bridge, checklist-style CTA."
      : "",
    scriptMode === "fix_tutorial"
      ? "Required structure: broken workflow hook, 2-3 concrete steps, pressure/tension, product bridge, tutorial/checklist CTA."
      : "",
  ].filter(Boolean).join("\n");
}

export function formatPlaybookBrollRulesForPrompt(company: CompanyConfig): string {
  const rules = getBrollRules(company);
  if (!rules) return "";

  const slotSummary = Object.entries(rules.broll_slot_rules)
    .map(([slot, rule]) => `${slot}: prefer ${rule.preferred_asset_intents.join("/")}; ban ${(rule.banned_asset_intents ?? []).join("/") || "none"}`)
    .join("; ");
  const distributionSummary = Object.entries(rules.visual_quality_rules.recommended_slot_distribution)
    .map(([slot, range]) => `${slot} ${range.min_pct}-${range.max_pct}%`)
    .join("; ");
  const modeDistributionSummary = Object.entries(rules.visual_quality_rules.mode_slot_distribution)
    .map(([mode, distribution]) => {
      const ranges = Object.entries(distribution)
        .map(([slot, range]) => `${slot} ${range.min_pct}-${range.max_pct}%`)
        .join(", ");
      return `${mode}: ${ranges}`;
    })
    .join(" | ");

  return [
    `[BRAND PLAYBOOK B-ROLL RULES: ${company.id}]`,
    `Density: ${rules.broll_defaults.density}; structure: ${rules.broll_defaults.default_structure}; hook window: ${rules.broll_defaults.hook_window_sec.join("-")} seconds.`,
    `Source-enhanced AI hook graphic: ${rules.broll_defaults.source_enhanced_ai_hook_graphic}.`,
    `Proof/source screenshots and real videos may keep readable text: ${rules.source_policy.real_screenshot_text_allowed && rules.source_policy.real_video_text_allowed}.`,
    `Generated visuals must have no readable text: ${!rules.source_policy.generated_visual_text_allowed}; generated visuals can satisfy factual proof: ${rules.source_policy.generated_visual_can_satisfy_proof}.`,
    `Generated fake UI/logo/chart allowed: ${rules.broll_defaults.generated_fake_ui_allowed}/${rules.broll_defaults.generated_fake_logo_allowed}/${rules.broll_defaults.generated_fake_chart_allowed}.`,
    `Product generated UI allowed: ${rules.broll_defaults.product_generated_ui_allowed}.`,
    `Recommended slot distribution: ${distributionSummary}.`,
    `Mode-specific slot distribution: ${modeDistributionSummary}.`,
    `B-roll reuse requires reuseReason=${rules.visual_quality_rules.broll_reuse_rules.require_reuse_reason}; allowed reasons: none, ${rules.visual_quality_rules.broll_reuse_rules.allowed_reasons.join(", ")}. Reuse is only for same mechanism new step, before/after comparison, or source reinforcement.`,
    `Meme cap: ${rules.visual_quality_rules.meme_rules.max_slots_default}; require reaction context: ${rules.visual_quality_rules.meme_rules.require_reaction_context}; banned meme families: ${rules.visual_quality_rules.meme_rules.banned_families.join(", ")}.`,
    `CTA should prefer branded card: ${rules.visual_quality_rules.cta_visual_rules.prefer_branded_card}; product bridge required asset types: ${rules.visual_quality_rules.product_bridge_rules.required_asset_types.join(", ")}.`,
    `Acquisition scope: ${rules.acquisition_rules.discovery_scope}; default auto use: ${rules.acquisition_rules.default_auto_use}; priority: ${rules.acquisition_rules.priority.join(" > ")}.`,
    `Video B-roll preferred types: ${rules.video_broll_rules.preferred_types.join(", ")}; use when: ${rules.video_broll_rules.use_when.join(", ")}.`,
    `Slot rules: ${slotSummary}.`,
    `Required safety metadata: ${rules.publish_safety_metadata.required_fields.join(", ")}.`,
  ].join("\n");
}
