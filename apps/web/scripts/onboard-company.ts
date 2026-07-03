/**
 * Onboarding preflight for a brand playbook: validates the JSON via
 * validatePlaybook and checks that every asset it references actually exists
 * (opening cover frame, brand-reference image, bundle assets, library
 * manifests, reveal clip). Prints a checklist and exits non-zero when
 * anything is missing. Dry — reads local files only, no network.
 *
 * Usage (react-server condition required):
 *   pnpm onboard:company -- --playbook=cluely
 *   pnpm onboard:company -- --playbook=/path/to/acme.json
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { validatePlaybook, type BrandPlaybook } from "@/lib/brandPlaybook";
import {
  DAPITAL_LIBRARY_SLOTS,
  dapitalBrollLibraryRoot,
} from "@/lib/dapitalBrollLibrary";

export type OnboardCheck = {
  label: string;
  ok: boolean;
  detail: string;
};

export type OnboardChecklist = {
  checks: OnboardCheck[];
  ok: boolean;
};

function argValue(flag: string): string | undefined {
  for (const [index, arg] of process.argv.entries()) {
    if (arg === flag) {
      return process.argv[index + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

/** Accepts a path to a playbook JSON or a bare company id resolved against
 * the built-in playbooks dir (and BRAND_PLAYBOOKS_DIR when set). */
export function resolvePlaybookPath(spec: string, playbooksDir?: string): string {
  if (spec.endsWith(".json")) {
    return path.resolve(spec);
  }
  const candidates = [
    playbooksDir,
    process.env.BRAND_PLAYBOOKS_DIR?.trim(),
    path.join(process.cwd(), "config", "playbooks"),
  ].filter((dir): dir is string => Boolean(dir));
  for (const dir of candidates) {
    const filePath = path.join(dir, `${spec}.json`);
    if (existsSync(filePath)) {
      return filePath;
    }
  }
  throw new Error(
    `No playbook found for "${spec}" (looked in ${candidates.join(", ")}). Pass a path to the JSON instead.`,
  );
}

export function runOnboardingChecklist(
  playbook: BrandPlaybook,
  options?: { publicDir?: string; libraryRoot?: string },
): OnboardChecklist {
  const publicDir = options?.publicDir ?? path.join(process.cwd(), "public");
  const libraryRoot = options?.libraryRoot ?? dapitalBrollLibraryRoot();
  const checks: OnboardCheck[] = [];
  const check = (label: string, ok: boolean, detail: string): void => {
    checks.push({ label, ok, detail });
  };

  const openingFramePath = path.join(
    publicDir, "assets", "opening-frame", playbook.openingFrameFile,
  );
  check("opening frame", existsSync(openingFramePath), openingFramePath);

  if (playbook.brandReferenceAsset) {
    const referencePath = path.join(
      publicDir, ...playbook.brandReferenceAsset.split("/").filter(Boolean),
    );
    check("brand reference asset", existsSync(referencePath), referencePath);
  }

  for (const [dir, file] of playbook.bundleAssets ?? []) {
    const bundlePath = path.join(publicDir, "assets", dir, file);
    check(`bundle asset ${dir}/${file}`, existsSync(bundlePath), bundlePath);
  }

  for (const slot of Object.keys(playbook.library.manifestsBySlot)) {
    check(
      `library slot "${slot}"`,
      (DAPITAL_LIBRARY_SLOTS as readonly string[]).includes(slot),
      `must be one of ${DAPITAL_LIBRARY_SLOTS.join(", ")}`,
    );
  }

  const manifestRelPaths = Array.from(
    new Set(Object.values(playbook.library.manifestsBySlot).flat()),
  );
  const existingManifestBodies: string[] = [];
  for (const manifestRel of manifestRelPaths) {
    const manifestPath = path.join(libraryRoot, manifestRel);
    const exists = existsSync(manifestPath);
    check(`manifest ${manifestRel}`, exists, manifestPath);
    if (exists) {
      existingManifestBodies.push(readFileSync(manifestPath, "utf8"));
    }
  }

  const revealClipId = playbook.beatBroll?.revealClipId;
  if (revealClipId) {
    const revealPattern = new RegExp(
      `^-\\s+clip_id:\\s*['"]?${revealClipId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]?\\s*$`,
      "m",
    );
    check(
      `reveal clip ${revealClipId}`,
      existingManifestBodies.some((body) => revealPattern.test(body)),
      "must appear as a clip_id in one of the playbook's manifests",
    );
  }

  return { checks, ok: checks.every((item) => item.ok) };
}

async function main(): Promise<number> {
  const spec = argValue("--playbook")?.trim();
  if (!spec) {
    console.error("Usage: onboard-company --playbook=<company id or path to playbook JSON>");
    return 1;
  }

  const playbookPath = resolvePlaybookPath(spec);
  const playbook = validatePlaybook(
    JSON.parse(readFileSync(playbookPath, "utf8")),
    playbookPath,
  );
  console.log(`Playbook ${playbookPath} is valid (${playbook.companyId}, engine: ${playbook.brollEngine}).`);

  const { checks, ok } = runOnboardingChecklist(playbook);
  for (const item of checks) {
    console.log(`  [${item.ok ? "ok" : "MISSING"}] ${item.label} — ${item.detail}`);
  }
  const missing = checks.filter((item) => !item.ok).length;
  console.log(
    ok
      ? `All ${checks.length} checks passed. ${playbook.displayName} is ready to onboard.`
      : `${missing} of ${checks.length} checks failed. Fix the items above before onboarding.`,
  );
  if (!ok) {
    return 1;
  }

  // Optional follow-through steps so onboarding really is one command:
  //   --intake       analyze new library clips (Pegasus cards) + Marengo index
  //   --test-render  render script 1 from the workbook end-to-end (incl. gate)
  const runStep = (label: string, script: string, extraArgs: string[]): boolean => {
    console.log(`\n== ${label} ==`);
    const result = spawnSync(
      process.execPath,
      ["--conditions=react-server", "--import", "tsx", script, ...extraArgs],
      { stdio: "inherit", cwd: process.cwd() },
    );
    if (result.status !== 0) {
      console.error(`${label} failed (exit ${result.status}).`);
      return false;
    }
    return true;
  };

  if (process.argv.includes("--intake")) {
    if (!runStep("Library intake: Pegasus capability cards", "scripts/analyze-broll-gallery.ts", ["--apply", "--limit", "60"])) return 1;
    if (!runStep("Library intake: Marengo index sync", "scripts/sync-twelvelabs-broll-index.ts", ["--apply", "--limit", "60"])) return 1;
  }

  if (process.argv.includes("--test-render")) {
    const xlsx = argValue("--xlsx") ??
      process.env[`${playbook.companyId.toUpperCase().replace(/-/g, "_")}_SCRIPT_XLSX`];
    if (!xlsx) {
      console.error("--test-render needs --xlsx=<workbook> (or the <ID>_SCRIPT_XLSX env).");
      return 1;
    }
    if (!runStep(
      `Test render: ${playbook.displayName} script 1 (full pipeline incl. enforce gate)`,
      "scripts/cli-render-batch.ts",
      [`--company=${playbook.companyId}`, `--xlsx=${xlsx}`, "--start=1", "--limit=1", "--execute"],
    )) return 1;
    console.log("Test render passed — the company is production-ready.");
  }

  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
