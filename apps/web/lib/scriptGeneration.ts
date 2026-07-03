import "server-only";

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadBrandPlaybook } from "@/lib/brandPlaybook";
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
}): Promise<{ accepted: GeneratedScript[]; rejected: Array<{ angle: string; reasons: string[] }> }> {
  const company = resolveCompanyConfig(params.companyId as never);
  if (!company) {
    throw new Error(`Unknown company "${params.companyId}" (no config and no playbook).`);
  }
  const playbook = loadBrandPlaybook(params.companyId);
  const brandPattern = new RegExp(`\\b(${playbook?.brandMentionPattern ?? params.companyId})\\b`, "i");
  const forbiddenPatterns = [...BASE_FORBIDDEN];
  const claimCaps = (playbook?.scriptClaimCaps ?? []).map((cap) => ({
    pattern: new RegExp(`\\b(${cap.pattern})\\b`, "i"),
    max: cap.max,
    label: cap.label,
  }));

  const ledger = await readLedger();
  const accepted: GeneratedScript[] = [];
  const rejected: Array<{ angle: string; reasons: string[] }> = [];
  const batchSize = 5;
  let nextNumber = params.startNumber ?? 1;
  let attempts = 0;
  const maxAttempts = Math.ceil(params.count / batchSize) * 3;

  while (accepted.length < params.count && attempts < maxAttempts) {
    attempts += 1;
    const family = HOOK_FAMILIES[(attempts - 1) % HOOK_FAMILIES.length];
    const avoidHooks = [...ledger.slice(-40).map((entry) => entry.hook), ...accepted.map((s) => s.script.split("\n")[0])]
      .slice(-50)
      .join("\n");
    const prompt = [
      `Write ${batchSize} distinct short-form video dialogue scripts for the brand "${company.name}".`,
      `Format: two speakers, Peter (authority, explains) and Stewie (chaotic reactor, asks/panics). One line per row, each starting exactly "Peter: " or "Stewie: ". 12-16 lines per script, ~45-60 seconds spoken.`,
      `Structure per script: cold hook (no brand mention in line 1) -> tension/pain build -> proof or concrete mechanism -> first brand mention of ${company.name} mid-script as the fix -> product payoff -> CTA in the last two lines.`,
      `Hook family for this batch: ${family}.`,
      company.productDescription ? `Product: ${company.productDescription}` : "",
      company.contentAngles?.length ? `Approved content angles (pick varied ones): ${company.contentAngles.join(" | ")}` : "",
      company.bridgeLines?.length ? `Bridge-line tone examples: ${company.bridgeLines.slice(0, 3).join(" | ")}` : "",
      company.productSolutionLines?.length ? `Product payoff examples: ${company.productSolutionLines.slice(0, 3).join(" | ")}` : "",
      company.scriptGuardrails?.length ? `HARD RULES — never violate: ${company.scriptGuardrails.join(" | ")}` : "",
      "Never promise guaranteed profits/results, never invent statistics presented as official brand claims, keep it platform-safe.",
      avoidHooks ? `Do NOT reuse or paraphrase these existing hooks:\n${avoidHooks}` : "",
      "Each script must take a genuinely different angle from the others in this batch.",
    ].filter(Boolean).join("\n\n");

    const result = await openaiStructuredOutput<{ scripts: Array<{ angle: string; script: string }> }>({
      prompt,
      schemaName: "company_scripts",
      schema: SCRIPTS_SCHEMA as unknown as Record<string, unknown>,
      maxOutputTokens: 4000,
      temperature: params.temperature ?? 0.8,
    });

    for (const candidate of result.scripts ?? []) {
      if (accepted.length >= params.count) break;
      const issues = validateGeneratedScript(candidate.script, { brandPattern, forbiddenPatterns, claimCaps });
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
      if (issues.length > 0) {
        rejected.push({ angle: candidate.angle, reasons: issues });
        continue;
      }
      accepted.push({ number: nextNumber, angle: candidate.angle, script: candidate.script });
      nextNumber += 1;
    }
  }

  // Persist accepted scripts to the cross-company ledger.
  if (accepted.length > 0) {
    const now = new Date().toISOString();
    await writeLedger([
      ...ledger,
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
