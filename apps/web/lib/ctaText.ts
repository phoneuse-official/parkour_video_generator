/** Pure CTA classifier shared by script QA, B-roll resolution and Remotion
 * audio. It recognizes an audience action while leaving first-person workflow
 * narration such as "I send the link to my notes" alone. */
export function isCallToActionText(
  text: string,
  approvedTokens: readonly string[] = [],
): boolean {
  const body = text
    .replace(/^(?:Peter|Stewie):\s*/i, "")
    .trim();
  const sentenceStart = String.raw`(?:^|[.!?]\s+)`;
  const leadIn = String.raw`(?:(?:okay|ok|fine|then|so|now|alright|great|please|just|you\s+can|you\s+should)[,:!.-]?\s+)*`;
  const directAction = new RegExp(
    `${sentenceStart}${leadIn}(?:comment|dm|download|follow|save|tap|click|visit|search|reply|message|type|drop)\\b`,
    "i",
  );
  if (directAction.test(body)) return true;

  const resource = String.raw`(?:checklist|template|guide|list|link|repo|resource|watchlist|explainer|workflow|bio)`;
  const resourceAction = new RegExp(
    `${sentenceStart}${leadIn}(?:send|share|give|get|grab|check|open|find|use|enter)\\b.{0,80}\\b${resource}\\b`,
    "i",
  );
  if (resourceAction.test(body)) return true;
  if (/\b(?:link|checklist|template|guide|resource|workflow)\b.{0,32}\b(?:is\s+)?in\s+(?:my|the|our)\s+bio\b/i.test(body)) {
    return true;
  }
  if (/\b(?:use|with|enter|promo|discount)\s+code\b/i.test(body)) return true;
  if (/\b(?:alpha|trade)['’]?s?\s+in\s+the\s+comments?\b/i.test(body)) return true;

  const tokenPattern = approvedTokens
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  if (tokenPattern) {
    const tokenAction = new RegExp(
      `${sentenceStart}${leadIn}(?:use|enter|get|grab|drop|type|reply|message)\\s+(?:code\\s+)?(?:${tokenPattern})\\b`,
      "i",
    );
    if (tokenAction.test(body)) return true;
  }
  return false;
}
