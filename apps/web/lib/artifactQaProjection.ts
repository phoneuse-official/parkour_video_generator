import "server-only";

import {
  listRenderArtifactsByVariant,
  type ArtifactQaStatus,
  type RenderArtifact,
} from "@/lib/renderArtifactStore";
import type { TwelveLabsGateIssue, TwelveLabsGateReport } from "@/lib/types";

export type ArtifactQaProjection = {
  kind: "authoritative" | "missing" | "conflict";
  companyId: string;
  variantId: string;
  artifactId?: string;
  qaStatus?: ArtifactQaStatus;
  gateScore?: number;
  gateDecision?: TwelveLabsGateReport["decision"];
  gateIssues: TwelveLabsGateIssue[];
  readyToPost: boolean;
  message?: string;
};

export function artifactQaPublishBlockReason(projection: ArtifactQaProjection): string | null {
  if (projection.kind !== "authoritative") {
    return projection.message ?? "Authoritative artifact QA is unavailable.";
  }
  if (!projection.readyToPost || projection.qaStatus !== "pass") {
    const score = typeof projection.gateScore === "number" ? `, score ${projection.gateScore}` : "";
    return `Authoritative artifact QA is ${projection.qaStatus ?? "unscored"}${score}; publishing is blocked.`;
  }
  return null;
}

function sameIdentifier(left: string | undefined, right: string): boolean {
  return left?.trim().toLowerCase() === right.trim().toLowerCase();
}

function authoritativeProjection(
  artifact: RenderArtifact,
  companyId: string,
  variantId: string,
): ArtifactQaProjection {
  const readyToPost = artifact.readyToPost && artifact.qaStatus === "pass" &&
    typeof artifact.gateScore === "number" && artifact.gateScore >= 85;
  return {
    kind: "authoritative",
    companyId,
    variantId,
    artifactId: artifact.id,
    qaStatus: artifact.qaStatus,
    gateScore: artifact.gateScore,
    gateDecision: artifact.gateDecision,
    gateIssues: artifact.gateIssues,
    readyToPost,
  };
}

export function selectArtifactQaProjection(
  artifacts: RenderArtifact[],
  companyId: string,
  variantId: string,
): ArtifactQaProjection {
  const matches = artifacts.filter((artifact) =>
    sameIdentifier(artifact.companyId, companyId) && sameIdentifier(artifact.variantId, variantId));
  const active = matches.filter((artifact) => artifact.qaStatus !== "superseded");
  if (active.length === 1) return authoritativeProjection(active[0], companyId, variantId);
  if (active.length > 1 || matches.length > 1) {
    return {
      kind: "conflict",
      companyId,
      variantId,
      gateIssues: [],
      readyToPost: false,
      message: "Multiple authoritative artifact rows match this rendered variant.",
    };
  }
  if (matches.length === 1) return authoritativeProjection(matches[0], companyId, variantId);
  return {
    kind: "missing",
    companyId,
    variantId,
    gateIssues: [],
    readyToPost: false,
    message: "This rendered variant is not indexed in the authoritative artifact registry.",
  };
}

export function resolveArtifactQaProjection(companyId: string, variantId: string): ArtifactQaProjection {
  const candidates = listRenderArtifactsByVariant(companyId.trim(), variantId.trim());
  return selectArtifactQaProjection(candidates, companyId, variantId);
}
