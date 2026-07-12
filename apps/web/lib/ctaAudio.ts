import { isCallToActionText } from "./ctaText";

export function textLooksLikeCallToAction(text: string): boolean {
  return isCallToActionText(text);
}

export function narrationGainForText(text: string): number {
  return textLooksLikeCallToAction(text) ? 1.28 : 1;
}
