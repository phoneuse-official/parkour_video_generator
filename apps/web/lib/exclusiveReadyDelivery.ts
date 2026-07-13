export type ReadyDeliveryState = {
  readyToPost?: unknown;
  qaStatus?: unknown;
  gate?: unknown;
  gateScore?: unknown;
};

export type ExclusivePublishAuthority = {
  readyToPost: boolean;
  qaStatus: "pass" | "repair" | "fail" | "unscored";
  gateScore: number | null;
};

export type ExclusiveBatchResultDeliveryState = {
  publishReady?: unknown;
  qaStatus?: unknown;
  gateScore?: unknown;
};

export function isExclusivePublishReady(state: ReadyDeliveryState): boolean {
  const qaStatus = state.qaStatus ?? state.gate;
  return state.readyToPost === true && qaStatus === "pass" &&
    typeof state.gateScore === "number" && Number.isFinite(state.gateScore) && state.gateScore >= 85;
}

export function exclusivePublishAuthority(state: ReadyDeliveryState): ExclusivePublishAuthority {
  const rawQaStatus = state.qaStatus ?? state.gate;
  const qaStatus = rawQaStatus === "pass" || rawQaStatus === "repair" ||
      rawQaStatus === "fail" || rawQaStatus === "unscored"
    ? rawQaStatus
    : "unscored";
  const gateScore = typeof state.gateScore === "number" && Number.isFinite(state.gateScore)
    ? state.gateScore
    : null;
  return {
    readyToPost: isExclusivePublishReady({
      readyToPost: state.readyToPost,
      qaStatus,
      gateScore,
    }),
    qaStatus,
    gateScore,
  };
}

/** The render CLI's result manifest predates the run API and calls its raw
 * boolean `publishReady`. Convert it exactly once at that boundary; every run
 * API and delivery consumer receives the canonical authority shape above. */
export function exclusiveBatchResultPublishAuthority(
  result: ExclusiveBatchResultDeliveryState,
): ExclusivePublishAuthority {
  return exclusivePublishAuthority({
    readyToPost: result.publishReady,
    qaStatus: result.qaStatus,
    gateScore: result.gateScore,
  });
}

export function filterReadyExclusiveRunRenders<Render extends ReadyDeliveryState & {
  file: string;
  variantId: string | null;
}>(
  renders: readonly Render[],
  outputs: readonly ({
    publishAuthority: ReadyDeliveryState;
    variantId?: string;
    videoPath?: string;
  })[],
): Render[] {
  const readyOutputs = outputs.filter((output) => isExclusivePublishReady(output.publishAuthority));
  const variants = new Set(readyOutputs.flatMap((output) => output.variantId ? [output.variantId] : []));
  const files = new Set(readyOutputs.flatMap((output) =>
    output.videoPath ? [output.videoPath.replace(/\\/g, "/").split("/").at(-1)!] : []));
  return renders
    .filter(isExclusivePublishReady)
    .filter((render) =>
      (render.variantId !== null && variants.has(render.variantId)) || files.has(render.file));
}
