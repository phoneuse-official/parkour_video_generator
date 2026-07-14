import "server-only";

const SOURCE_FREE_THIRD_PARTY = /\b(?:Marvel|Bored Ape|TikTok|Instagram|Facebook|Meta|Google|Amazon|Microsoft|Apple|OpenAI|Zoom|Slack|Columbia|SpaceX|Neuralink|Anduril|Robinhood|Coinbase|Binance)\b/i;
const DAPITAL_SOURCE_FREE_UNSUPPORTED = /\b(?:verified|performance(?:-?ranked)?|pnl|receipts?|positions?|trade history|trading history|actual trades?|real trading posts?|printed green|every timezone|all timezones|only place|bridge to alpha|alpha|rank(?:s|ed|ing)?|leaderboard|creator earnings?|leverage|private[- ]market|copy trades?|timestamps?)\b/i;
const DAPITAL_SOURCE_FREE_CONTEXTUAL_CAPABILITY = /\bentries\b/i;
const DAPITAL_SOURCE_FREE_PRODUCT_CONTEXT = /\b(?:Dapital|app|product|platform|feed|tool|service)\b/i;
const DAPITAL_SOURCE_FREE_TRADING_FILL = /\b(?:(?:orders?|trades?|positions?|executions?)\s+(?:(?:gets?|got|is|are|was|were|being|has|have|had)\s+)?filled|filled\s+(?:orders?|trades?|positions?|executions?)|(?:my|your|our|their|his|her)\s+fills?|(?:trade|order|position|execution)\s+fills?|(?:Dapital|app|product|platform|feed)\b[^\n.!?]{0,60}\b(?:fills?|filled)\b(?!\s+(?:(?:the|a|my|your|our|their)\s+)?(?:room|screen|blank|sentence|form)\b)|(?:fills?|filled)\b(?!\s+(?:(?:the|a|my|your|our|their)\s+)?(?:room|screen|blank|sentence|form)\b)[^\n.!?]{0,60}\b(?:Dapital|app|product|platform|feed))\b/i;
const DAPITAL_SOURCE_FREE_NAMED_MARKET_ENTITY = /\b(?:Bitcoin|Ethereum|Solana|Dogecoin|Cardano|Avalanche|Hyperliquid|Sui|Toncoin|Chainlink|Litecoin|Polkadot|Nvidia|Micron|Kioxia|Samsung|Western Digital|Sandisk|SK hynix|Tesla|GameStop|Jerome Powell|Federal Reserve|Wall Street|Seoul|Tokyo|Shanghai|Hong Kong|Singapore|London|New York|Chicago|Korea|Korean|Japan|Japanese|China|Chinese|Europe|European|United States|America|American|Asia|Asian)\b/i;
const DAPITAL_SOURCE_FREE_NAMED_TICKER = /\b(?:BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|SUI|TON|LINK|LTC|DOT|NVDA|MU|TSLA|GME|AMC|Fed|FED|USA|US)\b|\bU\.S\.(?=\s|$)/;
const DAPITAL_SOURCE_FREE_UNNATURAL_COPY = /\bcall(?:ed|ing)?\s+it\s+confident\b/i;
const DAPITAL_SOURCE_FREE_UNSCOPED_EVIDENCE = /\b(?:trends?|facts|data|fresh\s+insight|over\s+time)\b/i;
const DAPITAL_SOURCE_FREE_TRADING_PRESSURE = /\b(?:tips?|hype|hyped|hype[- ]driven|gambler|gambling|dealer|casino|cards?|jump(?:ing)?\s+in)\b|\bcopy(?:ing|ied|ies)?\b.{0,20}\b(?:moves?|trades?|tips?)\b/i;
const DAPITAL_SOURCE_FREE_AGENTIC_MEDIUM = /\b(?:feeds?|timelines?|algorithms?|platforms?)\b(?:['’]s|['’])?(?:\s+[a-z'-]+){0,5}\s+(?:got|gets?|grew|grows?|became|becomes?|turned|turns?|caused|causes?|made|makes?|drove|drives?|pushed|steered|decided|chose|hid|hides?|shredded|faded)\b/i;
const DAPITAL_SOURCE_FREE_QUALITATIVE_CLAIM = /\b(?:seoul|tokyo|korean|japanese)\s+traders?\b|\b(?:real|actual)\s+(?:moves?|trades?|setups?|signals?)\b|\b(?:all|every)\b(?:\s+[a-z'-]+){0,5}\s+(?:accounts?|moves?|posts?|traders?|signals?|setups?)\b|\b(?:hours?|minutes?|days?|weeks?)\s+(?:earlier|before|ahead|ago)\b|\b(?:posted|wrote|shared|published|called)\b.{0,25}\b(?:earlier|ahead|before\s+(?:you|the crowd|your feed|the timeline))\b|\b(?:first|earliest)\b(?:\s+[a-z'-]+){0,4}\s+(?:moves?|posts?|signals?|setups?)\b|\b(?:algo(?:rithm)?|feed|platform)\b.{0,40}\b(?:wants?|keeps?|makes?|hides?|misleads?|rich|poor|lost)\b|\b(?:you|retail|traders?|viewers?|the crowd)\b.{0,35}\b(?:were|was|are|is|get|got)\s+(?:delivered|sent|pushed|steered|herded|trapped)\b.{0,35}\b(?:top|bag|exit|trade|position|schedule|market\s+(?:outcome|move|direction|decision))\b|\b(?:algo(?:rithm)?|feed|timeline|platform|account)\b.{0,35}\b(?:delivered|sent|pushed|steered|herded|trapped)\b.{0,35}\b(?:you|traders?|viewers?|the crowd)\b.{0,35}\b(?:top|bag|exit|trade|position|schedule|market\s+(?:outcome|move|direction|decision))\b|\beveryone(?:['’]s|\s+is|\s+was)?\s+(?:runs?|running|operates?|working|reads?|sees?)\b.{0,20}\b(?:delay|late|behind)\b|\bprice\b.{0,30}\b(?:moves?|runs?|jumps?|drops?|rallies?|pumps?)\b|\bsetups?\s+(?:before|hours?|minutes?|earlier)\b/i;
const DAPITAL_SOURCE_FREE_EXTERNAL_SUBJECT = /\b(?:(?:the\s+(?:same\s+)?|that\s+|this\s+|these\s+|those\s+)(?:accounts?|claims?|feeds?|market\s+calls?|posts?|sources?|threads?|timelines?)|(?:accounts|claims|feeds|market\s+calls|posts|sources|threads|timelines))\b/gi;
const DAPITAL_SOURCE_FREE_DATE = /\b(?:yesterday|last\s+(?:night|week|month)|earlier\s+today)\b/gi;
const SOURCE_FREE_PERSONAL_DATED_CONTEXT = /\b(?:I|we)\s+(?:bookmarked|checked|copied|noted|recorded|reviewed|saved|shared|wrote)\b|\b(?:my|our)\s+(?:draft|folder|journal|memory|notes?|tabs?)\b/i;
const DAPITAL_SOURCE_FREE_INCENTIVE_CLAIM = /\bpaid\b(?!\s+(?:(?:close|careful|more)\s+)?attention\b)|\b(?:sponsor(?:s|ed|ing|ship|ships)?|affiliates?|commission(?:s|ed|ing)?|kickbacks?|shills?|incentiv(?:e|es|ed|ing|ize|izes|ized|izing)|promot(?:e|es|ed|ing|ion|ions|ional)|compensat(?:e|es|ed|ing|ion)|monetiz(?:e|es|ed|ing|ation))\b|\b(?:earns?|profits?|gets?|takes?|makes?|receives?)\s+(?:money\s+)?(?:when(?:ever)?|every\s+time|a\s+cut|the\s+cut)\b|\b(?:earns?|makes?|gets?|receives?|takes?)\s+(?:money|income|revenue)\b|\bprofits?\s+from\b|\bfinancially\s+rewarded\b|\breward(?:ed|s|ing)\s+(?:for|when|whenever)\b/i;
const DAPITAL_SOURCE_FREE_PREDICTIVE_CLAIM = /\b(?:rigged|manipulat(?:e|es|ed|ing|ion)|insider|next big|predict(?:s|ed|ing|ion|ions|ive|ively)?|predictab(?:le|ility)|forecast(?:s|ed|ing)?|foresee(?:s|n|ing)?|foresaw)\b|\balways\s+knows?\b|\bknows?\s+(?:what(?:'s|\s+is)?\s+(?:(?:comes?|is\s+coming|happens?)\s+)?next|the\s+next|(?:where|when|how)\s+(?:the\s+)?market\s+(?:goes?|moves?|turns?))\b|\bsees?\s+(?:the\s+)?future\b|\bcalls?\s+the\s+next\s+(?:move|trade|signal|setup)\b|\bahead\s+of\s+(?:the\s+)?(?:crowd|market)\b|\b(?:algo(?:rithm)?|feeds?|timeline|platform)\b.{0,50}\b(?:shows?|surfaces?|flags?|spots?|calls?)\b.{0,30}\b(?:pump|dump|(?:green|red)\s+candle|next\s+move|signal|setup)\b|\b(?:feeds?|timeline|platform|algorithm)\b.{0,50}\b(?:tells?|shows?|gives?|hands?|delivers?)\b.{0,30}\b(?:(?:what|which|when|where|how)\s+(?:asset\s+)?to\s+(?:buy|sell|enter|exit|trade)|(?:next|winning|profitable)\s+(?:move|trade|signal|setup))\b|\b(?:pump|dump|candles?)\b.{0,30}\b(?:before|ahead|early)\b|\bnever\s+miss(?:es|ed|ing)?\b.{0,25}\b(?:next\s+)?(?:market\s+)?(?:move|trade|signal|setup|breakout)\b|\b(?:market|asset|coin|token|price|candles?|BTC|ETH|SOL|Bitcoin|Ethereum|Solana)\b.{0,20}\b(?:is|are)\s+(?:about\s+to|going\s+to)\s+(?:pump|dump|rally|drop|fall|rise|increase|decrease|moon|crash|break\s*out|(?:go|move|trend)\s+(?:up|down|higher|lower))\b|\b(?:market|asset|coin|token|price|BTC|ETH|SOL|Bitcoin|Ethereum|Solana)\b.{0,20}\bwill\s+(?:pump|dump|rally|drop|fall|rise|increase|decrease|moon|crash|break\s*out|(?:go|move|trend)\s+(?:up|down|higher|lower))\b|\b(?:breakout|rally|pump|dump|drop|crash)\s+(?:is|looks)\s+coming\b|\bnext\s+(?:market\s+)?move\s+(?:is|goes?|looks?)\s+(?:up|down|higher|lower)\b/i;
const DAPITAL_SOURCE_FREE_TRADING_ADVICE = /\b(?:catch|chase|ride|grab)\b.{0,35}\b(?:candles?|pump|dump|move|rally|trade|breakout|dip)\b|\b(?:catch|chase|ride|grab)\s+(?:it|them)\b|\b(?:never|always)\s+trade\s+(?:(?:the|a|this|that|your|my)\s+)?(?:market|position|token|coin|stock|setup|signal)\b|\b(?:signal|trade|setup)\s+(?:checklist|playbook|alerts?)\b|\b(?:buy|sell|trade)\s+(?:(?:the|a|this|that|your|my)\s+)?(?:market|trade|position|token|coin|stock|candle|pump|dump|move|dip|rally|breakout)\b|\b(?:buy|sell)\s+(?:now|today|early|before|low(?!-)|high(?!-))\b|\b(?:take|open|close)\s+(?:the|a|this|that|your|my)\s+(?:trade(?!-?off)|position)\b|\b(?:get|jump)\s+(?:in|out)\s+(?:now\s+)?before\s+(?:the\s+)?(?:pump|dump|rally|move|breakout|market|crowd)\b|\b(?:enter|exit|hold)\s+(?:(?:the|a|this|that|your|my)\s+)?(?:trade|position|token|coin|stock)\b|\b(?:go|get)\s+(?:long|short)\b|\b(?:long|short)\s+(?:the|a|this|that|your|my)\s+(?:trade|position|token|coin|stock)\b|\b(?:green|red)\s+candles?\b.{0,30}\b(?:early|before|ahead)\b|\b(?:you|traders?|viewers?)\s+(?:should|must|need\s+to|have\s+to|gotta|better)\s+(?:buy|sell|enter|exit|trade|hold|long|short)\b|\b(?:you|traders?|viewers?)\s+(?:should|must|need\s+to|have\s+to|gotta|better)\s+(?:be|start|keep)\s+(?:buying|selling|entering|exiting|trading|holding)\b/i;
const CLUELY_SOURCE_FREE_UNSUPPORTED = /\b(?:invisible|overlays?|on[- ]screen|screen share|records?|recorded|recording|listens?|listened|listening|sees? (?:your|the) screen|exact answers?|undetect(?:able|ed)?|bypass(?:es|ed|ing)?|proctor(?:ing)?|cheats?|cheating|secret(?:ly)?|hidden|only you can see|feeds? you|captures? audio)\b/i;

function hasDatedExternalClaim(text: string): boolean {
  return text.split(/[\n.!?]+/u).some((sentence) => {
    const subjects = [...sentence.matchAll(DAPITAL_SOURCE_FREE_EXTERNAL_SUBJECT)];
    const dates = [...sentence.matchAll(DAPITAL_SOURCE_FREE_DATE)];
    return subjects.some((subject) => dates.some((date) => {
      const subjectIndex = subject.index ?? 0;
      const dateIndex = date.index ?? 0;
      const start = Math.min(subjectIndex, dateIndex);
      const end = Math.max(
        subjectIndex + subject[0].length,
        dateIndex + date[0].length,
      );
      // A concrete personal note/save action between the external noun and
      // date makes this a bounded memory scene ("the post I shared in my notes
      // last week"). A mere "me" in "the account told me it was right
      // yesterday" does not exempt the outside claim.
      return !SOURCE_FREE_PERSONAL_DATED_CONTEXT.test(sentence.slice(start, end));
    }));
  });
}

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

/** Lexical claim checks shared by final script validation and any text that
 * will be exposed to the source-free writer. The caller remains responsible
 * for structural checks such as brand count, CTA placement, and provenance. */
export function sourceFreeInventoryLexicalIssues(
  companyId: string,
  text: string,
): string[] {
  const issues: string[] = [];
  // Manifest metadata commonly uses snake_case or kebab-case while writer
  // prose uses spaces. Normalize separators so both surfaces hit the exact
  // same lexical policy instead of letting `on_screen` or `chart_move` pass.
  const normalizedText = text.replace(/[_-]+/g, " ");
  if (SOURCE_FREE_THIRD_PARTY.test(normalizedText)) {
    issues.push("source-free inventory mentions an unapproved third-party brand or named company");
  }
  if (
    companyId === "dapital" &&
    hasUnsupportedDapitalCapability(normalizedText)
  ) {
    issues.push("source-free Dapital inventory contains an unsupported capability or performance claim");
  }
  if (
    companyId === "dapital" &&
    (DAPITAL_SOURCE_FREE_NAMED_MARKET_ENTITY.test(normalizedText) || DAPITAL_SOURCE_FREE_NAMED_TICKER.test(normalizedText))
  ) {
    issues.push("source-free Dapital inventory mentions a named market asset, ticker, company, or authority");
  }
  if (
    companyId === "dapital" &&
    (
      DAPITAL_SOURCE_FREE_QUALITATIVE_CLAIM.test(normalizedText) ||
      hasDatedExternalClaim(normalizedText) ||
      DAPITAL_SOURCE_FREE_TRADING_PRESSURE.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_AGENTIC_MEDIUM.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_INCENTIVE_CLAIM.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_PREDICTIVE_CLAIM.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_UNSCOPED_EVIDENCE.test(normalizedText) ||
      DAPITAL_SOURCE_FREE_UNNATURAL_COPY.test(normalizedText)
    )
  ) {
    issues.push("source-free Dapital inventory contains an unsupported qualitative market claim");
  }
  if (companyId === "dapital" && DAPITAL_SOURCE_FREE_TRADING_ADVICE.test(normalizedText)) {
    issues.push("source-free Dapital inventory contains trading advice or action language");
  }
  if (companyId === "cluely" && CLUELY_SOURCE_FREE_UNSUPPORTED.test(normalizedText)) {
    issues.push("source-free Cluely inventory contains an unsupported surveillance, UI, or bypass claim");
  }
  return issues;
}
