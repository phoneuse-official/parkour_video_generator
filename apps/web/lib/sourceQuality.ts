import type { SourceQualityResult, SocialSourcePost } from "@/lib/types";

export function gradeSourceQuality(post: SocialSourcePost): SourceQualityResult {
  const text = post.postText.trim();
  const issues: string[] = [];
  if (text.length < 80) {
    issues.push("Source is short; manual review recommended.");
  }
  return {
    grade: text.length >= 160 ? "B" : "C",
    verificationLevel: post.sourceUrl ? "weakVerified" : "rejected",
    sourceType: "evergreen_advice",
    issues,
    warnings: [],
    hardFacts: {
      numbers: text.match(/\b\d[\d,.%$]*\b/g) ?? [],
      namedEntities: [],
      timeAnchors: [],
      sourceUrls: post.sourceUrl ? [post.sourceUrl] : [],
    },
  };
}
