const OFFICIAL_TWELVELABS_API_BASE = "https://api.twelvelabs.io";
const DEFAULT_API_VERSION = "v1.3";
const DEFAULT_GATE_MODEL = "pegasus1.5";
const DEFAULT_GATE_MIN_SCORE = 85;
const DEFAULT_DAILY_ANALYZE_BUDGET = 60;

type EnvLike = Record<string, string | undefined>;

export type TwelveLabsGateMode = "observe" | "enforce";

export type TwelveLabsGateConfig = {
  model: string;
  mode: TwelveLabsGateMode;
  minScore: number;
  dailyAnalyzeBudget: number;
};

export function resolveTwelveLabsApiKey(env: EnvLike = process.env): string | undefined {
  const key = env.TWELVELABS_API_KEY?.trim();
  return key ? key : undefined;
}

export function isTwelveLabsConfigured(env: EnvLike = process.env): boolean {
  return resolveTwelveLabsApiKey(env) !== undefined;
}

export function resolveTwelveLabsBaseUrl(env: EnvLike = process.env): string {
  const configured = env.TWELVELABS_API_BASE?.trim();
  return (configured || OFFICIAL_TWELVELABS_API_BASE).replace(/\/+$/, "");
}

export function resolveTwelveLabsApiVersion(env: EnvLike = process.env): string {
  const configured = env.TWELVELABS_API_VERSION?.trim();
  return (configured || DEFAULT_API_VERSION).replace(/^\/+|\/+$/g, "");
}

export function resolveTwelveLabsAnalyzeUrl(env: EnvLike = process.env): string {
  return `${resolveTwelveLabsBaseUrl(env)}/${resolveTwelveLabsApiVersion(env)}/analyze`;
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

export function resolveTwelveLabsGateConfig(env: EnvLike = process.env): TwelveLabsGateConfig {
  const mode = env.TWELVELABS_GATE_MODE?.trim().toLowerCase() === "enforce" ? "enforce" : "observe";
  return {
    model: env.TWELVELABS_GATE_MODEL?.trim() || DEFAULT_GATE_MODEL,
    mode,
    minScore: parseBoundedInt(env.TWELVELABS_GATE_MIN_SCORE, DEFAULT_GATE_MIN_SCORE, 0, 100),
    dailyAnalyzeBudget: parseBoundedInt(
      env.TWELVELABS_DAILY_ANALYZE_BUDGET,
      DEFAULT_DAILY_ANALYZE_BUDGET,
      0,
      100_000,
    ),
  };
}
