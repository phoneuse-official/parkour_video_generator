import { getCompanyConfig } from "@/config/brand";
import type { MainCompositionInputProps } from "@/lib/types";
import type { ScriptMode } from "@/lib/types";
import {
  applyBeatTimelineToFrameProps,
  compileBeatTimelineFromSegments,
  isExclusiveBeatCompany,
} from "@/lib/beatTimeline";
import { isPlaybookCompany, loadBrandPlaybook } from "@/lib/brandPlaybook";
import { buildBrollAssetQaReport } from "@/lib/brollAssetQa";
import { applyDapitalGalleryBrollToFrameProps } from "@/lib/dapitalBeatBroll";
import { buildCompositionContractBindingAudit } from "@/lib/exclusiveCompositionBinding";
import {
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import { requiresExclusiveRenderQuality } from "@/lib/exclusiveRenderQuality";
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
  script?: string;
  segments: Array<{ lineNumber: number; speaker: string; text: string }>;
  props: MainCompositionInputProps;
  qualityContract?: ExclusiveVisualContract;
  speedMode?: boolean;
}): Promise<MainCompositionInputProps> {
  const contractScript = params.script ?? params.segments
    .map((segment) => `${segment.speaker}: ${segment.text}`)
    .join("\n");
  const contractRequired = requiresExclusiveRenderQuality({
    companyId: params.companyId,
    script: contractScript,
    scriptMode: params.scriptMode,
  });
  if (contractRequired && !params.qualityContract) {
    throw new Error("Server-rebuilt exclusive visual contract is required before branded render props can be applied.");
  }
  if (params.qualityContract) {
    const bindingIssues = validateExclusiveVisualContractBinding(
      params.qualityContract,
      params.companyId,
      contractScript,
    );
    if (bindingIssues.length > 0) {
      throw new Error(`Exclusive visual contract is not approved for this render: ${bindingIssues.join(" ")}`);
    }
  }
  if (
    params.qualityContract &&
    (!params.enableBroll || params.scriptMode === "technical_explainer")
  ) {
    throw new Error("Exclusive visual contract cannot be rendered with B-roll disabled.");
  }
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
  let renderedProps = await (params.companyId === "dapital"
    ? applyDapitalGalleryBrollToFrameProps(withBeats, params.qualityContract)
    : applyPlaybookBrollToFrameProps(withBeats, params.qualityContract));
  const company = getCompanyConfig(params.companyId);
  const qualityReport = renderedProps.qualityReport;
  const sopCompliance = qualityReport?.sopCompliance;
  if (company && qualityReport && sopCompliance) {
    renderedProps = {
      ...renderedProps,
      qualityReport: {
        ...qualityReport,
        // The generate response intentionally skips the legacy exclusive
        // B-roll resolver. Rebuild this report only after the beat pipeline
        // has mounted its final frame-space assets; carrying the pre-pipeline
        // empty-slot report made deterministic QA reject valid renders.
        brollAssetQa: buildBrollAssetQaReport({
          segments: renderedProps.segments,
          company,
          sopCompliance,
          qualityContract: params.qualityContract,
          speedMode: params.speedMode ??
            process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1",
        }),
      },
    };
  }
  if (params.qualityContract) {
    const binding = buildCompositionContractBindingAudit(renderedProps, {
      companyId: params.companyId,
      script: contractScript,
      qualityContract: params.qualityContract,
    });
    if (!binding?.bindingValid) {
      throw new Error(
        `Exclusive beat pipeline output is not bound to its visual contract: ${
          binding?.issues.join(" ") || "contract audit missing"
        }`,
      );
    }
  }
  return renderedProps;
}
