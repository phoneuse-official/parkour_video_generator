import type { CompanyId } from "@/config/brand";

export type VideoVariant = {
  id: string;
  title: string;
  script: string;
  caption?: string;
  dmTemplate?: string;
  keyword?: string;
  sourceUrl?: string;
  postText?: string;
  enableBroll: boolean;
  recommended?: boolean;
};

export function isSafeVariantId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9-]+$/.test(value);
}

export function getCompanyScopedVariantId(
  companyId: CompanyId,
  variantId: string,
): string {
  return `${companyId}-${variantId}`;
}

export function getVariantPropsPath(
  companyId: CompanyId,
  variantId: string,
): string {
  return `${getCompanyScopedVariantId(companyId, variantId)}.json`;
}

export function getVariantOutputPath(
  companyId: CompanyId,
  variantId: string,
): string {
  return `renders/${getCompanyScopedVariantId(companyId, variantId)}.mp4`;
}
