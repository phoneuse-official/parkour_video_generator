// config/characters.ts
// Maps lowercase speaker names (as they appear in scripts) to their assets and voice.
// Add new characters by: (1) dropping a PNG into public/assets/,
// (2) finding a voice ID at https://elevenlabs.io/app/voice-library,
// (3) adding an entry here.

export type CharacterConfig = {
  displayName: string;
  persona: string;
  visualDescription: string;
  imageFile: string; // filename in public/assets/, e.g. "peter.png"
  voice:
    | {
        provider: "elevenlabs";
        voiceId: string;
      }
    | {
        provider: "fish";
        referenceEnvVar: string;
        speed?: number;
      };
};

export const CHARACTERS: Record<string, CharacterConfig> = {
  peter: {
    displayName: "Peter",
    persona:
      "A loud, impulsive, enthusiastic dad who sells absurd ideas with confidence.",
    visualDescription:
      "A cartoon suburban dad in a white shirt with round glasses and a goofy expression.",
    imageFile: "peter.png",
    voice: {
      provider: "fish",
      referenceEnvVar: "PETER_FISH_REFERENCE_ID",
      speed: 1.0,
    },
  },
  stewie: {
    displayName: "Stewie",
    persona:
      "A sharp, sarcastic child genius who reacts with dry disbelief and precise insults.",
    visualDescription:
      "A cartoon baby with an oval football-shaped head, overalls, and a smug expression.",
    imageFile: "stewie.png",
    voice: {
      provider: "fish",
      referenceEnvVar: "STEWIE_FISH_REFERENCE_ID",
      speed: 1.2,
    },
  },
};

export function getCharacter(name: string): CharacterConfig | null {
  return CHARACTERS[name.toLowerCase()] ?? null;
}

export function listCharacterNames(): string[] {
  return Object.keys(CHARACTERS);
}
