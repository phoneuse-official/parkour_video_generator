import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { getCompanyScopedVariantId } from "@/lib/variant";

const DEFAULT_GENERATED_DIR = path.join(
  /*turbopackIgnore: true*/ process.env.HOME ?? process.cwd(),
  "Movies",
  "InterviewPeterTool",
);
const SAFE_GENERATED_SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;

export type RenderOutputScope = "production" | "smoke";

export const GENERATED_DIR =
  process.env.GENERATED_DIR?.trim() || DEFAULT_GENERATED_DIR;
export const GENERATED_AUDIO_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "audio",
);
export const GENERATED_BROLL_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "broll",
);
export const GENERATED_BACKGROUNDS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "backgrounds",
);
export const GENERATED_RENDERS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "renders",
);
export const GENERATED_SMOKE_RENDERS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_RENDERS_DIR,
  "_smoke",
);
export const GENERATED_PROPS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "props",
);
export const GENERATED_ACCOUNT_AVATARS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "account-avatars",
);
export const GENERATED_COVERS_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "covers",
);
export const GENERATED_HISTORY_DIR = path.join(
  /*turbopackIgnore: true*/ GENERATED_DIR,
  "history",
);
export const HISTORY_PATH = path.join(
  /*turbopackIgnore: true*/ GENERATED_HISTORY_DIR,
  "history.json",
);
export const KEYWORD_REGISTRY_PATH = path.join(
  /*turbopackIgnore: true*/ GENERATED_HISTORY_DIR,
  "keyword-registry.json",
);
export const PRODUCTION_JOBS_PATH = path.join(
  /*turbopackIgnore: true*/ GENERATED_HISTORY_DIR,
  "production-jobs.json",
);

export function displayGeneratedDir(): string {
  const home = process.env.HOME;
  if (home && GENERATED_DIR.startsWith(`${home}${path.sep}`)) {
    return `~/${path.relative(home, GENERATED_DIR)}`;
  }
  return GENERATED_DIR;
}

export function generatedAssetUrl(...parts: string[]): string {
  return `/generated/${parts.map((part) => encodeURIComponent(part)).join("/")}`;
}

export function getGeneratedPropsPath(
  companyId: string,
  variantId: string,
): string {
  return path.join(
    /*turbopackIgnore: true*/ GENERATED_PROPS_DIR,
    `${getCompanyScopedVariantId(companyId, variantId)}.json`,
  );
}

export function getGeneratedQualityContractPath(
  companyId: string,
  variantId: string,
): string {
  return `${getGeneratedPropsPath(companyId, variantId)}.quality-contract.json`;
}

function getGeneratedRenderDir(scope: RenderOutputScope = "production"): string {
  return scope === "smoke" ? GENERATED_SMOKE_RENDERS_DIR : GENERATED_RENDERS_DIR;
}

export function getGeneratedRenderPath(
  companyId: string,
  variantId: string,
  scope: RenderOutputScope = "production",
): string {
  return path.join(
    /*turbopackIgnore: true*/ getGeneratedRenderDir(scope),
    `${getCompanyScopedVariantId(companyId, variantId)}.mp4`,
  );
}

export function getGeneratedRenderPostTextPath(
  companyId: string,
  variantId: string,
  scope: RenderOutputScope = "production",
): string {
  return path.join(
    /*turbopackIgnore: true*/ getGeneratedRenderDir(scope),
    `${getCompanyScopedVariantId(companyId, variantId)}.txt`,
  );
}

export async function ensureGeneratedDirs(): Promise<void> {
  await Promise.all([
    GENERATED_AUDIO_DIR,
    GENERATED_BROLL_DIR,
    GENERATED_BACKGROUNDS_DIR,
    GENERATED_RENDERS_DIR,
    GENERATED_SMOKE_RENDERS_DIR,
    GENERATED_PROPS_DIR,
    GENERATED_ACCOUNT_AVATARS_DIR,
    GENERATED_HISTORY_DIR,
  ].map((dir) => mkdir(dir, { recursive: true })));
}

export async function writeGeneratedJsonAtomically(
  filePath: string,
  value: unknown,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify(value, null, 2));
  await rename(tempPath, filePath);
}

export function resolveGeneratedPath(parts: string[]): string | null {
  if (
    parts.length === 0 ||
    parts.some((part) => !SAFE_GENERATED_SEGMENT.test(part))
  ) {
    return null;
  }

  const root = path.resolve(/*turbopackIgnore: true*/ GENERATED_DIR);
  const filePath = path.resolve(root, ...parts);
  if (filePath === root || !filePath.startsWith(`${root}${path.sep}`)) {
    return null;
  }

  return filePath;
}
