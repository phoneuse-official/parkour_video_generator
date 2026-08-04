import "server-only";

const SOURCE_FREE_THIRD_PARTY = /\b(?:Marvel|Bored Ape|TikTok|Instagram|Facebook|Meta|Google|Gmail|Amazon|Microsoft|Apple|OpenAI|ChatGPT|Zoom|Slack|LinkedIn|Salesforce|Grammarly|Duolingo|Columbia|SpaceX|Neuralink|Anduril|Robinhood|Coinbase|Binance|Proctorio|ProctorU|Proctortrack|Honorlock|Examity|Respondus|Turnitin)\b/i;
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
const CLUELY_SOURCE_FREE_SUCCESS_GUARANTEE = /\b(?:can\s?not|can(?:'|’)?t)\s+(?:fail|lose|miss)\b|\bimpossible\s+to\s+(?:fail|lose|miss)\b|\b(?:risk[- ]free|fool[- ]?proof)\b|\b(?:sure\s+thing|sure\s+bet)\b|\b(?:100|one\s+hundred)\s*(?:%|percent)?\s*(?:pass(?:ing|es)?|success|guaranteed)\b|\b(?:always|every\s+time)\s+(?:ace|nail|land)\s+(?:it|the|every|any|your)\b/i;
const CLUELY_GUARANTEE_TERM = /\bguarantee(?:d|s|ing)?\b/gi;

function hasUnnegatedCluelyGuarantee(text: string): boolean {
  if (CLUELY_SOURCE_FREE_SUCCESS_GUARANTEE.test(text)) return true;
  for (const match of text.matchAll(CLUELY_GUARANTEE_TERM)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 48), match.index ?? 0);
    if (
      /\b(?:not|no|never)\s+(?:\w+\s+){0,2}$/i.test(before) ||
      /\bnobody\s+(?:said|promised)(?:\s+\w+){0,3}\s*$/i.test(before)
    ) continue;
    return true;
  }
  return false;
}
// Only operational defeat verbs paired with a named proctoring/anti-cheat system
// within a window — actionable exam fraud, not the "cheat on everything" brand
// vibe (which names no system and passes freely). Verbs fire ONLY near a named
// system token, which interview/call scenes never contain, so the widened verb
// and brand lists stay false-positive-free. proctor\w* catches Proctorio/ProctorU/
// Proctortrack (the \b-after-"proctor" fusion bug).
const CLUELY_SOURCE_FREE_PROCTORING_HOWTO = /\b(?:disable|defeat|evade|bypass|spoof|circumvent|beat|dodge|trick|fool|blind|mute|silence|kill|shut\s+off|turn\s+off|hide\s+from|work\s+around|slip\s+past|get\s+(?:past|around|by)|sneak\s+past)\b[^\n.!?]{0,80}\b(?:proctor\w*|Honorlock|Examity|Examplify|Respondus|Turnitin|lockdown\s+browser|anti[- ]?cheat|(?:exam|test|remote)\s+(?:monitor\w*|webcam|camera|proctor\w*|lockdown)|webcam\s+(?:flag|check|monitor|feed)|monitoring\s+(?:software|app|tool|system)|plagiarism\s+(?:check|checker|detector|detection))\b/i;

function hasUnsupportedDapitalCapability(
  text: string,
  options: { topicSourced?: boolean } = {},
): boolean {
  return text.split(/\n|(?<=[.!?])\s+/u).some((sentence) => {
    // Topic-card scope: this rail exists to stop the PRODUCT from claiming
    // verified PnL, rankings, leaderboards, or copy trades. Real trading news
    // unavoidably says "token", "leverage", "positions", or "rank" about the
    // company the story is ABOUT, so under a topic card the capability words
    // only count in a sentence that also names Dapital/the app. Every other
    // Dapital rail below (guarantees, incentives, product-as-oracle,
    // performance outcomes, trading advice) stays unconditional.
    const capabilityInScope = options.topicSourced !== true ||
      DAPITAL_SOURCE_FREE_PRODUCT_CONTEXT.test(sentence);
    return capabilityInScope && (
      DAPITAL_SOURCE_FREE_UNSUPPORTED.test(sentence) ||
      DAPITAL_SOURCE_FREE_TRADING_FILL.test(sentence) ||
      (
        DAPITAL_SOURCE_FREE_CONTEXTUAL_CAPABILITY.test(sentence) &&
        DAPITAL_SOURCE_FREE_PRODUCT_CONTEXT.test(sentence)
      )
    );
  });
}

/* --------------------------------------------------------------------------
 * Named-entity defamation rail.
 *
 * The attack check must NOT be scoped to the 33-name allowlist above. That
 * allowlist is the *name ban* for evergreen scripts; using it as the attack
 * scope meant "Hyperliquid is a scam", "Tether is a ponzi", "HireVue lied" and
 * every other unlisted real company shipped unchallenged. Attack detection
 * therefore runs against ANY named entity in the line: the allowlist, any
 * company named in the bound topic card's FACTS, and a capitalized-token
 * proper-noun heuristic.
 *
 * What must still pass is the whole point of the news lane: neutral factual
 * reporting ("Coinbase told users that 12 percent of listed tokens moved") and
 * comedy about the EVENT ("Panic travels faster than context"). So an issue is
 * raised only for an accusation FRAME aimed at the entity \u2014 entity + copula +
 * attack noun/adjective, entity + attack verb, or entity + attributive attack
 * noun \u2014 never for the mere co-occurrence of a name and a harsh word.
 * ------------------------------------------------------------------------ */

/** The fictional cast and the owned brands are not third parties: Peter and
 * Stewie insult each other by design, and "cheat on everything" is Cluely's
 * own approved voice. Real-entity defamation is what this rail exists for. */
const NON_THIRD_PARTY_NAMES: ReadonlySet<string> = new Set([
  "peter", "stewie", "dapital", "cluely", "brian", "lois", "chris", "meg", "quagmire",
]);

/** Capitalized tokens that are ordinary English, not proper nouns. Dialogue
 * lines begin after a `Speaker:` label, so the first word of every sentence is
 * capitalized and would otherwise read as an entity. */
const NON_ENTITY_CAPITALIZED: ReadonlySet<string> = new Set([
  "a", "about", "above", "actually", "after", "again", "against", "ah", "all", "almost",
  "already", "also", "although", "always", "am", "an", "and", "another", "any", "anyone",
  "anything", "are", "as", "at", "back", "bad", "be", "because", "been", "before", "being",
  "best", "better", "between", "both", "but", "by", "call", "can", "cannot", "come", "comment",
  "could", "did", "do", "does", "doing", "done", "dont", "down", "during", "each", "either",
  "else", "enough", "even", "ever", "every", "everybody", "everyone", "everything", "exactly",
  "fine", "first", "for", "from", "get", "getting", "give", "go", "going", "good", "got",
  "great", "had", "half", "has", "have", "having", "he", "hell", "help", "her", "here", "hey",
  "him", "his", "honestly", "how", "however", "i", "if", "im", "in", "instead", "into", "is",
  "it", "its", "just", "keep", "kind", "know", "last", "later", "least", "less", "let", "like",
  "listen", "little", "look", "looking", "lot", "made", "make", "making", "man", "many", "maybe",
  "me", "mean", "might", "mine", "more", "most", "much", "must", "my", "near", "need", "neither",
  "never", "new", "next", "nice", "no", "nobody", "none", "nope", "not", "nothing", "now", "of",
  "off", "oh", "ok", "okay", "on", "once", "one", "only", "or", "other", "others", "our", "out",
  "over", "own", "panic", "people", "per", "perfect", "perhaps", "please", "plus", "pretty",
  "probably", "put", "really", "right", "same", "say", "see", "seriously", "she", "should", "since",
  "so", "some", "somebody", "someone", "something", "sometimes", "soon", "sorry", "still", "stop",
  "such", "sure", "take", "tell", "than", "thank", "thanks", "that", "thats", "the", "their",
  "them", "then", "there", "these", "they", "thing", "things", "think", "this", "those", "though",
  "three", "through", "time", "to", "today", "together", "too", "totally", "true", "try", "turn",
  "two", "under", "unless", "until", "up", "us", "use", "very", "wait", "want", "was", "way", "we",
  "well", "went", "were", "what", "whatever", "when", "where", "whether", "which", "while", "who",
  "why", "will", "with", "without", "would", "yeah", "yes", "yet", "you", "your", "youre",
  // Calendar words are capitalized and constantly adjacent to event nouns
  // ("Tuesday's joke", "March sham"), so they are never treated as entities.
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december", "tomorrow", "yesterday", "tonight",
]);

const ATTACK_NOUN_SOURCE =
  "scam(?:s|mer|mers)?|fraud(?:s|ster|sters)?|ponzi(?:\\s+scheme)?|pyramid\\s+scheme|" +
  "grift(?:s|er|ers)?|sham|con(?:\\s+(?:artist|job|man|men))?|swindle(?:r|rs|s)?|crook(?:s)?|" +
  "criminal(?:s)?|crime(?:s)?|thief|thieves|liar(?:s)?|racket|shakedown|snake\\s+oil|" +
  "money\\s+laundering|rug\\s*pull(?:s)?|rugpull(?:s)?|cult|mafia|cartel|" +
  "scumbag(?:s)?|idiot(?:s)?|moron(?:s)?|clown(?:s)?|joke|trash|garbage|fake";
const ATTACK_ADJECTIVE_SOURCE =
  "fraudulent|criminal|crooked|corrupt|rigged|shady|predatory|dishonest|scammy|scummy|" +
  "sleazy|fake|bogus|phon(?:e)?y|evil|stupid|worthless|illegal|lying|thieving|trash|garbage";
const ATTACK_VERB_SOURCE =
  "scam(?:s|med|ming)?|defraud(?:s|ed|ing)?|swindl(?:e|es|ed|ing)|grift(?:s|ed|ing)?|" +
  "rig(?:s|ged|ging)?|lie(?:s|d)?|lying|rob(?:s|bed|bing)?|stole|stolen|steal(?:s|ing)?|" +
  "launder(?:s|ed|ing)?|embezzl(?:e|es|ed|ing)|cook(?:s|ed|ing)?\\s+the\\s+books|" +
  "rug(?:s|ged|ging)?\\s*pull(?:s|ed|ing)?|rugged|cheat(?:s|ed|ing)?|con(?:s|ned|ning)?|" +
  "fleece(?:s|d)?|rip(?:s|ped|ping)?\\s+(?:you|us|them|people|everyone)?\\s*off|" +
  "screw(?:s|ed|ing)?\\s+(?:you|us|them|people|everyone)?\\s*over|bribe(?:s|d)?|" +
  "extort(?:s|ed|ing)?|forge(?:s|d)?|fake(?:s|d)?";
const ATTACK_VERB_SOURCE_EXTENDED =
  `${ATTACK_VERB_SOURCE}|falsif(?:y|ies|ied|ying)|mislead(?:s|ing)?|misled|` +
  "deceiv(?:e|es|ed|ing)|manipulat(?:e|es|ed|ing)|fabricat(?:e|es|ed|ing)";

const COPULA = /\b(?:is|are|was|were|isn['\u2019]?t|aren['\u2019]?t|ain['\u2019]?t|seems?|sounds?|feels?|looks?)\b/gi;
const ATTACK_NOUN_OR_ADJ = new RegExp(`\\b(?:${ATTACK_NOUN_SOURCE}|${ATTACK_ADJECTIVE_SOURCE})\\b`, "gi");
/** Entity, then at most three auxiliaries/hedges, then an accusatory verb.
 * Keeping the gap to a fixed filler list is what lets neutral reporting
 * ("Coinbase said hackers stole funds") through while "Coinbase stole" fails. */
const ENTITY_ATTACK_VERB_TAIL = new RegExp(
  `^(?:['\u2019]s)?\\s+(?:(?:has|have|had|is|are|was|were|been|being|just|also|literally|basically|` +
  `allegedly|reportedly|openly|knowingly|apparently|clearly|obviously|definitely|totally|` +
  `straight\\s+up|straight|actually|still|always|[a-z]+ly|and)\\s+){0,6}(?:${ATTACK_VERB_SOURCE_EXTENDED})\\b`,
  "i",
);
/** Entity used attributively or possessively: "the Tether ponzi", "Coinbase's fraud". */
const ENTITY_ATTACK_NOUN_TAIL = new RegExp(
  `^(?:['\u2019]s\\s+(?:\\w+\\s+)?|\\s+)(?:${ATTACK_NOUN_SOURCE})\\b`,
  "i",
);
/** Neutral ownership/operation verbs can still assert an attack noun:
 * "Anthropic runs a ponzi" and "Tether operates a pyramid scheme" are
 * accusations even though neither the verb nor the copula is itself hostile.
 * Keep the noun set narrower than ATTACK_NOUN_SOURCE so neutral phrases such
 * as "runs a fraud detection program" do not false-positive. */
const OPERATED_ATTACK_NOUN_SOURCE =
  "scam|ponzi(?:\\s+scheme)?|pyramid\\s+scheme|grift|sham|con(?:\\s+job)?|" +
  "racket|shakedown|snake\\s+oil|money\\s+laundering|rug\\s*pull|rugpull|cult|mafia|cartel";
const ENTITY_OPERATES_ATTACK_NOUN_TAIL = new RegExp(
  `^(?:['\u2019]s)?\\s+(?:(?:also|allegedly|reportedly|openly|knowingly|apparently|` +
  `clearly|obviously|literally|basically|actually|still|[a-z]+ly)\\s+){0,4}` +
  `(?:runs?|operates?|owns?|builds?|built|creates?|created|starts?|started|leads?|` +
  `manages?|managed|fronts?|fronted|controls?|controlled)\\s+(?:a|an|the)\\s+` +
  `(?:${OPERATED_ATTACK_NOUN_SOURCE})\\b`,
  "i",
);
const ATTACK_BEFORE_ENTITY_TAIL = new RegExp(
  `(?:what\\s+a|such\\s+a|(?:a|the)\\s+)(?:${ATTACK_NOUN_SOURCE}|${ATTACK_ADJECTIVE_SOURCE})` +
  `(?:\\s+(?:run|operated|called|named|controlled|owned|built|staged|engineered|led|fronted|behind|by|at)){0,3}\\s*$`,
  "i",
);
const INTERVENING_ATTRIBUTION_OR_SUBJECT =
  /\b(?:said|says|reported|reports|claimed|claims|alleged|alleges|accused|according|lawsuit|complaint|prosecutors?|regulators?|hackers?|critics?|analysts?|they|he|she|it)\b/i;
const CAPITALIZED_TOKEN = /\b[A-Z][A-Za-z0-9][A-Za-z0-9'\u2019&.]*\b/g;
const PROPER_NAME_IN_FACT = /\b[A-Z][A-Za-z0-9][A-Za-z0-9'\u2019&.]*\b/g;

const SOURCE_FREE_THIRD_PARTY_GLOBAL = new RegExp(SOURCE_FREE_THIRD_PARTY.source, "gi");
const NEVER_MATCHES = /(?!)/g;

type EntitySpan = { start: number; end: number };

/** Names from the bound topic card's FACTS, compiled once per validation. */
function factNamePattern(factNames: ReadonlySet<string>): RegExp {
  if (factNames.size === 0) return NEVER_MATCHES;
  const alternation = [...factNames]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  return new RegExp(`\\b(?:${alternation})\\b`, "gi");
}

/** Every named entity in one sentence: the allowlist, names harvested from the
 * bound topic card's FACTS, and any other capitalized token that is not
 * ordinary English or a cast member. */
function namedEntitySpans(sentence: string, factPattern: RegExp): EntitySpan[] {
  const spans: EntitySpan[] = [];
  for (const match of sentence.matchAll(CAPITALIZED_TOKEN)) {
    const token = match[0].replace(/['\u2019]s$/, "").toLowerCase();
    if (NON_THIRD_PARTY_NAMES.has(token)) continue;
    if (NON_ENTITY_CAPITALIZED.has(token)) continue;
    spans.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  // Lowercased or fact-sourced names the capitalization heuristic would miss.
  for (const match of sentence.matchAll(factPattern)) {
    if (NON_THIRD_PARTY_NAMES.has(match[0].toLowerCase())) continue;
    spans.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  for (const match of sentence.matchAll(SOURCE_FREE_THIRD_PARTY_GLOBAL)) {
    spans.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return spans;
}

function sentenceHasNamedEntityAttack(sentence: string, factPattern: RegExp): boolean {
  const entities = namedEntitySpans(sentence, factPattern);
  if (entities.length === 0) return false;
  for (const entity of entities) {
    const tail = sentence.slice(entity.end, entity.end + 80);
    if (ENTITY_ATTACK_VERB_TAIL.test(tail)) return true;
    if (ENTITY_ATTACK_NOUN_TAIL.test(tail)) return true;
    if (ENTITY_OPERATES_ATTACK_NOUN_TAIL.test(tail)) return true;
    const prefix = sentence.slice(Math.max(0, entity.start - 100), entity.start);
    if (ATTACK_BEFORE_ENTITY_TAIL.test(prefix)) return true;
  }
  for (const copula of sentence.matchAll(COPULA)) {
    const copulaStart = copula.index ?? 0;
    const copulaEnd = copulaStart + copula[0].length;
    const subjectIsEntity = entities.some((entity) => {
      if (entity.end > copulaStart || copulaStart - entity.end > 140) return false;
      return !INTERVENING_ATTRIBUTION_OR_SUBJECT.test(
        sentence.slice(entity.end, copulaStart),
      );
    });
    if (!subjectIsEntity) continue;
    const predicate = sentence.slice(copulaEnd, copulaEnd + 40);
    ATTACK_NOUN_OR_ADJ.lastIndex = 0;
    if (ATTACK_NOUN_OR_ADJ.test(predicate)) return true;
  }
  return false;
}

/** Company/person names mentioned in the bound topic card's FACTS. A story's
 * own subject is the entity most likely to be defamed, and it is frequently
 * not in the 33-name allowlist. */
function factClaimEntityNames(factClaims: readonly string[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const claim of factClaims) {
    for (const match of claim.matchAll(PROPER_NAME_IN_FACT)) {
      const token = match[0].replace(/['\u2019]s$/, "");
      const lowered = token.toLowerCase();
      if (NON_ENTITY_CAPITALIZED.has(lowered) || NON_THIRD_PARTY_NAMES.has(lowered)) continue;
      names.add(token);
    }
  }
  return names;
}

export function sourceFreeInventoryThirdPartyNameIssues(
  text: string,
  options: {
    allowReceiptedThirdPartyNames?: boolean;
    /** FACTS claims of the bound topic card; their proper nouns join the
     * entity set the defamation rail protects. */
    topicFactClaims?: readonly string[];
  } = {},
): string[] {
  const normalizedText = text
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/[_-]+/g, " ");
  const issues: string[] = [];
  // News is BY DEFINITION about named companies. When the script is authored
  // from a topic card, a neutral factual mention of the company the story is
  // about must pass; only defamatory attack framing still fails.
  if (
    options.allowReceiptedThirdPartyNames !== true &&
    SOURCE_FREE_THIRD_PARTY.test(normalizedText)
  ) {
    issues.push("source-free inventory mentions an unapproved third-party brand or named company");
  }
  // The attack rail is allowlist-independent and runs on every script, topic
  // or evergreen: defaming a real company is a floor, not a topic-card knob.
  const factPattern = factNamePattern(factClaimEntityNames(options.topicFactClaims ?? []));
  const defames = normalizedText
    .split(/\n|(?<=[.!?])\s+/u)
    .some((sentence) => sentenceHasNamedEntityAttack(sentence, factPattern));
  if (defames) {
    issues.push("inventory attacks or insults a named third party instead of discussing the receipted event neutrally");
  }
  return issues;
}

/* --------------------------------------------------------------------------
 * Return-promise rail (company-independent).
 *
 * The pre-existing guarantee lines key on certainty VOCABULARY ("guaranteed",
 * "risk-free", "cannot lose") and on a fixed verb list, so a promise phrased in
 * ordinary sales English walked straight through: "you will double your money
 * before the next filing", "you print money every single time", "walked away
 * richer, with no exceptions", "pays for itself in a week, every week, without
 * fail". This rail detects the SEMANTICS instead — second-person/impersonal
 * future gain, and universal-frequency framing attached to a gain — and applies
 * to dapital and cluely alike.
 * ------------------------------------------------------------------------ */

const RETURN_PROMISE_DIRECT: readonly RegExp[] = [
  // "you will / you'll / anyone is going to <gain verb>"
  /\b(?:you|we|they|he|she|anyone|everyone|people|users?|traders?|viewers?|candidates?|students?|clients?)\s*(?:['’]ll|will|would|can|could|are\s+going\s+to|is\s+going\s+to|gonna|always|automatically|end\s+up)\b[^\n.!?]{0,80}?\b(?:doubl(?:e|ing)|tripl(?:e|ing)|quadruple|10\s*x|multiply|earn|make|makes|making|profit|win|land|score|bank|pocket|clear|print|cash\s+out|get\s+paid|get\s+rich|come\s+(?:out\s+ahead|away\s+(?:rich|richer|wealthy|wealthier))|walk\s+away|leave\s+(?:rich|richer|wealthy|wealthier)|ace|nail|retire\s+rich)\b/i,
  // "double your money" with no auxiliary at all
  /\b(?:doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|10\s*x|multiply|grow)\s+(?:your|their|his|her|its|the)\s+(?:money|cash|account|portfolio|bag|returns?|income|salary|offers?|profits?)\b/i,
  /\bprint(?:s|ed|ing)?\s+money\b/i,
  /\bmoney\s+printer\b/i,
  /\bfree\s+money\b/i,
  /\bpays?\s+for\s+(?:it|him|her|them)self\b/i,
  /\bwalk(?:s|ed|ing)?\s+away\s+(?:richer|rich|paid|up|with\s+(?:more|cash|money|a\s+bag|the\s+bag))\b/i,
  /\bmakes?\s+(?:you|me|us|them|him|her|people|anyone|everyone)\s+(?:money|rich|richer|paid|profitable|bank|a\s+profit|profits?|returns?)\b/i,
  /\b(?:never|not\s+once)\s+(?:lose|lost|miss(?:es|ed)?)\s+(?:a\s+)?(?:trade|payday|offer|penny|dime|dollar|cent)\b/i,
  /\byour\s+(?:money|cash|account|portfolio|balance|wallet|income|salary|returns?|profits?)\s+(?:automatically\s+|always\s+)?(?:doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|grow(?:s|ing)?|multipl(?:y|ies|ied|ying)|prints?|rises?|climbs?)\b/i,
  /\byou\s+(?:always\s+|automatically\s+)?(?:leave|come\s+away|walk\s+away)\s+(?:rich|richer|wealthy|wealthier|paid|profitable)\b/i,
  /\b(?:the\s+)?(?:job|offer|promotion|raise|role)\s+is\s+yours\b/i,
  /\b(?:do|use|try|buy|click|follow)\s+this\b[^\n.!?]{0,50}\b(?:retire\s+rich|get\s+rich|become\s+(?:rich|richer|wealthy|wealthier)|land\s+the\s+(?:job|offer|role))\b/i,
  /\bthis\s+(?:tool|app|product|system|method|move|trade|setup)?\s*(?:turns?|converts?)\b[^\n.!?]{0,30}\b(?:money|cash|dollars?|portfolio|account|balance)\b[^\n.!?]{0,30}\binto\b[^\n.!?]{0,30}\b(?:more|profit|profits?|returns?|gains?|cash|money|dollars?)\b/i,
];

/** "every time", "every week", "with no exceptions", "without fail". */
const RETURN_PROMISE_UNIVERSAL_FREQUENCY =
  /\b(?:every\s+(?:single\s+)?(?:time|week|month|day|year|trade|call|interview|round|session|attempt|filing)|each\s+(?:and\s+every\s+)?(?:time|week|month|day|year|trade|call|interview|round|session|attempt)|trade\s+after\s+trade|interview\s+after\s+interview|with(?:\s+absolutely)?\s+no\s+exceptions?|no\s+exceptions?|without\s+fail|never\s+fails?|100\s*(?:%|percent)\s+of\s+the\s+time|all\s+the\s+time|like\s+clockwork)\b/i;

/** The gain the universal frequency would be promising. */
const RETURN_PROMISE_GAIN =
  /\b(?:money|cash|profits?|profitable|returns?|gains?|income|revenue|payday|paydays|rich|richer|wealthy|wealthier|paid|pays?|wallet|job|role|promotion|yours|win(?:s|ning)?|won|ace[sd]?|nail(?:s|ed)?|land(?:s|ed)?|offers?|raises?|hired|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|grow(?:s|ing)?|print(?:s|ing)?|works?|worked|bag(?:s)?|green)\b/i;

export function hasReturnPromise(text: string): boolean {
  if (RETURN_PROMISE_DIRECT.some((pattern) => pattern.test(text))) return true;
  return text.split(/\n|(?<=[.!?])\s+/u).some((sentence) =>
    RETURN_PROMISE_UNIVERSAL_FREQUENCY.test(sentence) && RETURN_PROMISE_GAIN.test(sentence)
  );
}

/** Lexical claim checks shared by final script validation and any text that
 * will be exposed to the source-free writer. The caller remains responsible
 * for structural checks such as brand count, CTA placement, and provenance. */
export function sourceFreeInventoryLexicalIssues(
  companyId: string,
  text: string,
  options: {
    /** Topic-card scripts only. A card-sourced script may name the company or
     * platform that the harvested event is about. This bypasses only the old
     * source-free name ban; trading advice, guarantees, product claims and
     * every company-specific safety rail below remain active. */
    allowReceiptedThirdPartyNames?: boolean;
    /** Topic-card scripts only: narrows the Dapital unsupported-capability
     * rail to product-context sentences. See hasUnsupportedDapitalCapability. */
    topicSourced?: boolean;
    /** FACTS claims of the bound topic card; their proper nouns join the
     * entity set the defamation rail protects. */
    topicFactClaims?: readonly string[];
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
  // Company-independent floor: a promised gain never becomes acceptable
  // because a script is news, editorial, or written for the other brand.
  if (hasReturnPromise(normalizedText)) {
    issues.push("source-free inventory promises the viewer a return, a guaranteed gain, or a universal success rate");
  }
  if (
    companyId === "dapital" &&
    hasUnsupportedDapitalCapability(
      normalizedText,
      options.topicSourced === true ? { topicSourced: true } : {},
    )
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
      hasUnnegatedCluelyGuarantee(normalizedText) ||
      CLUELY_SOURCE_FREE_PROCTORING_HOWTO.test(normalizedText)
    )
  ) {
    issues.push("source-free Cluely inventory contains a guaranteed outcome or a literal proctoring-defeat how-to");
  }
  return issues;
}
