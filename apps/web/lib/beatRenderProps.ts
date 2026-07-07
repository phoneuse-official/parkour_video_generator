import type { MainCompositionInputProps } from "@/lib/types";
import type { ScriptMode } from "@/lib/types";
import {
  applyBeatTimelineToFrameProps,
  compileBeatTimelineFromSegments,
  isExclusiveBeatCompany,
} from "@/lib/beatTimeline";
import { isPlaybookCompany, loadBrandPlaybook } from "@/lib/brandPlaybook";
import { applyDapitalGalleryBrollToFrameProps } from "@/lib/dapitalBeatBroll";
import { applyPlaybookBrollToFrameProps } from "@/lib/playbookBeatBroll";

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
  scriptMode?: ScriptMode;
  segments: Array<{ lineNumber: number; speaker: string; text: string }>;
  props: MainCompositionInputProps;
}): Promise<MainCompositionInputProps> {
  if (
    (!isExclusiveBeatCompany(params.companyId) && !isPlaybookCompany(params.companyId)) ||
    !params.enableBroll ||
    params.scriptMode === "technical_explainer"
  ) {
    return params.props;
  }
  const playbook = loadBrandPlaybook(params.companyId);
  const beatTimeline = compileBeatTimelineFromSegments(
    params.segments.map((segment) => ({
      lineNumber: segment.lineNumber,
      speaker: segment.speaker,
      text: segment.text,
    })),
    { appendCta: false, playbackRates: playbook?.playbackRates },
  );
  const withBeats = applyBeatTimelineToFrameProps(params.props, beatTimeline);
  // dapital keeps its proven storyboard applier; every other playbook
  // company (cluely and all future onboards) runs the generic engine.
  return params.companyId === "dapital"
    ? applyDapitalGalleryBrollToFrameProps(withBeats)
    : applyPlaybookBrollToFrameProps(withBeats);
}
