const OFFICIAL_OPENAI_API_BASE = "https://api.openai.com/v1";

type EnvLike = Record<string, string | undefined>;

export function resolveOpenAIBaseUrl(env: EnvLike = process.env): string {
  const configured =
    env.OPENAI_BASE_URL?.trim() ||
    env.VECTORENGINE_BASE_URL?.trim() ||
    env.VECTOR_ENGINE_BASE_URL?.trim();
  return (configured || OFFICIAL_OPENAI_API_BASE).replace(/\/+$/, "");
}
