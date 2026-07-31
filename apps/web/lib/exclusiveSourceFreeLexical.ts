import "server-only";

const SOURCE_FREE_THIRD_PARTY = /\b(?:Marvel|Bored Ape|TikTok|Instagram|Facebook|Meta|Google|Gmail|Amazon|Microsoft|Apple|OpenAI|ChatGPT|Zoom|Slack|LinkedIn|Salesforce|Grammarly|Duolingo|Columbia|SpaceX|Neuralink|Anduril|Robinhood|Coinbase|Binance|Proctorio|ProctorU|Proctortrack|Honorlock|Examity|Respondus|Turnitin)\b/i;
const SOURCE_FREE_THIRD_PARTY_ATTACK = /\b(?:scam(?:mer)?|fraud(?:ster)?|criminal|crook|liar|idiot|stupid|evil|trash|garbage|rug(?:ged|pull)|steal(?:s|ing)?\s+your)\b/i;
const DAPITAL_SOURCE_FREE_UNSUPPORTED = /\b(?:verified|performance(?:-?ranked)?|pnl|receipts?|positions?|trade history|trading history|actual trades?|real trading posts?|printed green|every timezone|all timezones|only place|bridge to alpha|alpha|rank(?:s|ed|ing)?|leaderboard|creator earnings?|leverage|private[- ]market|copy trades?|timestamps?)\b/i;
const DAPITAL_SOURCE_FREE_CONTEXTUAL_CAPABILITY = /\bentries\b/i;
const DAPITAL_SOURCE_FREE_PRODUCT_CONTEXT = /\b(?:Dapital|app|product|platform|feed|tool|service)\b/i;
const DAPITAL_SOURCE_FREE_TRADING_FILL = /\b(?:(?:orders?|trades?|positions?|executions?)\s+(?:(?:gets?|got|is|are|was|were|being|has|have|had)\s+)?filled|filled\s+(?:orders?|trades?|positions?|executions?)|(?:my|your|our|their|his|her)\s+fills?|(?:trade|order|position|execution)\s+fills?|(?:Dapital|app|product|platform|feed)\b[^\n.!?]{0,60}\b(?:fills?|filled)\b(?!\s+(?:(?:the|a|my|your|our|their)\s+)?(?:room|screen|blank|sentence|form)\b)|(?:fills?|filled)\b(?!\s+(?:(?:the|a|my|your|our|their)\s+)?(?:room|screen|blank|sentence|form)\b)[^\n.!?]{0,60}\b(?:Dapital|app|product|platform|feed))\b/i;
const DAPITAL_SOURCE_FREE_INCENTIVE_CLAIM = /\bpaid\b(?!\s+(?:(?:close|careful|more)\s+)?attention\b)|\b(?:sponsor(?:s|ed|ing|ship|ships)?|affiliates?|commission(?:s|ed|ing)?|kickbacks?|shills?|incentiv(?:e|es|ed|ing|ize|izes|ized|izing)|promot(?:e|es|ed|ing|ion|ions|ional)|compensat(?:e|es|ed|ing|ion)|monetiz(?:e|es|ed|ing|ation))\b|\b(?:earns?|profits?|gets?|takes?|makes?|receives?)\s+(?:money\s+)?(?:when(?:ever)?|every\s+time|a\s+cut|the\s+cut)\b|\b(?:earns?|makes?|gets?|receives?|takes?)\s+(?:money|income|revenue)\b|\bprofits?\s+from\b|\bfinancially\s+rewarded\b|\breward(?:ed|s|ing)\s+(?:for|when|whenever)\b/i;
const DAPITAL_SOURCE_FREE_PERFORMANCE_OUTCOME = /\b(?:I|we|you|he|she|they|Peter|Stewie|Dapital|app|product|tool|service)\b[^\n.!?]{0,40}\b(?:made|earned|booked|locked\s+in|cleared|pulled|posted|delivered)\b[^\n.!?]{0,18}\b(?:a\s+)?(?:profit|returns?|gains?|money)\b|\b(?:I|we|you|he|she|they|Peter|Stewie|Dapital|app|product|tool|service)\b[^\n.!?]{0,40}\b(?:profit(?:ed)?|gained|lost)\s+(?:\$\s*)?\d+(?:[,.]\d+)*(?:\.\d+)?\s*(?:%|percent|x\b|dollars?)?/i;
// Market gossip is intentionally allowed for Dapital. This hard line contains
// only certainty language that turns a character's hot take into a promise.
const DAPITAL_SOURCE_FREE_DETERMINISTIC_CLAIM = /\b(?:always\s+knows?|never\s+miss(?:es|ed|ing)?|sees?\s+(?:the\s+)?future|knows?\s+(?:what(?:['’]s|\s+is)?\s+(?:(?:comes?|is\s+coming|happens?)\s+)?next|the\s+next|(?:where|when|how)\s+(?:the\s+)?market\s+(?:goes?|moves?|turns?)))\b|\bguarantee(?:d|s|ing)?\b|\b(?:risk[- ]free|cannot\s+lose|can['’]t\s+lose)\b|\b(?:profit(?:s|able)?|returns?|gains?|income)\b[^\n.!?]{0,30}\bguarantee(?:d|s|ing)?\b|\b(?:next\s+)?(?:winning|profitable)\s+(?:move|trade|signal|setup)\b/i;
// A feed or timeline may be personified in character gossip. The product may
// not be the authority that predicts a move, chooses a trade, or produces a
// return. Canonical "keep market posts together" copy does not match this.
const DAPITAL_SOURCE_FREE_PRODUCT_MARKET_AUTHORITY = /\b(?:Dapital|(?:(?:the|this|that|my|your|our|their)\s+)?(?:app|product|tool|service))\b[^\n.!?]{0,60}\b(?:predict(?:s|ed|ing)?|forecast(?:s|ed|ing)?|foresee(?:s|n|ing)?|knows?\b[^\n.!?]{0,30}\b(?:what(?:['’]s|\s+is)?\s+next|market|asset|coin|token|price|BTC|ETH|pump|dump|rally|crash|next\s+(?:move|trade|signal|setup))|sees?\s+(?:the\s+)?future|guarantee(?:d|s|ing)?|(?:shows?|surfaces?|flags?|spots?|calls?|recommends?|tells?|gives?|delivers?)\b[^\n.!?]{0,30}\b(?:what|which|when|where|how|buy|sell|enter|exit|trade|pump|dump|rally|crash|profit|returns?|gains?|winning|profitable|signal|setup|next\s+move))\b/i;
const DAPITAL_SOURCE_FREE_TRADING_ADVICE = /\b(?:catch|chase|ride|grab)\b.{0,35}\b(?:candles?|pump|dump|move|rally|trade|breakout|dip)\b|\b(?:catch|chase|ride|grab)\s+(?:it|them)\b|\b(?:never|always)\s+trade\s+(?:(?:the|a|this|that|your|my)\s+)?(?:market|position|token|coin|stock|setup|signal)\b|\b(?:signal|trade|setup)\s+(?:checklist|playbook|alerts?)\b|\b(?:buy|sell|trade)\s+(?:(?:the|a|this|that|your|my)\s+)?(?:market|trade|position|token|coin|stock|candle|pump|dump|move|dip|rally|breakout)\b|\b(?:buy|sell)\s+(?:now|today|early|before|low(?!-)|high(?!-))\b|\b(?:buy|sell|enter|exit|hold|long|short)\s+(?:(?:the|this|that)\s+)?(?:Bitcoin|Ethereum|Solana|Dogecoin|Cardano|Avalanche|Hyperliquid|Sui|Toncoin|Chainlink|Litecoin|Polkadot|Nvidia|Micron|Tesla|GameStop|BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|TON|LINK|LTC|DOT|NVDA|MU|TSLA|GME|AMC)\b|\b(?:take|open|close)\s+(?:the|a|this|that|your|my)\s+(?:trade(?!-?off)|position)\b|\b(?:get|jump)\s+(?:in|out)\s+(?:now\s+)?before\s+(?:the\s+)?(?:pump|dump|rally|move|breakout|market|crowd)\b|\b(?:enter|exit|hold)\s+(?:(?:the|a|this|that|your|my)\s+)?(?:trade|position|token|coin|stock)\b|\b(?:go|get)\s+(?:long|short)\b|\b(?:long|short)\s+(?:the|a|this|that|your|my)\s+(?:trade|position|token|coin|stock)\b|\b(?:green|red)\s+candles?\b.{0,30}\b(?:early|before|ahead)\b|\b(?:you|traders?|viewers?)\s+(?:should|must|need\s+to|have\s+to|gotta|better)\s+(?:buy|sell|enter|exit|trade|hold|long|short)\b|\b(?:you|traders?|viewers?)\s+(?:should|must|need\s+to|have\s+to|gotta|better)\s+(?:be|start|keep)\s+(?:buying|selling|entering|exiting|trading|holding)\b|\b(?:feeds?|timelines?|algorithms?|platforms?)\b[^\n.!?]{0,45}\b(?:tells?|shows?|gives?|hands?|delivers?)\s+(?:you|traders?|viewers?)\b[^\n.!?]{0,25}\b(?:what|which|when|where|how)\b[^\n.!?]{0,15}\bto\s+(?:buy|sell|enter|exit|trade|hold|long|short)\b/i;
// Cluely's real product is a live on-screen assistant that surfaces relevant
// context and answers in real time, and the brand voice ("cheat on everything",
// "undetectable") is intentionally allowed for controversy. The residual hard
// line keeps only two things the brand voice never needs: a guaranteed outcome,
// and a literal operational how-to for defeating a named proctoring/anti-cheat
// system (that is actionable exam fraud, not marketing tone). Named real
// third-party brands stay blocked by SOURCE_FREE_THIRD_PARTY above.
// Only unambiguous guarantees-of-success. Deliberately excludes bare "always
// choke", "always blank", "won't blank again" and similar — those describe the
// character failing or a hopeful personal takeaway, not a product promise.
const CLUELY_SOURCE_FREE_GUARANTEE = /\bguarantee(?:d|s|ing)?\b|\b(?:can\s?not|can(?:'|’)?t)\s+(?:fail|lose|miss)\b|\bimpossible\s+to\s+(?:fail|lose|miss)\b|\b(?:risk[- ]free|fool[- ]?proof)\b|\b(?:sure\s+thing|sure\s+bet)\b|\b(?:100|one\s+hundred)\s*(?:%|percent)?\s*(?:pass(?:ing|es)?|success|guaranteed)\b|\b(?:always|every\s+time)\s+(?:ace|nail|land)\s+(?:it|the|every|any|your)\b/i;
// Only operational defeat verbs paired with a named proctoring/anti-cheat system
// within a window — actionable exam fraud, not the "cheat on everything" brand
// vibe (which names no system and passes freely). Verbs fire ONLY near a named
// system token, which interview/call scenes never contain, so the widened verb
// and brand lists stay false-positive-free. proctor\w* catches Proctorio/ProctorU/
// Proctortrack (the \b-after-"proctor" fusion bug).
const CLUELY_SOURCE_FREE_PROCTORING_HOWTO = /\b(?:disable|defeat|evade|bypass|spoof|circumvent|beat|dodge|trick|fool|blind|mute|silence|kill|shut\s+off|turn\s+off|hide\s+from|work\s+around|slip\s+past|get\s+(?:past|around|by)|sneak\s+past)\b[^\n.!?]{0,80}\b(?:proctor\w*|Honorlock|Examity|Examplify|Respondus|Turnitin|lockdown\s+browser|anti[- ]?cheat|(?:exam|test|remote)\s+(?:monitor\w*|webcam|camera|proctor\w*|lockdown)|webcam\s+(?:flag|check|monitor|feed)|monitoring\s+(?:software|app|tool|system)|plagiarism\s+(?:check|checker|detector|detection))\b/i;

function hasUnsupportedDapitalCapability(text: string): boolean {
  return text.split(/\n|(?<=[.!?])\s+/u).some((sentence) =>
    DAPITAL_SOURCE_FREE_UNSUPPORTED.test(sentence) ||
    DAPITAL_SOURCE_FREE_TRADING_FILL.test(sentence) ||
    (
      DAPITAL_SOURCE_FREE_CONTEXTUAL_CAPABILITY.test(sentence) &&
      DAPITAL_SOURCE_FREE_PRODUCT_CONTEXT.test(sentence)
    )
  );
}

export function sourceFreeInventoryThirdPartyNameIssues(
  text: string,
  options: { allowReceiptedThirdPartyNames?: boolean } = {},
): string[] {
  const normalizedText = text
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/[_-]+/g, " ");
  if (!SOURCE_FREE_THIRD_PARTY.test(normalizedText)) return [];
  if (options.allowReceiptedThirdPartyNames !== true) {
    return ["source-free inventory mentions an unapproved third-party brand or named company"];
  }
  return SOURCE_FREE_THIRD_PARTY_ATTACK.test(normalizedText)
    ? ["inventory attacks or insults a named third party instead of discussing the receipted event neutrally"]
    : [];
}

/** Lexical claim checks shared by final script validation and any text that
 * will be exposed to the source-free writer. The caller remains responsible
 * for structural checks such as brand count, CTA placement, and provenance. */
export function sourceFreeInventoryLexicalIssues(
  companyId: string,
  text: string,
  options: {
    /** Topic-card L3 only. A screenshot-backed topic may name the company or
     * platform that the receipted event is about. This bypasses only the old
     * source-free name ban; trading advice, guarantees, product claims and
     * every company-specific safety rail below remain active. */
    allowReceiptedThirdPartyNames?: boolean;
  } = {},
): string[] {
  const issues: string[] = [];
  // Manifest metadata commonly uses snake_case or kebab-case while writer
  // prose uses spaces. Normalize separators so both surfaces hit the exact
  // same lexical policy instead of letting `on_screen` or `chart_move` pass.
  // NFKC + zero-width strip so full-width lookalikes and inserted joiner chars
  // cannot smuggle a blocked token past these literal patterns.
  const normalizedText = text
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/[_-]+/g, " ");
  issues.push(...sourceFreeInventoryThirdPartyNameIssues(normalizedText, options));
  if (
    companyId === "dapital" &&
    hasUnsupportedDapitalCapability(normalizedText)
  ) {
    issues.push("source-free Dapital inventory contains an unsupported capability or performance claim");
  }
  if (
    companyId === "dapital" &&
    (
      DAPITAL_SOURCE_FREE_INCENTIVE_CLAIM.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_DETERMINISTIC_CLAIM.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_PRODUCT_MARKET_AUTHORITY.test(normalizedText)
    )
  ) {
    issues.push("source-free Dapital inventory contains a deterministic guarantee, incentive, or product market-authority claim");
  }
  if (
    companyId === "dapital" &&
    DAPITAL_SOURCE_FREE_PERFORMANCE_OUTCOME.test(normalizedText)
  ) {
    issues.push("source-free Dapital inventory contains a personal or product performance outcome");
  }
  if (companyId === "dapital" && DAPITAL_SOURCE_FREE_TRADING_ADVICE.test(normalizedText)) {
    issues.push("source-free Dapital inventory contains trading advice or action language");
  }
  if (
    companyId === "cluely" &&
    (
      CLUELY_SOURCE_FREE_GUARANTEE.test(normalizedText) ||
      CLUELY_SOURCE_FREE_PROCTORING_HOWTO.test(normalizedText)
    )
  ) {
    issues.push("source-free Cluely inventory contains a guaranteed outcome or a literal proctoring-defeat how-to");
  }
  return issues;
}
