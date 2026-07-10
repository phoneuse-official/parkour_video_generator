export type ProviderConfig = {
  name: string;
  keys: string[];
  keyMode?: "any" | "all";
  required?: boolean;
  probe?: "openai" | "apify";
};

export const providerConfigs: ProviderConfig[] = [
  { name: "OpenAI", keys: ["OPENAI_API_KEY", "VECTORENGINE_API_KEY"], required: true, probe: "openai" },
  { name: "Anthropic", keys: ["ANTHROPIC_API_KEY"] },
  { name: "Fish", keys: ["FISH_AUDIO_API_KEY", "FISH_API_KEY"] },
  { name: "ElevenLabs", keys: ["ELEVENLABS_API_KEY"] },
  { name: "Apify", keys: ["APIFY_API_TOKEN", "APIFY_TOKEN"], required: true, probe: "apify" },
  { name: "Brave", keys: ["BRAVE_SEARCH_API_KEY"] },
  { name: "SerpAPI", keys: ["SERPAPI_API_KEY"] },
  { name: "Giphy", keys: ["GIPHY_API_KEY"] },
  { name: "Klipy", keys: ["KLIPY_API_KEY"] },
  {
    name: "Drive",
    keys: ["GOOGLE_DRIVE_CLIENT_EMAIL", "GOOGLE_DRIVE_PRIVATE_KEY"],
    keyMode: "all",
  },
];

export function hasProviderKey(
  keys: string[],
  env: Record<string, string | undefined> = process.env,
): boolean {
  return keys.some((key) => Boolean(env[key]));
}

export function hasProviderConfig(
  provider: ProviderConfig,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return provider.keyMode === "all"
    ? provider.keys.every((key) => Boolean(env[key]))
    : hasProviderKey(provider.keys, env);
}
