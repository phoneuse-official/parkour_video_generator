// remotion/Root.tsx
import { Composition } from "remotion";
import { MainComposition } from "./MainComposition";
import { COMPANY_CONFIGS, DEFAULT_COMPANY_ID } from "@/config/brand";
import { getCompositionDurationFrames } from "@/lib/compositionTiming";
import type { MainCompositionInputProps } from "@/lib/types";

// Hardcoded fallback props so Remotion Studio can render something without
// running the Next.js API. These reference seg-000.mp3 through seg-001.mp3,
// which will exist after the first successful Generate click via the Next.js
// page. If they don't exist yet, Studio will show "Media not found" errors
// for the audio — expected. The authoritative preview is the <Player />
// inside the Next.js app at localhost:3000, not Studio.
const DEFAULT_PROPS: MainCompositionInputProps = {
  fps: 30,
  companyId: DEFAULT_COMPANY_ID,
  companyAssetFolder: COMPANY_CONFIGS[DEFAULT_COMPANY_ID].assetFolder,
  background: null,
  segments: [
    {
      id: "seg-000",
      lineNumber: 1,
      text: "Hey Stewie, check out this crazy app.",
      speaker: "peter",
      audioUrl: "/generated/seg-000.mp3",
      durationInFrames: 90, // ~3 seconds; updated dynamically at runtime
      broll: null,
      words: [
        { text: "Hey", startFrame: 0, endFrame: 15 },
        { text: "Stewie", startFrame: 15, endFrame: 40 },
        { text: "check", startFrame: 40, endFrame: 60 },
        { text: "this", startFrame: 60, endFrame: 75 },
        { text: "out", startFrame: 75, endFrame: 90 },
      ],
      captionGroups: [
        {
          text: "Hey Stewie check",
          startFrame: 0,
          endFrame: 60,
          layout: { fontSize: 96, lines: ["Hey Stewie check"] },
          words: [
            { text: "Hey", startFrame: 0, endFrame: 15 },
            { text: "Stewie", startFrame: 15, endFrame: 40 },
            { text: "check", startFrame: 40, endFrame: 60 },
          ],
        },
        {
          text: "this out",
          startFrame: 60,
          endFrame: 90,
          layout: { fontSize: 104, lines: ["this out"] },
          words: [
            { text: "this", startFrame: 60, endFrame: 75 },
            { text: "out", startFrame: 75, endFrame: 90 },
          ],
        },
      ],
    },
    {
      id: "seg-001",
      lineNumber: 2,
      text: "What is this madness?",
      speaker: "stewie",
      audioUrl: "/generated/seg-001.mp3",
      durationInFrames: 75,
      broll: {
        url: "/assets/test-broll.jpg",
        startFrame: 18,
        endFrame: 62,
        source: "manual",
        mediaType: "image",
      },
      words: [
        { text: "What", startFrame: 0, endFrame: 18 },
        { text: "is", startFrame: 18, endFrame: 30 },
        { text: "this", startFrame: 30, endFrame: 48 },
        { text: "madness", startFrame: 48, endFrame: 75 },
      ],
      captionGroups: [
        {
          text: "What is this",
          startFrame: 0,
          endFrame: 48,
          layout: { fontSize: 98, lines: ["What is this"] },
          words: [
            { text: "What", startFrame: 0, endFrame: 18 },
            { text: "is", startFrame: 18, endFrame: 30 },
            { text: "this", startFrame: 30, endFrame: 48 },
          ],
        },
        {
          text: "madness",
          startFrame: 48,
          endFrame: 75,
          layout: { fontSize: 108, lines: ["madness"] },
          words: [{ text: "madness", startFrame: 48, endFrame: 75 }],
        },
      ],
    },
  ],
};

const totalFrames = getCompositionDurationFrames(DEFAULT_PROPS.segments);

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Main"
        component={MainComposition}
        durationInFrames={totalFrames}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={DEFAULT_PROPS}
        // `calculateMetadata` lets the real frontend pass different-length
        // input props at render time and adjusts durationInFrames dynamically.
        calculateMetadata={({ props }) => {
          const total = getCompositionDurationFrames(props.segments);
          return {
            durationInFrames: Math.max(1, total),
            props,
          };
        }}
      />
    </>
  );
};
