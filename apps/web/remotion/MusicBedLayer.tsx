import { AbsoluteFill, Audio, staticFile } from "remotion";
import type { MusicBed } from "@/lib/types";

export const MusicBedLayer: React.FC<{
  musicBed?: MusicBed;
  assetBaseUrl?: string;
}> = ({ musicBed, assetBaseUrl }) => {
  if (!musicBed?.enabled || !musicBed.assetPath) return null;

  const src = assetBaseUrl
    ? new URL(`/${musicBed.assetPath}`, assetBaseUrl).toString()
    : staticFile(musicBed.assetPath);
  const volume = musicBed.ducking?.enabled
    ? musicBed.ducking.voiceActiveVolume
    : musicBed.volume;

  return (
    <AbsoluteFill>
      <Audio src={src} volume={volume} loop />
    </AbsoluteFill>
  );
};
