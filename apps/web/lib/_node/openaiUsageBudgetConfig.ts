import "server-only";

export type OpenAIUsageBudgetKind = "responses" | "images";

export type OpenAIUsageBudgetConfig = Record<OpenAIUsageBudgetKind, {
  envName: "OPENAI_DAILY_RESPONSES_LIMIT" | "OPENAI_DAILY_IMAGE_LIMIT";
  limit: number;
  configured: boolean;
  /** `true` means the guard is disabled. A zero limit does not prohibit API
   * calls; it permits an unlimited number of them. */
  unlimited: boolean;
}> & {
  productionGuarded: boolean;
};

function parseConfiguredLimit(value: string | undefined): number | undefined {
  const normalized = value?.trim() ?? "";
  if (!/^\d+$/.test(normalized)) return undefined;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function resolveOpenAIUsageBudgetConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OpenAIUsageBudgetConfig {
  const configuredResponses = parseConfiguredLimit(env.OPENAI_DAILY_RESPONSES_LIMIT);
  const configuredImages = parseConfiguredLimit(env.OPENAI_DAILY_IMAGE_LIMIT);
  const responses = configuredResponses ?? 300;
  const images = configuredImages ?? 40;
  const responsesConfigured = configuredResponses !== undefined;
  const imagesConfigured = configuredImages !== undefined;
  return {
    responses: {
      envName: "OPENAI_DAILY_RESPONSES_LIMIT",
      limit: responses,
      configured: responsesConfigured,
      unlimited: responses === 0,
    },
    images: {
      envName: "OPENAI_DAILY_IMAGE_LIMIT",
      limit: images,
      configured: imagesConfigured,
      unlimited: images === 0,
    },
    productionGuarded: responsesConfigured && imagesConfigured && responses > 0 && images > 0,
  };
}
