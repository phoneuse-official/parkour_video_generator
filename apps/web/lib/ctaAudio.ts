export function textLooksLikeCallToAction(text: string): boolean {
  return /\bcomment(?:ing|ed|s)?\b/i.test(text) ||
    /\b(?:alpha|trade)['’]?s?\s+in\s+the\s+comments?\b/i.test(text) ||
    /\b(dm|send|checklist|template|download|link|hop on)\b/i.test(text) ||
    /\b(?:use|with|enter|promo|discount)\s+code\b/i.test(text);
}

export function narrationGainForText(text: string): number {
  return textLooksLikeCallToAction(text) ? 1.28 : 1;
}
