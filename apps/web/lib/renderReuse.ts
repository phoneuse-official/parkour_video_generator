export type ExistingRenderStats = {
  isFile: () => boolean;
  size: number;
  mtimeMs: number;
};

export function canReuseExistingRender(params: {
  reuseExistingRender: boolean;
  inputPropsMtimeMs: number;
  outputStats: ExistingRenderStats | null;
}): boolean {
  return params.reuseExistingRender &&
    Boolean(params.outputStats?.isFile()) &&
    (params.outputStats?.size ?? 0) > 0 &&
    (params.outputStats?.mtimeMs ?? -1) >= params.inputPropsMtimeMs;
}
