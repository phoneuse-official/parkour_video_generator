#!/usr/bin/env node

import { readFile } from "node:fs/promises";

function usage() {
  console.error("Usage: pnpm inspect:sop <generated-response-or-props.json>");
}

function findSopReport(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  return (
    value.qualityReport?.sopCompliance ??
    value.sopCompliance ??
    value.renderedMetadata?.sopCompliance ??
    null
  );
}

function isReport(value) {
  return (
    value &&
    typeof value === "object" &&
    ["pass", "needs_review", "fail"].includes(value.status) &&
    value.script &&
    typeof value.script === "object" &&
    value.broll &&
    typeof value.broll === "object"
  );
}

function formatPct(value) {
  return typeof value === "number" ? `${value}%` : "n/a";
}

function formatSourceRequired(value) {
  return value ? "source=yes" : "source=no";
}

const filePath = process.argv[2];
if (!filePath) {
  usage();
  process.exit(2);
}

let parsed;
try {
  parsed = JSON.parse(await readFile(filePath, "utf8"));
} catch (error) {
  console.error(`Failed to read JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const report = findSopReport(parsed);
if (!isReport(report)) {
  console.log("SOP: missing");
  process.exit(0);
}

const issues = Array.isArray(report.issues) ? report.issues : [];
const lines = Array.isArray(report.script.lines) ? report.script.lines : [];
const slots = Array.isArray(report.broll.slots) ? report.broll.slots : [];

console.log(`SOP: ${report.status}`);
console.log(
  `Script: ${report.script.status ?? "unknown"}, product ${formatPct(report.script.productPlacementPct)}, ` +
    `first product line ${report.script.firstProductLineNumber ?? "n/a"}, CTA ${report.script.ctaKeyword ?? "n/a"}`,
);
console.log(`B-roll: ${report.broll.status ?? "unknown"}, slots ${slots.length}`);
if (report.broll.distribution && typeof report.broll.distribution === "object") {
  const score = typeof report.broll.distribution.score === "number" ? report.broll.distribution.score : "n/a";
  const grade = report.broll.distribution.grade ?? "n/a";
  console.log(`B-roll distribution: ${score} ${grade}`);
  if (Array.isArray(report.broll.distribution.weaknesses) && report.broll.distribution.weaknesses.length > 0) {
    console.log("B-roll Distribution Weaknesses:");
    for (const weakness of report.broll.distribution.weaknesses.slice(0, 4)) {
      console.log(`- ${weakness}`);
    }
  }
}

if (issues.length > 0) {
  console.log("Issues:");
  for (const issue of issues) {
    const line = issue.lineNumber ? ` L${issue.lineNumber}` : "";
    console.log(`- ${issue.severity ?? "warning"} ${issue.area ?? "unknown"}${line}: ${issue.message ?? ""}`);
  }
}

if (lines.length > 0) {
  console.log("Lines:");
  for (const line of lines) {
    console.log(
      `- L${line.lineNumber}: ${line.label ?? "unknown"} ${line.claimType ?? "unknown"} ` +
        formatSourceRequired(line.sourceRequired),
    );
  }
}

if (slots.length > 0) {
  console.log("B-roll Slots:");
  for (const slot of slots) {
    const risks = [
      slot.generatedProofRisk ? "generated-proof" : "",
      slot.productAssetRisk ? "product-asset" : "",
    ].filter(Boolean);
    console.log(
      `- L${slot.lineNumber}: ${slot.sopSlotType ?? "unknown"} ${slot.visualType ?? "unknown"} ` +
        `${formatSourceRequired(slot.sourceRequired)} risks=${risks.length ? risks.join(",") : "none"}`,
    );
  }
}
