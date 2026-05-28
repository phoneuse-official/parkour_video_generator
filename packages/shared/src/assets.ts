export type GeneratedAssetKind =
  | "audio"
  | "broll"
  | "background"
  | "render"
  | "props";

export type GeneratedAsset = {
  id: string;
  kind: GeneratedAssetKind;
  url: string;
  localPath?: string;
  sizeBytes?: number;
  createdAt?: string;
};
