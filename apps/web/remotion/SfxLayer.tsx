import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";
import type { SfxEvent } from "@/lib/types";

const SFX_ENABLED = true;

const DEFAULT_SFX_ASSETS: Record<SfxEvent["type"], string> = {
  card_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/01_tiny_accent_orig043.mp3",
  hit: "assets/sfx/kxKCRaAEwAY/01_impacts_landings/04_impact_accent_orig045.mp3",
  whoosh: "assets/sfx/kxKCRaAEwAY/02_whoosh_speed_transitions/02_whoosh_sweep_orig010.mp3",
  impact: "assets/sfx/kxKCRaAEwAY/06_cinematic_booms/01_cinematic_boom_orig044.mp3",
  cta_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/03_tiny_accent_orig059.mp3",
  transition_pop: "assets/sfx/transition-pop.mp3",
};

function sfxSrc(event: SfxEvent, assetBaseUrl?: string): string {
  const assetPath = event.assetPath ?? DEFAULT_SFX_ASSETS[event.type];
  return assetBaseUrl
    ? new URL(`/${assetPath}`, assetBaseUrl).toString()
    : staticFile(assetPath);
}

export const SfxLayer: React.FC<{
  transitionFrames?: number[];
  events?: SfxEvent[];
  assetBaseUrl?: string;
}> = ({ transitionFrames = [], events, assetBaseUrl }) => {
  const resolvedEvents = events?.length
    ? events
    : transitionFrames.map((frame) => ({
        frame,
        type: "transition_pop" as const,
        volume: 0.15,
        reason: "speaker_transition",
      }));
  if (!SFX_ENABLED || resolvedEvents.length === 0) return null;

  return (
    <AbsoluteFill>
      {resolvedEvents.map((event, index) => (
        <Sequence key={`sfx-${event.type}-${event.frame}-${index}`} from={event.frame} layout="none">
          <Audio
            src={sfxSrc(event, assetBaseUrl)}
            volume={event.volume}
            startFrom={0}
          />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
