type SopComplianceNoteIssue = {
  area: "script" | "broll";
  message: string;
  lineNumber?: number;
};

type SopComplianceNoteReport = {
  status: "pass" | "needs_review" | "fail";
  issues: SopComplianceNoteIssue[];
  script: {
    productPlacementPct: number | null;
    ctaKeyword: string | null;
  };
  broll: {
    slots: Array<unknown>;
  };
};

export function formatSopComplianceNotes(report?: SopComplianceNoteReport | null): string[] {
  if (!report) {
    return [];
  }

  const placement =
    report.script.productPlacementPct === null
      ? "product n/a"
      : `product ${report.script.productPlacementPct}%`;
  const cta = report.script.ctaKeyword ? `CTA ${report.script.ctaKeyword}` : "CTA n/a";
  const slotCount = report.broll.slots.length;
  const prefix = `SOP: ${report.status}`;

  if (report.status === "pass") {
    return [`${prefix} - ${placement}, ${cta}, ${slotCount} B-roll slots`];
  }

  const issueSummary = report.issues
    .slice(0, 2)
    .map((issue) => `${issue.area}${issue.lineNumber ? ` L${issue.lineNumber}` : ""}: ${issue.message}`)
    .join("; ");
  const issueCount = report.issues.length === 1 ? "1 issue" : `${report.issues.length} issues`;
  return [`${prefix} - ${placement}, ${cta}, ${issueCount}${issueSummary ? ` (${issueSummary})` : ""}`];
}
