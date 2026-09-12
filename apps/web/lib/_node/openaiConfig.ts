import os from "node:os";
import path from "node:path";

const OFFICIAL_OPENAI_API_BASE = "https://api.openai.com/v1";

type EnvLike = Record<string, string | undefined>;

export function resolveOpenAIBaseUrl(env: EnvLike = process.env): string {
  const configured =
    env.OPENAI_BASE_URL?.trim() ||
    env.VECTORENGINE_BASE_URL?.trim() ||
    env.VECTOR_ENGINE_BASE_URL?.trim();
  return (configured || OFFICIAL_OPENAI_API_BASE).replace(/\/+$/, "");
}

export function resolveOpenAIApiKeys(env: EnvLike = process.env): string[] {
  const primary = env.OPENAI_API_KEY?.trim() || env.VECTORENGINE_API_KEY?.trim() || "";
  const pool = (env.OPENAI_API_KEYS ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  const rotationEnabled = /^(1|true|yes|on)$/i.test(env.OPENAI_KEY_ROTATION_ENABLED?.trim() ?? "");

  // A stale pool used to silently override a freshly rotated primary key.
  // Prefer the explicit primary unless an operator deliberately enables key
  // rotation. Keep pool-only installations backward compatible.
  if (primary && !rotationEnabled) return [primary];
  if (pool.length > 0) return pool;
  return primary ? [primary] : [];
}

export function resolveOpenAIRuntimeRoot(
  env: EnvLike = process.env,
  dirs: { homeDir?: string; tmpDir?: string } = {},
): string {
  const configured = env.GENERATED_DIR?.trim();
  if (configured) return configured;
  if (env.VERCEL) {
    return path.join(dirs.tmpDir ?? os.tmpdir(), "parkourforge");
  }
  return path.join(dirs.homeDir ?? os.homedir(), "Movies", "InterviewPeterTool");
}
