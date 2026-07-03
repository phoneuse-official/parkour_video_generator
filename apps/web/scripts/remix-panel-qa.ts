/**
 * Twelve Labs (Pegasus) panel-level QA for remix outputs.
 *
 * Compares the ORIGINAL source video against the REMIX final: inventories the
 * content panels in each, then reports (a) original panels missing from the
 * remix, (b) leftover gameplay-background panels, (c) panels whose crop cuts
 * off content, (d) visible panel position jitter/drift.
 *
 * Usage:
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/remix-panel-qa.ts --original=/path/original.mp4 --remix=/path/final.mp4 [--label=job_x]
 *
 * Costs two Pegasus analyze calls per run. Exit code 0 always (advisory tool);
 * findings print to stdout and are written next to the remix file as
 * <remix>.panel-qa.json.
 */
import { writeFile } from "node:fs/promises";

import { buildQaProxyBase64 } from "@/lib/twelveLabsFinalGate";
import { analyzeVideoWithTwelveLabs } from "@/lib/_node/twelveLabsClient";

const MODEL = process.env.TWELVELABS_GATE_MODEL?.trim() || "pegasus1.5";

type Panel = {
  startSec: number;
  endSec: number;
  description: string;
  position: string;
};

const PANEL_SCHEMA = {
  name: "panel_inventory",
  schema: {
    type: "object",
    required: ["panels"],
    properties: {
      panels: {
        type: "array",
        items: {
          type: "object",
          required: ["startSec", "endSec", "description", "position"],
          properties: {
            startSec: { type: "number" },
            endSec: { type: "number" },
            description: { type: "string" },
            position: { type: "string" },
          },
        },
      },
    },
  },
} as const;

const REMIX_SCHEMA = {
  name: "remix_panel_qa",
  schema: {
    type: "object",
    required: ["panels", "defects"],
    properties: {
      panels: PANEL_SCHEMA.schema.properties.panels,
      defects: {
        type: "array",
        items: {
          type: "object",
          required: ["type", "startSec", "endSec", "detail"],
          properties: {
            type: {
              type: "string",
              enum: ["leftover_gameplay_panel", "cropped_content", "panel_jitter", "missing_expected_content", "other"],
            },
            startSec: { type: "number" },
            endSec: { type: "number" },
            detail: { type: "string" },
          },
        },
      },
    },
  },
} as const;

const ORIGINAL_PROMPT = [
  "This is a source short-form video. Inventory every distinct overlaid content panel that appears",
  "(screenshots, app UI captures, news/infographic cards, meme stickers, embedded video panels).",
  "Ignore the base background footage, burned-in subtitles/captions, and cartoon character overlays.",
  "For each panel give startSec, endSec, a concrete 5-15 word description of its content, and its",
  "position (top/middle/bottom + left/center/right). Merge contiguous appearances of the same panel.",
].join(" ");

const REMIX_PROMPT = [
  "This is a remixed short-form video: content panels from a source video were re-composited over",
  "NEW Minecraft parkour gameplay background with cartoon characters and subtitles.",
  "1) Inventory every overlaid content panel (same rules: ignore the background gameplay, subtitles,",
  "and cartoon characters; give startSec, endSec, description, position).",
  "2) Report defects: [leftover_gameplay_panel] a floating rectangle showing raw gameplay footage",
  "(parkour blocks/terrain) instead of real content; [cropped_content] a panel whose text or imagery",
  "is visibly cut off at the panel edge; [panel_jitter] a panel whose position or size visibly",
  "wobbles, jumps, or drifts during its appearance; [missing_expected_content] a stretch where the",
  "narration/subtitles clearly reference on-screen evidence but no panel is shown.",
  "The gameplay BACKGROUND itself is intentional — only flag gameplay content inside a floating panel.",
].join(" ");

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function coercePanels(value: unknown): Panel[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      startSec: Number(item.startSec) || 0,
      endSec: Number(item.endSec) || 0,
      description: String(item.description ?? ""),
      position: String(item.position ?? ""),
    }));
}

async function main(): Promise<number> {
  const original = parseArg("original");
  const remix = parseArg("remix");
  const label = parseArg("label") ?? "remix";
  if (!original || !remix) {
    console.error("Usage: remix-panel-qa.ts --original=<mp4> --remix=<mp4> [--label=job]");
    return 1;
  }

  console.log(`[${label}] building proxies...`);
  const [originalProxy, remixProxy] = await Promise.all([
    buildQaProxyBase64(original),
    buildQaProxyBase64(remix),
  ]);

  console.log(`[${label}] analyzing original (${(originalProxy.proxyBytes / 1e6).toFixed(1)}MB proxy)...`);
  let originalResult = await analyzeVideoWithTwelveLabs({
    model: MODEL,
    videoBase64: originalProxy.base64,
    prompt: ORIGINAL_PROMPT,
    responseSchema: PANEL_SCHEMA,
  });
  if (coercePanels(originalResult.data.panels).length === 0) {
    console.log(`[${label}] original inventory came back empty — retrying once...`);
    originalResult = await analyzeVideoWithTwelveLabs({
      model: MODEL,
      videoBase64: originalProxy.base64,
      prompt: ORIGINAL_PROMPT,
      responseSchema: PANEL_SCHEMA,
      temperature: 0.5,
    });
  }
  console.log(`[${label}] analyzing remix (${(remixProxy.proxyBytes / 1e6).toFixed(1)}MB proxy)...`);
  let remixResult = await analyzeVideoWithTwelveLabs({
    model: MODEL,
    videoBase64: remixProxy.base64,
    prompt: REMIX_PROMPT,
    responseSchema: REMIX_SCHEMA,
  });

  const originalPanels = coercePanels(originalResult.data.panels);
  let remixPanels = coercePanels(remixResult.data.panels);
  // Pegasus occasionally returns a degenerate empty inventory for videos
  // that visibly contain panels (observed on two real jobs). One retry at
  // higher temperature; if still empty while the original has panels, the
  // report is stamped degenerate rather than trusted.
  let degenerate = false;
  if (remixPanels.length === 0 && originalPanels.length > 0) {
    console.log(`[${label}] remix inventory came back empty — retrying once...`);
    remixResult = await analyzeVideoWithTwelveLabs({
      model: MODEL,
      videoBase64: remixProxy.base64,
      prompt: REMIX_PROMPT,
      responseSchema: REMIX_SCHEMA,
      temperature: 0.5,
    });
    remixPanels = coercePanels(remixResult.data.panels);
    degenerate = remixPanels.length === 0;
  }
  if (originalPanels.length === 0) {
    degenerate = true; // both-sides guard: no baseline, no MISSING verdicts
  }
  const defects = Array.isArray(remixResult.data.defects)
    ? (remixResult.data.defects as Record<string, unknown>[])
    : [];

  // Temporal coverage: an original panel counts as covered when any remix
  // panel overlaps its window (±2s slack). Descriptions are too fuzzy for
  // content matching — coverage misses are leads for human review, not
  // automatic verdicts.
  const missing = originalPanels.filter((panel) => {
    return !remixPanels.some((candidate) =>
      candidate.startSec <= panel.endSec + 2 && candidate.endSec >= panel.startSec - 2,
    );
  });

  const report = {
    label,
    model: MODEL,
    original: { path: original, panels: originalPanels },
    remix: { path: remix, panels: remixPanels, defects },
    missingFromRemix: missing,
    degenerate,
    summary: {
      originalPanelCount: originalPanels.length,
      remixPanelCount: remixPanels.length,
      missingCount: missing.length,
      defectCount: defects.length,
    },
  };
  const reportPath = `${remix}.panel-qa.json`;
  await writeFile(reportPath, JSON.stringify(report, null, 2), "utf-8");

  console.log(`\n[${label}] === PANEL QA ===`);
  if (degenerate) {
    console.log("WARNING: remix inventory degenerate (empty twice) — do not trust MISSING list");
  }
  console.log(`original panels: ${originalPanels.length} | remix panels: ${remixPanels.length}`);
  for (const panel of originalPanels) {
    console.log(`  orig ${panel.startSec.toFixed(0)}-${panel.endSec.toFixed(0)}s ${panel.position}: ${panel.description}`);
  }
  if (missing.length) {
    console.log(`MISSING from remix (${missing.length}):`);
    for (const panel of missing) {
      console.log(`  !! ${panel.startSec.toFixed(0)}-${panel.endSec.toFixed(0)}s: ${panel.description}`);
    }
  }
  if (defects.length) {
    console.log(`DEFECTS reported (${defects.length}):`);
    for (const defect of defects) {
      console.log(`  ** [${defect.type}] ${Number(defect.startSec).toFixed(0)}-${Number(defect.endSec).toFixed(0)}s: ${defect.detail}`);
    }
  } else {
    console.log("DEFECTS: none reported");
  }
  console.log(`report: ${reportPath}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error("remix-panel-qa failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
