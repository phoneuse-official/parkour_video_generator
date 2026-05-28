import "server-only";

import { getCompanyConfig } from "@/config/brand";
import { planBridge } from "@/lib/bridgePlanner";
import { gradeSourceQuality } from "@/lib/sourceQuality";
import type { CompanyId } from "@/config/brand";
import type { SocialSourcePost, ViralRewriteResponse } from "@/lib/types";

export async function transformSocialPostToScripts(input: {
  companyId: CompanyId;
  post: SocialSourcePost;
}): Promise<ViralRewriteResponse> {
  const company = getCompanyConfig(input.companyId);
  if (!company) {
    throw new Error("Invalid company.");
  }
  const bridge = await planBridge(input.post, company);
  const sourceQuality = gradeSourceQuality(input.post);
  if (bridge.kind === "rejected") {
    return {
      kind: "rejected",
      companyId: company.id,
      originalPost: input.post,
      reason: "forced-bridge",
      bridgePlan: bridge.plan,
      sourceQuality,
    };
  }
  const script = [
    `Peter: ${bridge.plan.recommendedHook}`,
    `Stewie: So the source is basically "${input.post.postText.slice(0, 80).replace(/\s+/g, " ")}..."`,
    `Peter: Exactly. ${bridge.plan.productConnection}`,
    `Stewie: ${bridge.plan.payoffLine}`,
  ].join("\n");
  return {
    kind: "accepted",
    companyId: company.id,
    originalPost: input.post,
    recommendedVariantId: "local-variant-1",
    variants: [
      {
        id: "local-variant-1",
        angle: "local-bridge",
        title: "Local bridge script",
        hook: bridge.plan.recommendedHook,
        script,
        caption: company.defaultManualPost,
        dmTemplate: company.discountCtaText,
        cta: company.discountCtaText,
        visualBeats: [],
        score: 70,
        readyToRender: true,
      },
    ],
    bridgePlan: bridge.plan,
    bridgeWarning: bridge.bridgeWarning,
    sourceQuality,
  };
}
