const PAUSED_BRAND_PATTERN = /(?:^|\b)(?:kled|luel|levels(?:\.fyi|fyi)?)(?:\b|$)/i;

export function isPausedBrandText(...values: Array<string | undefined>): boolean {
  return PAUSED_BRAND_PATTERN.test(values.filter(Boolean).join(" "));
}

export function excludePausedBrandHardAds<T extends { label?: string; brand?: string }>(ads: T[]): T[] {
  return ads.filter((ad) => !isPausedBrandText(ad.brand, ad.label));
}
