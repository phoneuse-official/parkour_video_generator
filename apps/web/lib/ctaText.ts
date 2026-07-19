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
    `${sentenceStart}${leadIn}(?:comment|dm|download|follow|save|tap|click|visit|search|reply|message|type)\\b`,
    "i",
  );
  if (directAction.test(body)) return true;

  // "drop" is only an audience action with an audience object ("drop a
  // comment", "drop CALL below"). Bare "Drop the budget numbers" is workflow
  // narration — treating it as a CTA rejected every writer draft that used
  // the phrasing. Approved-token forms ("drop CALL") stay covered below.
  const dropAction = new RegExp(
    `${sentenceStart}${leadIn}drop\\b.{0,40}\\b(?:comments?|below|emoji|a follow|that word|your handle|code)\\b`,
    "i",
  );
  if (dropAction.test(body)) return true;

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
