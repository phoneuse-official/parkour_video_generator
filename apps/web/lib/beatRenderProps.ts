import type { MainCompositionInputProps } from "@/lib/types";
import {
  applyBeatTimelineToFrameProps,
  compileBeatTimelineFromSegments,
  isExclusiveBeatCompany,
} from "@/lib/beatTimeline";
import { applyCluelyExclusiveBrollToFrameProps } from "@/lib/cluelyBeatBroll";
import { applyDapitalGalleryBrollToFrameProps } from "@/lib/dapitalBeatBroll";

/**
 * Applies the exclusive-client beat pipeline (beat timeline, music bed, typed
 * SFX events, keyword captions, gallery/AI b-roll) to render props.
 *
 * Shared by the generate route and autoProduce props repair so the two
 * writers of the persisted props JSON can never drift: any path that
 * rebuilds props for dapital/cluely must go through this function, otherwise
 * the render silently loses the beat layers.
 */
export async function applyExclusiveBeatPipeline(params: {
  companyId: string;
  enableBroll: boolean;
  segments: Array<{ lineNumber: number; speaker: string; text: string }>;
  props: MainCompositionInputProps;
}): Promise<MainCompositionInputProps> {
  if (!isExclusiveBeatCompany(params.companyId) || !params.enableBroll) {
    return params.props;
  }
  const beatTimeline = compileBeatTimelineFromSegments(
    params.segments.map((segment) => ({
      lineNumber: segment.lineNumber,
      speaker: segment.speaker,
      text: segment.text,
    })),
    { appendCta: false },
  );
  const withBeats = applyBeatTimelineToFrameProps(params.props, beatTimeline);
  return params.companyId === "dapital"
    ? applyDapitalGalleryBrollToFrameProps(withBeats)
    : applyCluelyExclusiveBrollToFrameProps(withBeats);
}
