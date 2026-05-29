export type ProviderConfig = {
  name: string;
  keys: string[];
};

export const providerConfigs: ProviderConfig[] = [
  { name: "OpenAI", keys: ["OPENAI_API_KEY"] },
  { name: "Anthropic", keys: ["ANTHROPIC_API_KEY"] },
  { name: "Fish", keys: ["FISH_AUDIO_API_KEY", "FISH_API_KEY"] },
  { name: "ElevenLabs", keys: ["ELEVENLABS_API_KEY"] },
  { name: "Apify", keys: ["APIFY_API_TOKEN", "APIFY_TOKEN"] },
  { name: "Brave", keys: ["BRAVE_SEARCH_API_KEY"] },
  { name: "SerpAPI", keys: ["SERPAPI_API_KEY"] },
  { name: "Giphy", keys: ["GIPHY_API_KEY"] },
  { name: "Klipy", keys: ["KLIPY_API_KEY"] },
  {
    name: "Drive",
    keys: ["GOOGLE_DRIVE_CLIENT_EMAIL", "GOOGLE_DRIVE_PRIVATE_KEY"],
  },
];

export function hasProviderKey(
  keys: string[],
  env: Record<string, string | undefined> = process.env,
): boolean {
  return keys.some((key) => Boolean(env[key]));
}
