import "server-only";

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import {
  formatActiveScriptModeForPrompt,
  formatPlaybookScriptRulesForPrompt,
  getBrandPlaybook,
} from "@/lib/brandPlaybooks";
import { validateExclusiveBatchScript } from "@/lib/exclusiveBatchQuality";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { openaiStructuredOutput } from "@/lib/openai";

/**
 * Script supply subsystem — the hidden bottleneck of the 210-videos/day plan.
 * Generates Peter/Stewie dialogue scripts per company from its playbook +
 * CompanyConfig, screens them against brand guardrails, and dedups against a
 * CROSS-COMPANY ledger so two brands never ship the same-shaped script.
 *
 * Output shape matches the batch renderer's workbook rows
 * ({number, angle, script}); cli-render-batch accepts the JSON file directly.
 */

export type GeneratedScript = {
  number: number;
  angle: string;
  script: string;
};

type LedgerEntry = {
  companyId: string;
  hook: string;
  shingles: string[];
  createdAt: string;
};

const LEDGER_PATH = path.join(process.cwd(), ".local", "script-ledger.json");
/** Jaccard similarity above this vs ANY ledger entry rejects the script. */
const DEDUP_MAX_SIMILARITY = 0.35;

/** Hook opening families rotated across a batch so the workbook doesn't
 * converge on one rhetorical shape. */
const HOOK_FAMILIES = [
  "a blunt contrarian claim that sounds wrong until explained",
  "a specific number/statistic that creates an information gap",
  "a second-person pain scene the viewer is inside of ('you're on the call and…')",
  "a forbidden-knowledge tease ('nobody tells you this about…')",
  "a status contrast between two people doing the same thing differently",
  "an urgent time-decay claim (this stops working soon / others already know)",
] as const;

function normalizeForShingles(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/^(peter|stewie):/gm, "")
    .split(/[^a-z0-9']+/)
    .filter((word) => word.length > 1);
  const shingles: string[] = [];
  for (let i = 0; i + 4 <= words.length; i += 1) {
    shingles.push(words.slice(i, i + 4).join(" "));
  }
  return shingles;
}

/** Content words of a hook line (drops the speaker tag + stopwords) for
 * hook-vs-hook dedup — a repeated opener is the worst duplicate. */
export function hookWordSet(hookLine: string): Set<string> {
  const stop = new Set(["the", "a", "an", "you", "your", "youre", "i", "im", "to", "of", "and", "is", "are", "in", "on", "that", "just", "not", "so", "it", "its", "with", "for", "but"]);
  // Light stemming so "meeting"/"meetings" and "believe"/"believed" collide —
  // near-synonymous hooks were slipping past exact-word dedup on word forms.
  const stem = (word: string): string => word.replace(/(ings?|ed|es|s)$/, "");
  return new Set(
    hookLine
      .toLowerCase()
      .replace(/^(peter|stewie):/i, "")
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2 && !stop.has(word))
      .map(stem)
      .filter((word) => word.length > 2),
  );
}

export function hookSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const word of a) if (b.has(word)) intersection += 1;
  return intersection / Math.min(a.size, b.size);
}

export function scriptSimilarity(aShingles: string[], bShingles: string[]): number {
  if (aShingles.length === 0 || bShingles.length === 0) {
    return 0;
  }
  const aSet = new Set(aShingles);
  let intersection = 0;
  const bSet = new Set(bShingles);
  for (const shingle of bSet) {
    if (aSet.has(shingle)) intersection += 1;
  }
  const union = aSet.size + bSet.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

async function readLedger(): Promise<LedgerEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(LEDGER_PATH, "utf8")) as { entries?: LedgerEntry[] };
    return parsed.entries ?? [];
  } catch {
    return [];
  }
}

async function writeLedger(entries: LedgerEntry[]): Promise<void> {
  await mkdir(path.dirname(LEDGER_PATH), { recursive: true });
  const tempPath = `${LEDGER_PATH}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify({ entries }, null, 2), "utf8");
  await rename(tempPath, LEDGER_PATH);
}

export type ScriptValidationIssue = string;

export type ScriptClaimCap = { pattern: RegExp; max: number; label?: string };

/** Deterministic screening — structure, brand timing, guardrails. */
export function validateGeneratedScript(
  script: string,
  params: { brandPattern: RegExp; forbiddenPatterns: RegExp[]; claimCaps?: ScriptClaimCap[] },
): ScriptValidationIssue[] {
  const issues: ScriptValidationIssue[] = [];
  const lines = script.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 10 || lines.length > 20) {
    issues.push(`line count ${lines.length} outside 10-20`);
  }
  if (!lines.every((line) => /^(Peter|Stewie):\s?.+/.test(line))) {
    issues.push("every line must start with Peter: or Stewie:");
  }
  const firstBrandLine = lines.findIndex((line) => params.brandPattern.test(line));
  if (firstBrandLine === -1) {
    issues.push("brand never mentioned");
  } else if (firstBrandLine === 0) {
    issues.push("brand mentioned in the hook line (must stay upper-funnel)");
  }
  const tail = lines.slice(-3).join(" ").toLowerCase();
  if (!/comment|drop|send|checklist|link|code|try|download|search/.test(tail)) {
    issues.push("no CTA signal in the last three lines");
  }
  for (const pattern of params.forbiddenPatterns) {
    const hit = lines.find((line) => pattern.test(line));
    if (hit) {
      issues.push(`guardrail violation ${pattern}: "${hit.slice(0, 60)}"`);
    }
  }
  for (const cap of params.claimCaps ?? []) {
    const matching = lines.filter((line) => cap.pattern.test(line));
    if (matching.length > cap.max) {
      issues.push(
        `claim density: ${matching.length} lines match ${cap.label ?? cap.pattern} (max ${cap.max})`,
      );
    }
  }
  return issues;
}

const SCRIPTS_SCHEMA = {
  type: "object",
  required: ["scripts"],
  additionalProperties: false,
  properties: {
    scripts: {
      type: "array",
      items: {
        type: "object",
        required: ["angle", "script"],
        additionalProperties: false,
        properties: {
          angle: { type: "string", description: "3-8 word content angle title" },
          script: { type: "string", description: "Full dialogue, one 'Peter: ...' or 'Stewie: ...' line per line" },
        },
      },
    },
  },
} as const;

/** Universal claim guardrails; company-specific ones come from scriptGuardrails. */
const BASE_FORBIDDEN = [
  /guaranteed (profit|returns|results|income)/i,
  /\b(can't|cannot) lose\b/i,
  /risk[- ]free/i,
  /100% (win|success|accurate)/i,
];

export async function generateCompanyScripts(params: {
  companyId: string;
  count: number;
  startNumber?: number;
  temperature?: number;
  existingScripts?: string[];
}): Promise<{ accepted: GeneratedScript[]; rejected: Array<{ angle: string; reasons: string[] }> }> {
  const company = resolveCompanyConfig(params.companyId as never);
  if (!company) {
    throw new Error(`Unknown company "${params.companyId}" (no config and no playbook).`);
  }
  const playbook = loadBrandPlaybook(params.companyId);
  const sopPlaybook = getBrandPlaybook(company);
  const brandPattern = new RegExp(`\\b(${playbook?.brandMentionPattern ?? params.companyId})\\b`, "i");
  const forbiddenPatterns = [...BASE_FORBIDDEN];
  const claimCaps = (playbook?.scriptClaimCaps ?? []).map((cap) => ({
    pattern: new RegExp(`\\b(${cap.pattern})\\b`, "i"),
    max: cap.max,
    label: cap.label,
  }));
  const placement = sopPlaybook?.script_rules.script_modes.soft_ad_short?.product_placement_pct ??
    sopPlaybook?.script_rules.product_placement_pct;
  const allowedCtas = [
    ...(sopPlaybook?.cta_library.comment_keywords.map((item) => item.keyword) ?? []),
    ...(sopPlaybook?.cta_library.discount_codes.map((item) => item.code) ?? []),
  ];

  const persistedLedger = await readLedger();
  const existingLedger: LedgerEntry[] = (params.existingScripts ?? []).map((script) => ({
    companyId: params.companyId,
    hook: script.split("\n")[0] ?? "",
    shingles: normalizeForShingles(script),
    createdAt: "",
  }));
  const ledger = [...persistedLedger, ...existingLedger];
  const accepted: GeneratedScript[] = [];
  const rejected: Array<{ angle: string; reasons: string[] }> = [];
  const batchSize = 5;
  let nextNumber = params.startNumber ?? 1;
  let attempts = 0;
  const maxAttempts = Math.ceil(params.count / batchSize) * 6;

  const gen = playbook?.scriptGen;
  const hookStyles = gen?.hookStyles?.length ? gen.hookStyles : HOOK_FAMILIES;
  const peterPersona = gen?.peterPersona ?? "authority who explains";
  const stewiePersona = gen?.stewiePersona ?? "chaotic reactor who asks/panics";
  const sourceFreePlaybookAngles = sopPlaybook?.hook_territories
    .filter((territory) => !/private|spacex|neuralink|anduril|powell|fed|authority|news/i.test(territory.id))
    .map((territory) => `${territory.id}: ${territory.bridge_fit}`) ?? [];
  // Generated inventory has no per-script source attachment, so prefer the
  // authoritative YAML territories and exclude explicitly source-led lanes.
  // The older creative JSON contains several historical capabilities that
  // are no longer approved for unsourced production scripts.
  const angles = sourceFreePlaybookAngles.length > 0
    ? sourceFreePlaybookAngles
    : (gen?.contentAngles?.length ? gen.contentAngles : company.contentAngles) ?? [];
  // Angle QUEUE: each angle yields at most one accepted script per pass —
  // word-level dedup alone lets the model re-cover the same CONCEPT many
  // times in fresh phrasing (7× "being flat is a position" in one run).
  const angleQueue = angles.map((brief, i) => ({ id: `A${String(i + 1).padStart(2, "0")}`, brief }));
  const consumed = new Set<string>();
  while (accepted.length < params.count && attempts < maxAttempts) {
    attempts += 1;
    const family = hookStyles[(attempts - 1) % hookStyles.length];
    let availableAngles = angleQueue.filter((a) => !consumed.has(a.id));
    if (availableAngles.length === 0 && angleQueue.length > 0) {
      // More scripts requested than angles exist — allow a second pass.
      consumed.clear();
      availableAngles = [...angleQueue];
    }
    // Later retry rounds shuffle the queue head so a repeatedly-failing angle
    // doesn't starve the ones behind it.
    const rotation = attempts <= Math.ceil(params.count / batchSize) ? 0 : (attempts * 7) % Math.max(1, availableAngles.length);
    const angleWindow = [...availableAngles.slice(rotation), ...availableAngles.slice(0, rotation)].slice(0, batchSize);
    const avoidHooks = [...ledger.slice(-80).map((entry) => entry.hook), ...accepted.map((s) => s.script.split("\n")[0])]
      .slice(-90)
      .join("\n");
    const prompt = [
      `Write ${angleWindow.length || batchSize} distinct short-form video dialogue scripts for the brand "${company.name}".`,
      formatPlaybookScriptRulesForPrompt(company),
      formatActiveScriptModeForPrompt(company, "soft_ad_short"),
      sopPlaybook
        ? [
            "AUTHORITY ORDER: the YAML brand playbook below overrides any conflicting creative/voice brief.",
            `Official facts you may paraphrase without adding new details: ${sopPlaybook.claims.official_facts.join(" | ")}`,
            `Authorized framing: ${sopPlaybook.claims.authorized_claims.join(" | ")}`,
            `Source-required topics: ${sopPlaybook.claims.source_required_for.join(" | ")}`,
            "This batch has no per-script source attachment. Avoid exact statistics, prices, performance numbers, named policy claims, and source-required claims entirely.",
          ].join("\n")
        : "",
      gen?.brandVoice ? `BRAND VOICE (this is the whole point — commit to it): ${gen.brandVoice}` : "",
      `Format: two speakers. Peter — ${peterPersona}. Stewie — ${stewiePersona}. One line per row, each starting exactly "Peter: " or "Stewie: ". 12-16 lines per script, ~45-60 seconds spoken. Dialogue must sound like two funny characters riffing, NOT an ad read — real banter, punchlines, interruptions.`,
      `Structure per script: a HARD-HITTING cold hook in line 1 that could stop a scroll on its own (no brand mention in line 1) -> prove or contextualize the hook -> build a clear tension/failure moment -> first brand mention of ${company.name} only after that tension -> a payoff that lands the flex -> CTA in the last two lines. Vary the structure across scripts — do NOT reuse the same beats or the same "What's that?" turn every time.`,
      placement
        ? `HARD product timing: the FIRST ${company.name} mention must land at ${placement.min}-${placement.max}% of dialogue lines. For a 12-line script that means line ${Math.ceil((placement.min / 100) * 12)} or later; for a 16-line script line ${Math.ceil((placement.min / 100) * 16)} or later. Earlier brand mentions are rejected.`
        : "",
      allowedCtas.length
        ? `HARD CTA vocabulary: use exactly one approved keyword/code in the final two lines: ${allowedCtas.join(", ")}. Do not invent alternatives.`
        : "",
      `Hook style for this batch (make line 1 genuinely punchy, specific, and scroll-stopping — NOT a "did you know X%" stat dump): ${family}.`,
      `HARD hook rules: line 1 must be a BOLD declarative punch or direct callout that could be a standalone caption — never open with "Sometimes...", "I wish...", "You ever...", "Salary talks always...", or any soft/warm-up setup. And NEVER use the "Cluely? What's that?" (or any "what's that?" / "never heard of it") reveal turn — Stewie already half-gets it from the claim and reacts with attitude, not ignorance.`,
      company.productDescription && !gen ? `Product: ${company.productDescription}` : "",
      angleWindow.length
        ? `ANGLE ASSIGNMENTS — write EXACTLY ONE script per angle below, and set that script's "angle" field to the angle's ID plus a short title (e.g. "${angleWindow[0].id} — my title"):\n${angleWindow.map((a) => `${a.id}: ${a.brief}`).join("\n")}`
        : "",
      gen?.exampleLines?.length ? `Voice/line examples to match the energy of (don't copy verbatim): ${gen.exampleLines.join(" | ")}` : "",
      company.bridgeLines?.length && !gen ? `Bridge-line tone examples: ${company.bridgeLines.slice(0, 3).join(" | ")}` : "",
      company.scriptGuardrails?.length ? `HARD RULES — never violate: ${company.scriptGuardrails.join(" | ")}` : "",
      // Factual/safety floor only — the brand's edgy tone is intentional and encouraged above.
      "Do not invent statistics or prices presented as official brand claims, and don't write a literal step-by-step guide to defeating a specific named proctoring/anti-cheat system. The provocative brand positioning itself is fine.",
      avoidHooks ? `Do NOT reuse or paraphrase these existing hooks. Line 1 of every script must be built around a concrete image, scene, or noun that appears in NONE of these:\n${avoidHooks}` : "",
      "Each script must take a genuinely different angle AND a different hook from the others in this batch — five scripts means five visibly different opening images (different nouns, different scenes, different sentence shapes).",
    ].filter(Boolean).join("\n\n");

    const result = await openaiStructuredOutput<{ scripts: Array<{ angle: string; script: string }> }>({
      prompt,
      schemaName: "company_scripts",
      schema: SCRIPTS_SCHEMA as unknown as Record<string, unknown>,
      maxOutputTokens: 4000,
      // Ramp temperature on later retry rounds — the low-temp mode keeps
      // regenerating the same hooks it was just told to avoid.
      temperature: params.temperature ?? (attempts <= Math.ceil(params.count / batchSize) * 2 ? 0.85 : 1.0),
    });

    for (const candidate of result.scripts ?? []) {
      if (accepted.length >= params.count) break;
      const issues = validateGeneratedScript(candidate.script, { brandPattern, forbiddenPatterns, claimCaps });
      const exclusiveQuality = validateExclusiveBatchScript(params.companyId, candidate.script);
      issues.push(...exclusiveQuality.errors);
      // Bind the script to its assigned angle so one accept consumes the angle.
      let angleId: string | null = null;
      if (angleWindow.length > 0) {
        angleId = /^(A\d{2})\b/.exec(candidate.angle.trim())?.[1] ?? null;
        if (!angleId || !angleWindow.some((a) => a.id === angleId)) {
          issues.push(`angle "${candidate.angle.slice(0, 40)}" not one of this batch's assigned angle IDs`);
        } else if (consumed.has(angleId)) {
          issues.push(`angle ${angleId} already has an accepted script`);
        }
      }
      const shingles = normalizeForShingles(candidate.script);
      const tooSimilar = [...ledger, ...accepted.map((s) => ({
        companyId: params.companyId,
        hook: s.script.split("\n")[0] ?? "",
        shingles: normalizeForShingles(s.script),
        createdAt: "",
      }))].find((entry) => scriptSimilarity(shingles, entry.shingles) > DEDUP_MAX_SIMILARITY);
      if (tooSimilar) {
        issues.push(`too similar to existing script (${tooSimilar.companyId}: "${tooSimilar.hook.slice(0, 50)}")`);
      }
      // Hook-line dedup: bodies can differ enough to pass overall similarity
      // while three scripts reuse the identical opener (the scroll-stopper is
      // the hook, so a repeated hook is the worst kind of duplicate).
      const candidateHook = hookWordSet(candidate.script.split("\n")[0] ?? "");
      const hookClash = [...ledger.map((e) => e.hook), ...accepted.map((s) => s.script.split("\n")[0] ?? "")]
        .find((hook) => hookSimilarity(candidateHook, hookWordSet(hook)) > 0.5);
      if (hookClash) {
        issues.push(`hook too close to an existing hook ("${hookClash.slice(0, 50)}")`);
      }
      if (issues.length > 0) {
        rejected.push({ angle: candidate.angle, reasons: issues });
        continue;
      }
      if (angleId) consumed.add(angleId);
      accepted.push({ number: nextNumber, angle: candidate.angle, script: candidate.script });
      nextNumber += 1;
    }
  }

  // Persist accepted scripts to the cross-company ledger.
  if (accepted.length > 0) {
    const now = new Date().toISOString();
    await writeLedger([
      ...persistedLedger,
      ...accepted.map((script) => ({
        companyId: params.companyId,
        hook: script.script.split("\n")[0] ?? "",
        shingles: normalizeForShingles(script.script),
        createdAt: now,
      })),
    ]);
  }

  return { accepted, rejected };
}
