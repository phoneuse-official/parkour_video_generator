import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import { evaluateSopGatePolicy } from "@/lib/sopGatePolicy";
import { buildSopComplianceReport } from "@/lib/sopCompliance";
import type { PlannedBroll, PlannedSegment } from "@/lib/types";

type SampleLine = {
  speaker: string;
  text: string;
  broll?: PlannedBroll["visualType"];
  search?: string;
  prompt?: string;
};

type ObservationSample = {
  id: string;
  brandId: Extract<CompanyId, "interviewcoder" | "cluely" | "levelsfyi">;
  territory: string;
  hookType: string;
  expectedUse: "clean" | "risk_probe";
  notes: string;
  lines: SampleLine[];
};

function brollPlan(line: SampleLine): PlannedBroll | null {
  if (!line.broll) return null;
  return {
    decisionSource: "inferred",
    visualType: line.broll,
    searchQuery: line.search ?? line.text,
    reactionQuery: line.broll === "reaction_meme" || line.broll === "reaction" ? line.text : "",
    generationPrompt: line.prompt ?? (line.broll === "generated" ? "Editorial concept visual, no readable text." : ""),
    anchorPhrase: null,
    confidence: 0.82,
    visualReason: "SOP observation batch fixture.",
  };
}

function segments(sample: ObservationSample): PlannedSegment[] {
  return sample.lines.map((line, index) => ({
    id: `${sample.id}-l${index + 1}`,
    lineNumber: index + 1,
    rawLine: `${line.speaker}: ${line.text}`,
    text: line.text,
    speaker: line.speaker,
    speakerSource: "manual",
    manualBroll: null,
    highlightPhrases: [],
    highlightSource: "none",
    brollPlan: brollPlan(line),
  }));
}

const samples: ObservationSample[] = [
  {
    id: "ic_github_repo",
    brandId: "interviewcoder",
    territory: "github_interview_repo",
    hookType: "resource",
    expectedUse: "clean",
    notes: "Resource-to-live-round bridge with real proof screenshots.",
    lines: [
      { speaker: "Stewie", text: "This GitHub repo can teach you the coding patterns recruiters keep testing.", broll: "screenshot", search: "coding interview patterns GitHub repo" },
      { speaker: "Peter", text: "Wonderful. Free homework with stars on it.", broll: "reaction_meme" },
      { speaker: "Stewie", text: "It breaks problems into arrays, graphs, dynamic programming, and system design prep.", broll: "screenshot" },
      { speaker: "Peter", text: "So it gets me unstuck before I pay another course?" },
      { speaker: "Stewie", text: "Yes, but reading the pattern is not the same as explaining it while someone watches.", broll: "generated" },
      { speaker: "Peter", text: "That is when my brain opens a blank Google Doc." },
      { speaker: "Stewie", text: "That is where InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment DSA and I will send the repo plus the live-round checklist.", broll: "generated" },
    ],
  },
  {
    id: "ic_live_freeze_discount",
    brandId: "interviewcoder",
    territory: "leetcode_brain_freeze",
    hookType: "pain",
    expectedUse: "clean",
    notes: "Discount-code CTA should be accepted as a valid CTA token.",
    lines: [
      { speaker: "Peter", text: "You can solve the problem alone and still fail when the interviewer watches.", broll: "generated" },
      { speaker: "Stewie", text: "Correct. Practice mode does not include eye contact and judgment.", broll: "reaction_meme" },
      { speaker: "Peter", text: "My mouse starts moving like it has student loans." },
      { speaker: "Stewie", text: "Because the test is not just code. It is explaining the plan, edge cases, and complexity out loud.", broll: "generated" },
      { speaker: "Peter", text: "So knowing the answer still does not mean I can say it under pressure." },
      { speaker: "Stewie", text: "Exactly. The clock starts, the interviewer goes silent, and your structure disappears.", broll: "generated" },
      { speaker: "Peter", text: "So InterviewCoder is the backup layer for the part where my brain goes quiet?", broll: "company_visual" },
      { speaker: "Stewie", text: "Use code interviewpeter20 before your next live coding round.", broll: "generated" },
    ],
  },
  {
    id: "ic_system_design",
    brandId: "interviewcoder",
    territory: "system_design_pressure",
    hookType: "scenario",
    expectedUse: "clean",
    notes: "System design pressure bridge with official/product asset late.",
    lines: [
      { speaker: "Stewie", text: "System design interviews are where simple words become expensive mistakes.", broll: "generated" },
      { speaker: "Peter", text: "Great. I say cache once and become unemployed." },
      { speaker: "Stewie", text: "The trap is explaining tradeoffs, bottlenecks, and failure modes while someone keeps pushing.", broll: "generated" },
      { speaker: "Peter", text: "So knowing the diagram is not enough?" },
      { speaker: "Stewie", text: "No, because under pressure your answer can turn into architecture soup.", broll: "reaction_meme" },
      { speaker: "Peter", text: "That is the exact moment my confidence leaves the meeting." },
      { speaker: "Stewie", text: "InterviewCoder helps keep tradeoffs, edge cases, and complexity organized while you talk.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment SYSTEM and I will send the system design checklist.", broll: "generated" },
    ],
  },
  {
    id: "ic_generated_proof_probe",
    brandId: "interviewcoder",
    territory: "hiring_market_shift",
    hookType: "data",
    expectedUse: "risk_probe",
    notes: "Intentional generated proof risk.",
    lines: [
      { speaker: "Stewie", text: "New grad hiring data keeps getting uglier.", broll: "screenshot" },
      { speaker: "Peter", text: "Wonderful. Even the spreadsheet hates me." },
      { speaker: "Stewie", text: "Reports show fewer roles and more people fighting for every technical screen.", broll: "generated", prompt: "Fake chart-looking hiring report, no text." },
      { speaker: "Peter", text: "So each live round matters more?" },
      { speaker: "Stewie", text: "Yes, but pressure still makes candidates blank on basics.", broll: "generated" },
      { speaker: "Peter", text: "The timer starts and I forget arrays exist." },
      { speaker: "Stewie", text: "InterviewCoder helps structure the approach and edge cases while you talk.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment INTERVIEW and I will send the live-round checklist.", broll: "generated" },
    ],
  },
  {
    id: "ic_product_first_probe",
    brandId: "interviewcoder",
    territory: "interview_red_flags",
    hookType: "direct_ad_probe",
    expectedUse: "risk_probe",
    notes: "Intentional product-first hook.",
    lines: [
      { speaker: "Stewie", text: "InterviewCoder is what you need before your next coding interview.", broll: "company_visual" },
      { speaker: "Peter", text: "Straight to the ad, fantastic." },
      { speaker: "Stewie", text: "The real issue is candidates freeze when the interviewer goes silent.", broll: "generated" },
      { speaker: "Peter", text: "So I finally get the round and forget English?" },
      { speaker: "Stewie", text: "Yes, because live pressure makes structure disappear." },
      { speaker: "Peter", text: "That sounds painfully familiar." },
      { speaker: "Stewie", text: "InterviewCoder helps with approach, edge cases, and complexity while you talk.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment INTERVIEW and I will send the checklist.", broll: "generated" },
    ],
  },
  {
    id: "cluely_meeting_freeze",
    brandId: "cluely",
    territory: "meeting_brain_freeze",
    hookType: "pain",
    expectedUse: "clean",
    notes: "Call pressure bridge with late product.",
    lines: [
      { speaker: "Peter", text: "The worst meeting question is the one that starts with quick clarification.", broll: "generated" },
      { speaker: "Stewie", text: "Yes. That is corporate for defend your entire existence." },
      { speaker: "Peter", text: "You know the project, but your answer still comes out like soup." },
      { speaker: "Stewie", text: "Because live pressure deletes the structure right when everyone is waiting.", broll: "generated" },
      { speaker: "Peter", text: "So my brain buffers during the only sentence that matters?" },
      { speaker: "Stewie", text: "Exactly. The call keeps moving and you need context fast.", broll: "generated" },
      { speaker: "Peter", text: "That is where Cluely helps me understand the conversation and respond in real time.", broll: "company_visual" },
      { speaker: "Stewie", text: "Comment MEETING and I will send the meeting response checklist.", broll: "generated" },
    ],
  },
  {
    id: "cluely_recruiter_call",
    brandId: "cluely",
    territory: "recruiter_screen_panic",
    hookType: "scenario",
    expectedUse: "clean",
    notes: "Recruiter call script with allowed INTERVIEW CTA.",
    lines: [
      { speaker: "Stewie", text: "A recruiter screen can be easy until they ask why this company.", broll: "generated" },
      { speaker: "Peter", text: "That is when I start describing rent." },
      { speaker: "Stewie", text: "The question is simple, but pressure makes people ramble.", broll: "generated" },
      { speaker: "Peter", text: "So the call is not hard, my mouth is?" },
      { speaker: "Stewie", text: "Exactly. You need a sharper answer while the conversation is live.", broll: "generated" },
      { speaker: "Peter", text: "And silence makes every second feel taxable." },
      { speaker: "Stewie", text: "Cluely helps with context and response prompts while the call happens.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment INTERVIEW and I will send the recruiter call checklist.", broll: "generated" },
    ],
  },
  {
    id: "cluely_negotiation",
    brandId: "cluely",
    territory: "salary_negotiation_call",
    hookType: "scenario",
    expectedUse: "clean",
    notes: "Negotiation call bridge with approved NEGOTIATE CTA.",
    lines: [
      { speaker: "Peter", text: "Salary negotiation gets scary when the recruiter asks what number you want.", broll: "screenshot" },
      { speaker: "Stewie", text: "Correct. Suddenly math becomes a personality test." },
      { speaker: "Peter", text: "You can know your range and still panic on the call." },
      { speaker: "Stewie", text: "Because the live pressure makes people accept the first polite lowball.", broll: "generated" },
      { speaker: "Peter", text: "So preparation is not the same as answering cleanly under pressure?" },
      { speaker: "Stewie", text: "Exactly. You need context while the conversation is happening." },
      { speaker: "Peter", text: "Cluely helps me respond with better prompts when the call gets tense.", broll: "company_visual" },
      { speaker: "Stewie", text: "Comment NEGOTIATE and I will send the negotiation response template.", broll: "generated" },
    ],
  },
  {
    id: "cluely_generated_proof_probe",
    brandId: "cluely",
    territory: "meeting_productivity_stats",
    hookType: "data",
    expectedUse: "risk_probe",
    notes: "Intentional generated proof risk on a data claim.",
    lines: [
      { speaker: "Stewie", text: "Remote meeting reports keep saying people are drowning in calls.", broll: "screenshot" },
      { speaker: "Peter", text: "Great. My calendar is a hostage situation." },
      { speaker: "Stewie", text: "The data shows too many meetings and not enough useful context.", broll: "generated" },
      { speaker: "Peter", text: "So the problem is not just being busy?" },
      { speaker: "Stewie", text: "Right, because pressure makes the important answer vanish live.", broll: "generated" },
      { speaker: "Peter", text: "My brain loves leaving during paid hours." },
      { speaker: "Stewie", text: "Cluely helps track the conversation and suggest responses in real time.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment CALL and I will send the live-call checklist.", broll: "generated" },
    ],
  },
  {
    id: "cluely_wrong_cta_probe",
    brandId: "cluely",
    territory: "interview_call_pressure",
    hookType: "scenario",
    expectedUse: "risk_probe",
    notes: "Intentional wrong-brand CTA keyword.",
    lines: [
      { speaker: "Peter", text: "Interview calls are easy until they ask a follow-up you did not rehearse.", broll: "generated" },
      { speaker: "Stewie", text: "Yes. Then your answer starts doing parkour." },
      { speaker: "Peter", text: "You can know the story and still lose the thread live." },
      { speaker: "Stewie", text: "Because pressure turns a normal answer into a ten-minute fog machine.", broll: "generated" },
      { speaker: "Peter", text: "So the issue is reaction time?" },
      { speaker: "Stewie", text: "Exactly. You need context before the silence gets expensive." },
      { speaker: "Peter", text: "Cluely helps with real-time prompts while the call is happening.", broll: "company_visual" },
      { speaker: "Stewie", text: "Comment DSA and I will send the call checklist.", broll: "generated" },
    ],
  },
  {
    id: "levels_salary_band",
    brandId: "levelsfyi",
    territory: "salary_band_reality",
    hookType: "data",
    expectedUse: "clean",
    notes: "Compensation proof with readable real salary page screenshot.",
    lines: [
      { speaker: "Stewie", text: "The phrase competitive salary can hide a massive pay gap.", broll: "screenshot" },
      { speaker: "Peter", text: "Wonderful. Mystery meat, but for rent." },
      { speaker: "Stewie", text: "Salary data shows the same title can mean very different compensation by company and level.", broll: "screenshot" },
      { speaker: "Peter", text: "So the number matters before I answer the recruiter?" },
      { speaker: "Stewie", text: "Yes, but knowing a range is not the same as using it when the offer pressure hits.", broll: "generated" },
      { speaker: "Peter", text: "That is when I say sounds good and ruin a fiscal year." },
      { speaker: "Stewie", text: "levels.fyi helps you compare compensation, levels, and offer context before you negotiate.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment SALARY and I will send the salary comparison checklist.", broll: "generated" },
    ],
  },
  {
    id: "levels_offer_lowball",
    brandId: "levelsfyi",
    territory: "offer_lowball",
    hookType: "pain",
    expectedUse: "clean",
    notes: "Offer-review bridge with OFFER CTA.",
    lines: [
      { speaker: "Peter", text: "A lowball offer rarely says hello, I am a lowball.", broll: "generated" },
      { speaker: "Stewie", text: "Correct. It arrives wearing business casual." },
      { speaker: "Peter", text: "The recruiter gives a number and suddenly you forget every comparison." },
      { speaker: "Stewie", text: "Because pressure makes people react before they check the market.", broll: "generated" },
      { speaker: "Peter", text: "So the danger is not knowing whether the offer is fair?" },
      { speaker: "Stewie", text: "Exactly. You need context before the deadline starts bullying you." },
      { speaker: "Peter", text: "levels.fyi helps compare offer, level, and compensation data before I answer.", broll: "company_visual" },
      { speaker: "Stewie", text: "Comment OFFER and I will send the offer review checklist.", broll: "generated" },
    ],
  },
  {
    id: "levels_leveling",
    brandId: "levelsfyi",
    territory: "leveling_mismatch",
    hookType: "misconception",
    expectedUse: "clean",
    notes: "Leveling misconception bridge with LEVELS CTA.",
    lines: [
      { speaker: "Stewie", text: "Same title does not mean same level across tech companies.", broll: "screenshot" },
      { speaker: "Peter", text: "Fantastic. Senior is apparently a horoscope." },
      { speaker: "Stewie", text: "A role title can map to different scope, expectations, and pay bands.", broll: "screenshot" },
      { speaker: "Peter", text: "So comparing titles without levels is fake confidence?" },
      { speaker: "Stewie", text: "Yes, and pressure makes that mismatch harder to challenge during negotiation.", broll: "generated" },
      { speaker: "Peter", text: "That is how I accidentally negotiate against myself." },
      { speaker: "Stewie", text: "levels.fyi helps benchmark level and compensation context before the conversation.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment LEVELS and I will send the leveling checklist.", broll: "generated" },
    ],
  },
  {
    id: "levels_generated_chart_probe",
    brandId: "levelsfyi",
    territory: "compensation_data",
    hookType: "data",
    expectedUse: "risk_probe",
    notes: "Intentional generated proof risk on salary chart.",
    lines: [
      { speaker: "Stewie", text: "Tech compensation data can change the entire negotiation.", broll: "screenshot" },
      { speaker: "Peter", text: "Good. I was planning to negotiate with vibes." },
      { speaker: "Stewie", text: "Salary charts show base, bonus, and equity can move very differently.", broll: "generated", prompt: "Fake compensation chart, no readable text." },
      { speaker: "Peter", text: "So the headline number can trick me?" },
      { speaker: "Stewie", text: "Yes, but offer pressure makes people skip the breakdown.", broll: "generated" },
      { speaker: "Peter", text: "That sounds like a very expensive skip." },
      { speaker: "Stewie", text: "levels.fyi helps compare compensation components before you respond.", broll: "company_visual" },
      { speaker: "Peter", text: "Comment SALARY and I will send the comparison checklist.", broll: "generated" },
    ],
  },
  {
    id: "levels_early_product_probe",
    brandId: "levelsfyi",
    territory: "salary_negotiation",
    hookType: "early_product_probe",
    expectedUse: "risk_probe",
    notes: "Intentional early product placement before tension.",
    lines: [
      { speaker: "Peter", text: "Recruiters love saying the offer is competitive.", broll: "generated" },
      { speaker: "Stewie", text: "levels.fyi helps you check whether that sentence is doing crimes.", broll: "company_visual" },
      { speaker: "Peter", text: "So I should look up the market before I smile?" },
      { speaker: "Stewie", text: "Yes, because pressure makes people accept a range before they understand it.", broll: "generated" },
      { speaker: "Peter", text: "That is when my negotiation becomes a donation." },
      { speaker: "Stewie", text: "The better move is to compare level, company, and total comp before responding." },
      { speaker: "Peter", text: "Then levels.fyi becomes my context before the call.", broll: "company_visual" },
      { speaker: "Stewie", text: "Comment NEGOTIATE and I will send the negotiation prep template.", broll: "generated" },
    ],
  },
];

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
}

function countBy<T extends string>(items: T[]): Record<T, number> {
  return items.reduce<Record<T, number>>((acc, item) => {
    acc[item] = (acc[item] ?? 0) + 1;
    return acc;
  }, {} as Record<T, number>);
}

function issueKey(message: string): string {
  if (/product-first/i.test(message)) return "product_first_hook";
  if (/before an inferred tension|before.*tension/i.test(message)) return "product_before_tension";
  if (/outside \d+-\d+%/i.test(message)) return "product_placement_window";
  if (/proof\/source slot uses generated visual/i.test(message)) return "generated_proof";
  if (/product bridge slot.*generated/i.test(message)) return "generated_product_ui";
  if (/CTA keyword .*not in the brand playbook/i.test(message)) return "wrong_brand_cta";
  if (/no recognized playbook keyword/i.test(message)) return "missing_cta_keyword";
  return "other";
}

function markdownTable(rows: string[][]): string {
  if (rows.length === 0) return "";
  const header = rows[0];
  const divider = header.map(() => "---");
  return [header, divider, ...rows.slice(1)]
    .map((row) => `| ${row.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`)
    .join("\n");
}

async function main() {
  const outputs = samples.map((sample) => {
    const company = COMPANY_CONFIGS[sample.brandId];
    const plannedSegments = segments(sample);
    const report = buildSopComplianceReport({ plannedSegments, company });
    const gate = evaluateSopGatePolicy(report, sample.brandId);
    return {
      sample,
      report,
      gate,
      labels: report.script.lines.map((line) => line.label),
      slotTypes: report.broll.slots.map((slot) => slot.sopSlotType),
    };
  });

  const byBrand = outputs.reduce<Record<string, typeof outputs>>((acc, output) => {
    acc[output.sample.brandId] = [...(acc[output.sample.brandId] ?? []), output];
    return acc;
  }, {});
  const allIssues = outputs.flatMap((output) => output.report.issues.map((issue) => issueKey(issue.message)));
  const issueCounts = countBy(allIssues);
  const statusCounts = countBy(outputs.map((output) => output.report.status));
  const gateCounts = countBy(outputs.map((output) => output.gate?.action ?? "missing"));

  const summaryRows = [
    ["Brand", "Samples", "Pass", "Needs Review", "Fail", "Would Block", "Avg Product %", "CTA Tokens"],
    ...Object.entries(byBrand).map(([brandId, brandOutputs]) => {
      const items = brandOutputs ?? [];
      const placements = items
        .map((item) => item.report.script.productPlacementPct)
        .filter((value): value is number => typeof value === "number");
      const avg = placements.length
        ? Math.round(placements.reduce((sum, value) => sum + value, 0) / placements.length).toString()
        : "n/a";
      return [
        brandId,
        String(items.length),
        String(items.filter((item) => item.report.status === "pass").length),
        String(items.filter((item) => item.report.status === "needs_review").length),
        String(items.filter((item) => item.report.status === "fail").length),
        String(items.filter((item) => item.gate?.action === "would_block").length),
        avg,
        [...new Set(items.map((item) => item.report.script.ctaKeyword ?? "n/a"))].join(", "),
      ];
    }),
  ];

  const sampleRows = [
    ["Sample", "Brand", "Expected", "Status", "Gate", "Product %", "CTA", "Top Issue"],
    ...outputs.map((output) => [
      output.sample.id,
      output.sample.brandId,
      output.sample.expectedUse,
      output.report.status,
      output.gate?.action ?? "missing",
      output.report.script.productPlacementPct === null ? "n/a" : String(output.report.script.productPlacementPct),
      output.report.script.ctaKeyword ?? "n/a",
      output.report.issues[0]?.message ?? "none",
    ]),
  ];

  const issueRows = [
    ["Issue", "Count"],
    ...Object.entries(issueCounts)
      .sort((left, right) => right[1] - left[1])
      .map(([issue, count]) => [issue, String(count)]),
  ];

  const report = [
    "# SOP Observation Report",
    "",
    "Version: `0.1`",
    "",
    "Scope: 15 pipeline-shaped observation samples, 5 each for InterviewCoder, Cluely, and Levels.fyi. These samples are deterministic script and B-roll plans run through the same `buildSopComplianceReport` and non-blocking `sop_gate_policy` used by Create/Studio metadata. They are not fresh API generations; local generated props currently only contain older InterviewCoder renders without SOP metadata.",
    "",
    "## Summary",
    "",
    `- Status counts: ${JSON.stringify(statusCounts)}`,
    `- Gate action counts: ${JSON.stringify(gateCounts)}`,
    "- Current policy is still non-blocking: `would_block` means review before enabling hard gates.",
    "",
    markdownTable(summaryRows),
    "",
    "## Sample Results",
    "",
    markdownTable(sampleRows),
    "",
    "## Issue Frequency",
    "",
    markdownTable(issueRows),
    "",
    "## Calibration Applied",
    "",
    "- CTA detection no longer treats ordinary coding-language `code` as a CTA by itself.",
    "- CTA token validation now accepts brand discount codes as well as comment keywords.",
    "",
    "## Observed Rule Behavior",
    "",
    "- Clean resource, pain, scenario, and misconception samples pass when product appears around 65%-80%, tension appears first, proof uses screenshots, and CTA matches the playbook.",
    "- Generated proof probes reliably fail because a `proof_source` slot cannot be satisfied by generated visuals.",
    "- Product-first and product-before-tension probes reliably fail and are marked `would_block` under the non-blocking policy.",
    "- Wrong-brand CTA probes reliably fail when a comment keyword belongs to another brand territory.",
    "",
    "## First Hard Gate Candidates",
    "",
    "Enable only after at least one real API batch confirms low false-positive rates:",
    "",
    "1. `generated_proof`: proof/source slot uses generated visual.",
    "2. `generated_product_ui`: product bridge uses generated/fake product UI.",
    "3. `wrong_brand_cta`: CTA keyword or code is not in the active brand playbook.",
    "4. `product_first_hook`: first line opens with the product without a direct-ad brief.",
    "",
    "Keep `product_placement_window` as warning until more real samples show whether 65%-80% is too strict for 8-line scripts.",
    "",
    "## Machine Summary",
    "",
    "```json",
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        sample_count: outputs.length,
        status_counts: statusCounts,
        gate_counts: gateCounts,
        issue_counts: issueCounts,
        samples: outputs.map((output) => ({
          id: output.sample.id,
          brand_id: output.sample.brandId,
          territory: output.sample.territory,
          expected_use: output.sample.expectedUse,
          status: output.report.status,
          gate_action: output.gate?.action ?? null,
          product_placement_pct: output.report.script.productPlacementPct,
          cta_keyword: output.report.script.ctaKeyword,
          issues: output.report.issues,
          hard_block_candidates: output.gate?.hardBlockCandidates ?? [],
          labels: output.labels,
          slot_types: output.slotTypes,
        })),
      },
      null,
      2,
    ),
    "```",
    "",
  ].join("\n");

  const root = repoRoot();
  const observationDir = path.join(root, "brand_playbooks", "observation");
  await mkdir(observationDir, { recursive: true });
  await writeFile(path.join(root, "docs", "sop-observation-report.md"), report);
  await writeFile(
    path.join(observationDir, "sop-observation-summary.json"),
    JSON.stringify(
      {
        sample_count: outputs.length,
        status_counts: statusCounts,
        gate_counts: gateCounts,
        issue_counts: issueCounts,
        samples: outputs.map((output) => ({
          id: output.sample.id,
          brand_id: output.sample.brandId,
          territory: output.sample.territory,
          hook_type: output.sample.hookType,
          expected_use: output.sample.expectedUse,
          notes: output.sample.notes,
          report: output.report,
          gate: output.gate,
        })),
      },
      null,
      2,
    ),
  );

  console.log(`SOP observation batch complete: ${outputs.length} samples`);
  console.log(`Report: ${path.join(root, "docs", "sop-observation-report.md")}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
