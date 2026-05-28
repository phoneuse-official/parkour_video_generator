import "server-only";

import crypto from "node:crypto";
import type { CompanyConfig } from "@/config/brand";
import type { BridgeDecision, BridgePlan } from "@/lib/discovery/types";
import type { SocialSourcePost } from "@/lib/types";

export async function planBridge(
  post: SocialSourcePost,
  company: CompanyConfig,
): Promise<BridgeDecision> {
  const id = crypto
    .createHash("sha1")
    .update(`${company.id}:${post.sourceUrl}:${post.postText}`)
    .digest("hex")
    .slice(0, 12);
  const plan: BridgePlan = {
    id,
    companyId: company.id,
    candidateId: id,
    sourcePain: post.postText.slice(0, 160),
    productConnection: company.productHookLine,
    recommendedHook: company.productHookLine,
    payoffLine: company.discountCtaText,
    forcedRiskScore: 0.35,
    judgeReasoning: "Local v1 bridge plan; review before publishing.",
  };
  return { kind: "accepted", plan, bridgeWarning: "Manual review recommended." };
}
