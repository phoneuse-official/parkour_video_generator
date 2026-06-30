import "server-only";

import type { CompanyId } from "@/config/brand";
import { getBrandPlaybook } from "@/lib/brandPlaybooks";
import type { SopGateAction, SopGateDecision } from "@/lib/discovery/types";

type SopIssueLike = {
  area?: unknown;
  severity?: unknown;
  message?: unknown;
  lineNumber?: unknown;
};

type SopReportLike = {
  status?: unknown;
  issues?: unknown;
  script?: {
    productPlacementPct?: unknown;
    ctaKeyword?: unknown;
  };
};

const DEFAULT_STATUS_ACTIONS: Record<"pass" | "needs_review" | "fail", SopGateAction> = {
  pass: "pass",
  needs_review: "warn",
  fail: "would_block",
};

function isSopStatus(value: unknown): value is "pass" | "needs_review" | "fail" {
  return value === "pass" || value === "needs_review" || value === "fail";
}

function normalizeIssue(issue: SopIssueLike): string {
  const area = typeof issue.area === "string" ? issue.area : "sop";
  const line = typeof issue.lineNumber === "number" ? ` L${issue.lineNumber}` : "";
  const message = typeof issue.message === "string" ? issue.message : "Unknown SOP issue.";
  return `${area}${line}: ${message}`;
}

function detectHardBlockCandidate(issue: SopIssueLike): string | null {
  const message = typeof issue.message === "string" ? issue.message : "";
  if (/product-first/i.test(message)) return "product_first_hook";
  if (/before an inferred tension|before.*tension/i.test(message)) return "product_before_tension";
  if (/proof\/source slot uses generated visual|generated proof/i.test(message)) return "generated_proof";
  if (/product bridge slot.*generated product visual|generated product ui|fake product ui/i.test(message)) {
    return "generated_product_ui";
  }
  if (/cta keyword.*not in the brand playbook|wrong brand.*cta|another brand/i.test(message)) {
    return "wrong_brand_cta";
  }
  if (/banned visual family|non-proof visual type|CTA slot should use branded|Product bridge should use brand asset|Reaction meme appears on a non-reaction line/i.test(message)) {
    return "broll_visual_quality";
  }
  return null;
}

function labelFor(action: SopGateAction, blockingEnabled: boolean): string {
  if (action === "pass") return "SOP pass";
  if (action === "observe") return "SOP observe";
  if (action === "warn") return "SOP warning";
  if (action === "would_block") {
    return blockingEnabled ? "SOP block" : "SOP would block";
  }
  return "SOP block";
}

export function evaluateSopGatePolicy(
  report: unknown,
  companyId: CompanyId,
): SopGateDecision | null {
  if (!report || typeof report !== "object") {
    return null;
  }
  const sop = report as SopReportLike;
  if (!isSopStatus(sop.status)) {
    return null;
  }

  const playbook = getBrandPlaybook(companyId);
  const policy = playbook?.sop_gate_policy;
  const blockingEnabled = policy?.blocking_enabled === true;
  const configuredAction = policy?.status_actions?.[sop.status] ?? DEFAULT_STATUS_ACTIONS[sop.status];
  const action = configuredAction === "would_block" && blockingEnabled ? "block" : configuredAction;
  const issues = Array.isArray(sop.issues) ? (sop.issues as SopIssueLike[]) : [];
  const hardBlockCandidates = [
    ...new Set(
      issues
        .map(detectHardBlockCandidate)
        .filter((candidate): candidate is string => Boolean(candidate)),
    ),
  ];
  const topIssues = issues.slice(0, 2).map(normalizeIssue);
  const productPlacementPct =
    typeof sop.script?.productPlacementPct === "number" ? sop.script.productPlacementPct : null;
  const ctaKeyword = typeof sop.script?.ctaKeyword === "string" ? sop.script.ctaKeyword : null;

  return {
    mode: policy?.mode ?? "observe_only",
    blockingEnabled,
    action,
    status: sop.status,
    label: labelFor(action, blockingEnabled),
    reason: topIssues[0] ?? "No SOP issues.",
    productPlacementPct,
    ctaKeyword,
    issueCount: issues.length,
    topIssues,
    hardBlockCandidates,
  };
}
