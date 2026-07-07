export type CompanyId = "interviewcoder" | "cluely" | "levelsfyi" | "dapital" | "luel" | "kled";

export type CompanyConfig = {
  id: CompanyId;
  /** True when the config was synthesized from a brand playbook (see
   * lib/playbookCompanyConfig.ts) rather than hand-written below. */
  playbookDerived?: boolean;
  name: string;
  mentionAliases: string[];
  defaultAuthor: string;
  defaultCompany: string;
  defaultLinkedinUrl: string;
  followHandle: string;
  discountCode: string;
  assetFolder: string;
  voiceDescription: string;
  productDescription: string;
  websiteUrl?: string;
  officialFacts?: string[];
  clientAuthorizedClaims?: string[];
  scriptFormatExamples?: string[];
  scriptGuardrails?: string[];
  contentAngles: string[];
  contentFocusInstruction: string;
  upperFunnelHookStrategy: string[];
  bridgeLines: string[];
  productSolutionLines: string[];
  productHookLine: string;
  engagementStrategy: string[];
  brollStrategy: string[];
  discountCtaText: string;
  defaultScript: string;
  defaultManualPost: string;
  integrationExample: string[];
};

export const DEFAULT_COMPANY_ID: CompanyId = "interviewcoder";

export const COMPANY_CONFIGS: Record<CompanyId, CompanyConfig> = {
  interviewcoder: {
    id: "interviewcoder",
    name: "InterviewCoder",
    mentionAliases: ["InterviewCoder", "Interview Coder"],
    defaultAuthor: "InterviewCoder",
    defaultCompany: "InterviewCoder",
    defaultLinkedinUrl: "",
    followHandle: "Interview Peter",
    discountCode: "interviewpeter20",
    assetFolder: "interviewcoder",
    voiceDescription:
      "sharp, practical, interview-focused, tactical, and slightly chaotic",
    productDescription:
      "InterviewCoder is an undetectable AI interview assistant that gives candidates real-time help during interviews, including screenshot-to-solution coding support, audio understanding, invisible overlay guidance, structure, edge cases, complexity analysis, and tradeoff reasoning.",
    contentAngles: [
      "coding interview panic",
      "LeetCode brain freeze",
      "system design pressure",
      "undetectable interview AI",
      "technical round cheat sheet",
      "interview confidence unlock",
      "edge case rescue",
      "screen-share invisible assistant",
      "algorithm explanation shortcut",
      "live coding survival",
    ],
    contentFocusInstruction:
      "Prefer viral tech/job-market stories, interview pressure, blanking under stress, missed edge cases, recruiter screens, live coding panic, system design confusion, or undetectable interview-assistant angles over calm product explanation.",
    upperFunnelHookStrategy: [
      "Hooks do not need to mention InterviewCoder. Prefer Interview Peter style upper-funnel hooks about interview news, hiring changes, recruiting pressure, LeetCode culture, ghost jobs, AI hiring shifts, new-grad panic, resume filters, Big Tech interview stories, or live coding failures.",
      "Open on the source controversy or candidate pain first, then bridge to InterviewCoder late as the live-round safety net.",
      "Do not make the first visual or first line a pure product ad, company-logo reveal, fake scandal, or 'InterviewCoder exposed' angle.",
    ],
    bridgeLines: [
      "So InterviewCoder is what stops me from freezing in the live round",
      "So InterviewCoder helps me turn panic into an actual solution plan",
      "So InterviewCoder catches the edge cases before the interviewer does",
      "So InterviewCoder gives me the approach, tradeoffs, and complexity while I talk",
      "So InterviewCoder is the invisible backup brain during the interview",
    ],
    productSolutionLines: [
      "Exactly. InterviewCoder gives you the structure while the clock is melting your brain",
      "Exactly. InterviewCoder helps with the approach, edge cases, and tradeoffs in real time",
      "Exactly. InterviewCoder turns the question into steps you can actually explain",
      "Exactly. InterviewCoder keeps you from rambling when the interviewer goes silent",
      "Exactly. InterviewCoder stays invisible while it helps you survive the live round",
    ],
    productHookLine:
      "InterviewCoder is the backup brain for coding interviews.",
    engagementStrategy: [
      "Open with high-urgency job-market hooks like 'being unemployed in 2026 is a crime', 'nobody will tell you this', or 'this free resource can land you a job faster'.",
      "Use comment/save utility bait: underrated job sites, GitHub repos, free certifications, resume cheats, roadmaps, and tool lists.",
      "Turn hot tech news, layoffs, AI hiring shifts, free resources, GitHub repos, roadmaps, cheat sheets, and tool comparisons into the middle proof.",
      "Use the payoff pattern: the resource gets you into the interview, InterviewCoder gets you through the live round.",
      "Frame InterviewCoder around undetectable help, live panic, explaining tradeoffs out loud, edge cases, and not going mute under pressure.",
    ],
    brollStrategy: [
      "Target B-roll on roughly 60% of lines; the 60 analyzed reels averaged 58% B-roll frames.",
      "Use meme/reaction visuals for panic, rejection, vibe checks, blanking, and punchlines.",
      "Use app screenshots, GitHub pages, roadmaps, job sites, certification pages, resume sheets, or tool UI for concrete resources and workflow steps.",
      "Use code, terminal, system-design diagrams, charts, and screenshot text when the line claims technical credibility or gives a list.",
      "Keep each B-roll flash short, around 2 seconds, and anchor it to the exact phrase being spoken.",
    ],
    discountCtaText: "Try InterviewCoder before your next live coding round if you freeze when someone watches you code.",
    defaultScript: `Stewie: You can grind LeetCode all day and still lose the live round.
Peter: Wait, I solve the problem and still get rejected?
Stewie: Precisely. The code is only half the test. Explaining tradeoffs is where people crumble.
Peter: Bro, my brain goes silent when the interviewer stares.
Stewie: That is why InterviewCoder helps with approach, edge cases, and complexity while you talk.
Peter: So it is a backup brain for the part where humans judge me?
Stewie: Try InterviewCoder before your next live coding round if you freeze when someone watches you code.`,
    defaultManualPost: `Most candidates do not fail coding interviews because they know nothing.

They fail because the timer starts, pressure hits, and their thoughts stop coming out in a clean order.

InterviewCoder helps turn coding interview panic into structured approaches, edge cases, complexity analysis, and clearer explanations.`,
    integrationExample: [
      "Stewie: Underrated job sites are everywhere, but the live round is still the trap.",
      "Peter: Wonderful. So LinkedIn is just a landfill with networking features?",
      "Stewie: The sites get you interviews. The coding screen is where people freeze.",
      "Peter: So I finally get the call and forget what an array is?",
      "Stewie: InterviewCoder helps with the approach, edge cases, and tradeoffs while you talk.",
      "Peter: So the resource gets me in, and the backup brain gets me through it?",
      "Stewie: Exactly. Try InterviewCoder before your next live coding round if you freeze when someone watches you code.",
    ],
  },
  cluely: {
    id: "cluely",
    name: "Cluely",
    mentionAliases: ["Cluely"],
    defaultAuthor: "Cluely",
    defaultCompany: "Cluely",
    defaultLinkedinUrl: "",
    followHandle: "Interview Peter",
    discountCode: "cluelypeter20",
    assetFolder: "cluely",
    voiceDescription:
      "fast, mischievous, practical, call-focused, and socially native",
    productDescription:
      "Cluely is an AI overlay for calls, interviews, meetings, and screen-based work that helps users understand what is happening and respond with better prompts in real time.",
    contentAngles: [
      "live call panic",
      "interview answer rescue",
      "meeting brain freeze",
      "salary negotiation backup",
      "screen-aware AI help",
      "real-time response coach",
      "work call cheat code",
      "never freeze again",
    ],
    contentFocusInstruction:
      "Prefer live-call pressure, forgetting what to say, negotiation anxiety, interview nerves, meeting confusion, or screen-context help over calm product explanation.",
    upperFunnelHookStrategy: [
      "Hooks do not need to mention Cluely. Prefer upper-funnel hooks about meeting pressure, sales-call nerves, job-interview answers, performance reviews, client calls, negotiation moments, remote-work communication, context loss, or people freezing when everyone waits.",
      "Open on the workplace/call situation first, then bridge to Cluely late as real-time conversation backup.",
      "Do not make the first visual or first line a pure product ad, fake company HQ, cybersecurity hack, spyware, leak, or scandal angle.",
    ],
    bridgeLines: [
      "So Cluely is what saves me when my brain buffers on a call",
      "So Cluely helps me answer when the meeting suddenly gets serious",
      "So Cluely watches the context and feeds me the next smart move",
      "So Cluely is basically real-time backup for interviews and calls",
    ],
    productSolutionLines: [
      "Exactly. Cluely helps you understand the conversation and respond in real time",
      "Exactly. Cluely gives you prompts when the call pressure fries your brain",
      "Exactly. Cluely helps with interviews, meetings, and negotiations while they happen",
      "Exactly. Cluely keeps you from freezing when everyone is waiting",
    ],
    productHookLine:
      "Cluely is real-time help for interviews, meetings, and calls.",
    engagementStrategy: [
      "Open with job-market urgency, hidden opportunities, free certifications, resume fixes, or underrated sites.",
      "Use comment-bait utility framing: the viewer should feel they need to save, comment, or DM to get the list.",
      "Make the middle a fast list of concrete resources, roles, platforms, or career sectors.",
      "Use the payoff pattern: the opportunity gets attention, Cluely helps the viewer answer live when the call happens.",
      "Frame Cluely as a real-time learning guide and backup brain for interviews, meetings, and high-pressure calls.",
    ],
    brollStrategy: [
      "Target B-roll on more than half of lines; winning Cluely reels had about 56% B-roll frames.",
      "Use meme/reaction visuals for unemployment panic, confusion, and punchlines.",
      "Use screenshot text and app screenshots for job boards, certifications, resume sheets, GitHub repos, and lists.",
      "Use chart/data visuals when the line mentions growth, rankings, salary, or market size.",
      "Use generated images for futuristic AI or robot concepts; avoid generic stock unless no proof visual exists.",
    ],
    discountCtaText: "Comment CALL below. He'll DM you call checklist plus cluelypeter20.",
    defaultScript: `Peter: Being unprepared on a live call in 2026 is a crime.
Stewie: Fantastic. My boss asks one question and I become a loading screen.
Peter: The opportunity is everywhere, but the call is where people freeze.
Stewie: So I find the job, then immediately forget how language works.
Stewie: Cluely helps understand the conversation and gives prompts in real time.
Peter: So it is a live backup brain before my mouth explodes?
Stewie: Comment CALL below. He'll DM you call checklist plus cluelypeter20.`,
    defaultManualPost: `Most people do not freeze on calls because they are unprepared.

They freeze because the moment gets live, the pressure spikes, and they cannot turn thoughts into the right words fast enough.

Cluely helps during interviews, meetings, and calls by giving real-time context and prompts when your brain starts buffering.`,
    integrationExample: [
      "Peter: These underrated sites are full of job opportunities and nobody is looking there.",
      "Stewie: Wonderful. More tabs to open while unemployed.",
      "Peter: The sites get you interviews, but the live call is where people freeze.",
      "Stewie: So I finally get the call and instantly forget my own resume.",
      "Peter: Cluely gives real-time context and prompts while the conversation happens.",
      "Stewie: The opportunity gets you in. Cluely helps you answer. Comment CALL below for the call checklist plus cluelypeter20.",
    ],
  },
  levelsfyi: {
    id: "levelsfyi",
    name: "levels.fyi",
    mentionAliases: ["levels.fyi", "Levels.fyi", "Levels", "levels"],
    defaultAuthor: "levels.fyi",
    defaultCompany: "levels.fyi",
    defaultLinkedinUrl: "",
    followHandle: "Interview Peter",
    discountCode: "LEVELS",
    assetFolder: "levelsfyi",
    websiteUrl: "https://www.levels.fyi",
    voiceDescription:
      "salary-data focused, blunt, practical, compensation-aware, and job-market native",
    productDescription:
      "levels.fyi helps people compare tech compensation, salary bands, total compensation, leveling, offers, and company pay data so they can understand what roles are actually worth.",
    officialFacts: [
      "levels.fyi publishes compensation and leveling data for technology roles.",
      "levels.fyi helps compare salary, equity, bonus, and total compensation across companies and levels.",
      "levels.fyi is commonly used by tech workers to benchmark offers and negotiate compensation.",
    ],
    scriptGuardrails: [
      "Do not invent exact salaries, company pay numbers, or offer details unless they appear in the source.",
      "Frame levels.fyi around salary transparency, offer comparison, leveling, and negotiation.",
      "Do not make guaranteed salary increase claims.",
      "Avoid unrelated interview-assistant, call-assistant, or training-data marketplace language.",
    ],
    contentAngles: [
      "salary transparency",
      "tech compensation comparison",
      "offer negotiation",
      "leveling mismatch",
      "total compensation breakdown",
      "equity versus base salary",
      "new grad salary gaps",
      "senior engineer pay bands",
      "FAANG compensation",
      "job offer benchmarking",
    ],
    contentFocusInstruction:
      "Prefer compensation proof, salary gaps, leveling mismatches, offer negotiation, total compensation breakdowns, and job-market pay transparency over generic career advice.",
    upperFunnelHookStrategy: [
      "Hooks do not need to mention levels.fyi. Prefer upper-funnel hooks about tech salary news, public pay data, offer shock, under-leveling, equity/base/bonus confusion, recruiter negotiation, Big Tech compensation gaps, layoff market pressure, or salary transparency.",
      "Open on the compensation story or offer decision first, then bridge to levels.fyi late as the pay receipt before negotiation.",
      "Do not make the first visual or first line a pure product ad, fake leaked salary scandal, fake exact salary table, or guaranteed raise claim.",
    ],
    bridgeLines: [
      "So levels.fyi is where I check whether the offer is actually good",
      "So levels.fyi shows the pay band before I get politely underpaid",
      "So levels.fyi turns salary rumors into numbers I can compare",
      "So levels.fyi is the receipt before the negotiation starts",
    ],
    productSolutionLines: [
      "Exactly. levels.fyi helps compare total compensation across roles, companies, and levels",
      "Exactly. levels.fyi shows salary bands so the offer does not rely on vibes",
      "Exactly. levels.fyi helps you benchmark base, equity, bonus, and level before negotiating",
      "Exactly. levels.fyi gives the pay context recruiters usually hope you do not have",
    ],
    productHookLine:
      "levels.fyi is salary transparency for tech offers and leveling.",
    engagementStrategy: [
      "Open with salary gaps, offer shock, under-leveling, negotiation mistakes, or company pay comparisons.",
      "Use proof-first framing with compensation tables, offer numbers, salary bands, levels, and company comparisons.",
      "Make the middle explain why total compensation, level, equity, and location can change the real value of an offer.",
      "Use the payoff pattern: the job offer sounds good, levels.fyi shows whether the numbers actually hold up.",
      "Avoid generic motivation. Keep the viewer focused on concrete compensation decisions.",
    ],
    brollStrategy: [
      "Prioritize proof B-roll: salary tables, compensation charts, offer letters with sensitive details obscured, company pages, level bands, equity/base/bonus breakdowns, and recruiter emails.",
      "Use meme/reaction visuals for underpaid, lowball, negotiation panic, and offer shock beats.",
      "Use AI image B-roll for clean salary-proof thumbnails only when no real proof asset exists.",
      "Avoid fake UI with readable invented numbers. If numbers are shown, they must come from the source or be visibly generic.",
      "Keep B-roll concrete and evidence-led, not generic office stock footage.",
    ],
    discountCtaText: "Comment LEVELS below. He'll DM you the offer negotiation checklist.",
    defaultScript: `Stewie: A job offer can look amazing until you check the level.
Peter: Wait, so the title can sound senior while the pay is doing entry-level cosplay?
Stewie: Precisely. Base salary is only one piece. Equity, bonus, location, and level change the whole deal.
Peter: Bro, I was about to negotiate using pure vibes.
Stewie: levels.fyi shows compensation data so you can compare the offer before accepting it.
Peter: So the recruiter says competitive, and I bring receipts?
Stewie: Comment LEVELS below. He'll DM you the offer negotiation checklist.`,
    defaultManualPost: `A tech offer is not just a title and a base salary.

The real number depends on level, equity, bonus, location, and what similar people are getting paid at similar companies.

levels.fyi helps benchmark compensation so candidates can compare offers with actual market context before they negotiate.`,
    integrationExample: [
      "Stewie: The company says the offer is competitive.",
      "Peter: Wonderful. Competitive with what, my rent?",
      "Stewie: Base salary is only one piece. Level, equity, bonus, and location change the real number.",
      "Peter: So I need receipts before I negotiate.",
      "Stewie: levels.fyi gives compensation benchmarks so the offer is not just a feeling.",
      "Peter: Comment LEVELS below for the negotiation checklist.",
    ],
  },
  dapital: {
    id: "dapital",
    name: "Dapital",
    mentionAliases: ["Dapital", "trydapital", "dapital.xyz"],
    defaultAuthor: "Dapital",
    defaultCompany: "Dapital",
    defaultLinkedinUrl: "",
    followHandle: "Dapital Peter",
    discountCode: "ALPHA",
    assetFolder: "dapital",
    websiteUrl: "https://dapital.xyz",
    voiceDescription:
      "trading-native, global-alpha focused, fast, proof-led, and risk-aware",
    productDescription:
      "Dapital is an invite-only social-first neobrokerage and financial social network for digital assets and stocks where users can discover trade ideas in a feed, copy trades from high-conviction traders, follow performance-driven rankings, and where creators can earn from trading activity generated by their posts.",
    officialFacts: [
      "Dapital positions itself as a social-first neobrokerage for digital assets and stocks.",
      "Dapital says users can discover and copy trades from a feed.",
      "Dapital says its rankings are driven by real trading performance rather than only virality or engagement.",
      "Dapital says creators can earn from trading fees generated by posts.",
      "Dapital's homepage lists perpetuals up to 50x leverage as a product capability.",
      "Dapital describes multi-asset and multi-chain support, including Solana-native support with BNB and Base readiness.",
      "Dapital describes private-market access to names such as SpaceX, Neuralink, and Anduril.",
      "Dapital's homepage shows an example creator payout panel with total earned of 467.69 dollars.",
      "Dapital is an invite-only beta product by Meatspace Industries, Inc.",
      "Client-provided (2026-07-05): Dapital watchlists cover global markets in one list — e.g. the whole AI memory supply chain (Micron, SK hynix, Samsung, Kioxia, Western Digital, Sandisk) across US and Asian exchanges, including names US brokerage front-ends don't cover or let you buy.",
      "Client-provided (2026-07-05): Dapital integrates the Hyperliquid protocol for the derivatives books of these global assets, so watchlist names carry tradeable perps.",
      "Client-provided (2026-07-05): the team reports friends organically sharing the app and people downloading it purely for the watchlist; one user quote: watchlist perps UX 'has crossed the threshold for being higher quality+utility than using apple app or hood'.",
      "Client-provided (2026-07-05): the client's own suggested angles are: posting and earning money, watching global markets instead of opening 10 brokerage apps, and trading with large leverage (capability framing).",
    ],
    scriptGuardrails: [
      "Dapital is a financial trading product. Do not give investment advice or tell viewers to buy, sell, short, long, or use leverage.",
      "Do not promise profit, alpha, returns, income, creator revenue, private-market access, allocation, or trade execution results.",
      "Do not invent exact PnL, account balances, follower counts, creator earnings, leverage usage, or trade performance unless supplied by an approved source.",
      "If 50x leverage or perpetuals are mentioned, frame them as product capability and risk context, never as a recommendation.",
      "Do not create fake trading screenshots, fake broker UI, fake PnL, fake leaderboard ranks, fake SEC/FINRA claims, or fake private-market availability.",
      "Do not imply Dapital is available to all users if the brief says invite-only beta.",
      "Avoid Robinhood/Public comparison claims unless framed as category positioning, not superiority or guaranteed execution.",
    ],
    contentAngles: [
      "language arbitrage",
      "global alpha before English Twitter",
      "copy trading from a feed",
      "performance-ranked trading social feed",
      "creator trading-fee revenue",
      "private-market access curiosity",
      "multi-chain token discovery",
      "Solana-native trading feed",
      "crypto trader information gap",
      "social-first neobrokerage",
    ],
    contentFocusInstruction:
      "Prefer language-arbitrage, global market signal, feed-native copy trading, performance-ranked creators, creator monetization, and private-market curiosity hooks over generic brokerage product explanation.",
    upperFunnelHookStrategy: [
      "Hooks do not need to mention Dapital. Prefer upper-funnel hooks about English Twitter being late, Seoul/Tokyo/Shanghai catching a move first, noisy trading timelines, creator trade ideas being monetized, or private-market names people recognize.",
      "Open on the information gap or trading-social problem first, then bridge to Dapital late as the feed where discovery, rankings, and execution sit together.",
      "Do not make the first line a direct product ad, guaranteed-profit claim, fake PnL reveal, fake Wall Street scandal, or leverage hype.",
    ],
    bridgeLines: [
      "So Dapital is where the trading feed and the execution button live in the same place",
      "So Dapital shows traders by performance instead of just who yells loudest on the timeline",
      "So Dapital helps me find global trade ideas before they reach English Twitter",
      "So Dapital lets creators earn when their trade ideas actually drive trades",
      "So Dapital is the social feed built around trades, not just takes",
    ],
    productSolutionLines: [
      "Exactly. Dapital turns the feed into a trading layer where performance can surface better signals",
      "Exactly. Dapital is built for finding global alpha across languages, assets, and chains without leaving the feed",
      "Exactly. Dapital lets people follow trade ideas in a feed while creators can share in the activity they generate",
      "Exactly. Dapital makes the social layer and execution layer feel like one product, with risk still very real",
    ],
    productHookLine:
      "Dapital is a social-first neobrokerage for global trading signals.",
    engagementStrategy: [
      "Open with language-arbitrage anxiety: English Twitter is late while another region already caught the move.",
      "Use split-screen ideas: sleepy English timeline versus Korean, Chinese, Japanese, or global feed signals moving first.",
      "Make proof beats about source screenshots, real product page claims, public founder/product posts, market timelines, or private-market name references.",
      "Use the payoff pattern: social trading is noisy, Dapital ranks by trading performance and connects feed discovery to execution.",
      "For creator hooks, use the line: you are already posting trade ideas for free, so why not get paid when they generate trading activity.",
    ],
    brollStrategy: [
      "Prioritize proof and screen-recording style B-roll: Dapital homepage, product UI, public X posts, invite beta screenshots, feed mock reference only if approved, multi-language timeline examples, and market charts from real sources.",
      "Use reaction memes for being late to a move, English Twitter waking up late, and noisy timeline panic.",
      "Use generated hook graphics for language-arbitrage visuals, split timelines, global market signals, or private-market curiosity, but do not generate fake UI, fake PnL, fake logos, or fake charts with numbers.",
      "Use product visuals only from approved Dapital screenshots, homepage, logo, or recorded product UI.",
      "Never use money-rain, guaranteed-profit, casino, get-rich-quick, fake brokerage dashboard, or fake private-market allocation visuals.",
    ],
    discountCtaText: "Comment ALPHA below. He'll DM you the global-alpha watchlist.",
    defaultScript: `Stewie: English Twitter is usually late to the trade.
Peter: Wait, so I am buying the top because I only speak timeline?
Stewie: Precisely. The move can start in Seoul, Tokyo, or a tiny token feed before your group chat wakes up.
Peter: Bro, my trading strategy is reading a screenshot 4 hours late.
Stewie: Dapital is building a social-first trading feed where performance can rank the signal, not just the loudest account.
Peter: So the feed shows who actually trades well, not who types in all caps?
Stewie: Comment ALPHA below. He'll DM you the global-alpha watchlist.`,
    defaultManualPost: `The loudest trading account is not always the best signal.

Markets move across languages, regions, assets, and chains before they reach the English timeline.

Dapital is building a social-first neobrokerage where users can discover trade ideas in a feed, copy trades, and where creator rankings are tied to real trading performance.`,
    integrationExample: [
      "Stewie: Seoul catches a move before English Twitter has even opened the chart.",
      "Peter: Wonderful. I am late in multiple languages.",
      "Stewie: That is the point. The alpha is global, but most feeds reward noise.",
      "Peter: So I need a feed where performance matters more than viral yelling.",
      "Stewie: Dapital puts trading ideas, performance-ranked creators, and execution closer together.",
      "Peter: Comment ALPHA below for the global-alpha watchlist.",
    ],
  },
  luel: {
    id: "luel",
    name: "Luel",
    mentionAliases: ["Luel", "Luel AI", "luel.ai"],
    defaultAuthor: "Luel",
    defaultCompany: "Luel",
    defaultLinkedinUrl: "",
    followHandle: "Luel Peter",
    discountCode: "DATA",
    assetFolder: "luel",
    websiteUrl: "https://www.luel.ai",
    voiceDescription:
      "enterprise-data focused, creator-economy aware, practical, sharp, and slightly conspiratorial",
    productDescription:
      "Luel is a premium AI training data marketplace with curated, rights-cleared training data from verified contributors. Enterprises can access curated datasets or request custom data collection campaigns, and contributors can earn by uploading useful video, voice, audio, and image content.",
    officialFacts: [
      "Luel is a premium AI training data marketplace.",
      "Luel provides curated, rights-cleared AI training data.",
      "Luel works with verified contributors.",
      "Luel enterprise customers can access rights-cleared datasets with legal documentation and licensing.",
      "Luel enterprise customers can request custom data collection campaigns.",
      "Luel contributors can upload videos, voice recordings, and audio content to earn money.",
      "Luel shows example contributor tasks including 25 dollars for a first-person walkthrough video and 15 dollars for a 5-minute English conversation.",
      "Luel lists 2 to 7 day payouts via Venmo, Stripe, and more for contributors.",
      "Luel says companies can acquire custom datasets in 24 to 48 hours after approval.",
      "Luel's app listing says contributors can join from 40+ countries.",
      "Luel supports video, audio, and image datasets for AI training.",
      "Luel highlights screen recordings, tutorial videos, product demos, training footage, and egocentric POV tasks as video examples.",
    ],
    scriptGuardrails: [
      "Luel is a client brand. Do not make scam, spam, cheating, or get-rich-quick claims.",
      "Do not invent dataset sizes, payout amounts, customer names, case studies, or pricing.",
      "Do not frame Luel as a scraping tool. The core frame is rights-cleared, curated, contributor-powered data.",
      "Do not turn contributor payouts into a get-rich hook. If mentioned, keep it factual and secondary.",
      "Do not use discount language for Luel unless the source explicitly contains a promotion.",
      "Avoid generic AI hype. Make every Luel script about the data supply chain behind AI.",
    ],
    contentAngles: [
      "AI training data shortages",
      "rights-cleared datasets",
      "data licensing pressure",
      "creator data monetization",
      "verified contributor networks",
      "enterprise AI data procurement",
      "multimodal dataset collection",
      "video and audio data demand",
      "synthetic data limitations",
    ],
    contentFocusInstruction:
      "Prefer AI data bottlenecks, licensing risk, model training demand, rights-cleared video/audio/image datasets, creator contribution markets, and enterprise data procurement over generic AI hype.",
    upperFunnelHookStrategy: [
      "Hooks can open on AI data shortages, copyright fights, creator data value, or enterprise training-data bottlenecks before Luel appears as the rights-cleared data marketplace.",
      "Do not make the opening a generic product ad or get-rich payout claim unless the source explicitly provides that angle.",
    ],
    bridgeLines: [
      "So Luel is where companies get training data without stepping on licensing landmines",
      "So Luel turns creator uploads into rights-cleared AI datasets",
      "So Luel helps AI teams buy the data they actually need instead of scraping blindly",
      "So Luel is the marketplace between model builders and people with usable data",
    ],
    productSolutionLines: [
      "Exactly. Luel helps teams source rights-cleared datasets for video, audio, image, text, and niche domains",
      "Exactly. Luel gives contributors a way to monetize useful data instead of letting platforms capture it for free",
      "Exactly. Luel turns data procurement from a legal headache into a managed marketplace",
      "Exactly. Luel is built for the part of AI nobody wants to admit is the bottleneck: clean data",
    ],
    productHookLine:
      "Luel is the marketplace for rights-cleared AI training data.",
    engagementStrategy: [
      "Open with AI-industry contradictions: labs need more data, lawsuits make scraping risky, and creators still are not paid for useful content.",
      "Use save/comment utility bait around dataset types, data licensing, contributor opportunities, and enterprise AI procurement.",
      "Turn AI model news, copyright fights, dataset shortages, creator monetization, and multimodal data demand into a practical data-market lesson.",
      "Use the payoff pattern: models need data, Luel helps make that data rights-cleared and purchasable.",
      "Frame Luel around clean datasets, consent, licensing, contributor earnings, and the hidden supply chain behind AI.",
    ],
    brollStrategy: [
      "Use image-first cutaways for phone camera rolls, creator recording, voice/video capture, payout moments, daily-life footage, cloud storage, model training infrastructure, and enterprise data buyers.",
      "Do not use text boards, source receipt cards, charts, icon diagrams, checklist slides, or PPT-style data cards as Luel B-roll.",
      "Use realistic tech/news imagery or Family-Guy-adjacent reaction visuals, not psychedelic AI blobs, doom visuals, or spammy money graphics.",
      "Turn collect, verify, license, package, train into scenes with people, phones, screens, folders, or rooms rather than labeled flowcharts.",
      "Keep B-roll frequent and evenly distributed, roughly every 2 to 3 dialogue lines.",
    ],
    discountCtaText: "Comment DATA below. He'll DM you the Luel dataset checklist.",
    defaultScript: `Peter: Bro, every AI company says data is the new oil.
Stewie: How quaint. And half of them are still scraping random websites in a basement.
Peter: So the model is smart, but the data pipeline is legally cursed.
Stewie: Precisely. The bottleneck is not just GPUs. It is rights-cleared video, audio, images, and niche datasets.
Peter: So Luel helps companies buy clean training data from real contributors.
Stewie: A marketplace for the part of AI nobody brags about: permission.
Peter: Comment DATA below for the Luel checklist.`,
    defaultManualPost: `AI companies do not just need more GPUs.

They need rights-cleared video, audio, image, text, and domain-specific datasets that can actually be used without creating legal and quality problems.

Luel helps teams source AI training data through a marketplace and collection engine while letting contributors monetize useful data.`,
    integrationExample: [
      "Peter: AI companies need endless video, audio, and image data now.",
      "Stewie: Wonderful. The machines are hungry and the lawyers are awake.",
      "Peter: So scraping random internet stuff is not exactly safe anymore.",
      "Stewie: Correct. Models need rights-cleared data, not vibes and lawsuits.",
      "Peter: Luel connects companies with contributors who can provide usable datasets.",
      "Stewie: The model gets trained. The data gets licensed. Try not to embarrass yourself.",
    ],
  },
  kled: {
    id: "kled",
    name: "Kled",
    mentionAliases: ["Kled", "Kled AI", "kled.ai"],
    defaultAuthor: "Kled",
    defaultCompany: "Kled",
    defaultLinkedinUrl: "",
    followHandle: "Kled Peter",
    discountCode: "KLED",
    assetFolder: "kled",
    websiteUrl: "https://www.kled.ai",
    voiceDescription:
      "side-hustle native, payout-reveal driven, creator-friendly, phone-first, and slightly suspicious in a funny way",
    productDescription:
      "Kled is a human data marketplace for AI training where people can turn camera-roll photos, videos, files, and non-public content into paid training data for AI companies with consent. Kled supports uploads from phones and cloud storage and mentions fast payouts through PayPal, Venmo, and Solana.",
    officialFacts: [
      "Kled pays users for data.",
      "Kled connects camera-roll and non-public content to AI companies with user consent.",
      "Kled supports uploads from phones and cloud storage.",
      "Kled mentions fast payouts via PayPal, Venmo, and Solana.",
      "Kled positions itself as a human data marketplace for AI training.",
      "Kled lets people upload photos, videos, files, and everyday camera-roll content.",
    ],
    clientAuthorizedClaims: [
      "A Kled client-provided ad hook may say someone made 300 dollars in 2 minutes.",
      "A Kled client-provided ad hook may say someone made 1000 dollars from normal camera-roll photos.",
      "A Kled client-provided ad hook may show a PayPal or bank notification payout reveal.",
      "A Kled client-provided ad hook may say someone got an item for free after uploading camera-roll photos.",
      "Kled client-provided hooks may clarify that the photos are normal camera-roll photos, food, activities, vacations, and daily life.",
    ],
    scriptFormatExamples: [
      "Payout reveal: lead with the number, show the PayPal or bank notification, then explain the upload.",
      "Things I wish I knew sooner: normal camera-roll photos can become AI training data income.",
      "I got this for free: show the item bought with payout, then reveal the upload mechanic.",
      "Normal photos clarification: not those photos, normal camera-roll photos like food, activities, and vacations.",
      "Street interview hook: ask what app pays people for camera-roll photos, then reveal Kled.",
    ],
    scriptGuardrails: [
      "Kled is a client brand. Do not make scam, spam, guaranteed-income, adult, or get-rich-quick claims.",
      "Do not imply guaranteed earnings, instant wealth, passive income, no work, secret cash, or a risk-free side hustle.",
      "Do not invent earnings beyond the Kled client-authorized ad examples or verified proof in the source.",
      "Do not turn the 'not those photos' joke into adult, sexual, OnlyFans, NSFW, or suggestive framing.",
      "Do not imply Kled scrapes private data, bypasses consent, or sells stolen content.",
      "Never mention InterviewCoder, Cluely, Luel, discounts, interview prep, or unrelated product language in Kled scripts.",
      "Keep the frame consumer-side: camera roll, photos, videos, files, uploads, payout reveal, and AI training data.",
    ],
    contentAngles: [
      "get paid for photos",
      "camera roll income",
      "AI training data side hustle",
      "PayPal payout reveal",
      "bank notification reveal",
      "upload photos get paid",
      "phone photos for AI training",
      "normal camera-roll photos",
      "things I wish I knew sooner",
      "I got this for free",
      "street interview side hustle",
      "creator camera roll",
    ],
    contentFocusInstruction:
      "Prefer consumer side-hustle hooks, payout reveals, phone camera-roll uploads, normal photos, activity/vacation/food content, and AI companies paying for human data over enterprise data procurement or generic AI news.",
    upperFunnelHookStrategy: [
      "Hooks can open on camera-roll value, normal-photo payout reveals, AI companies needing human data, or creator data ownership before Kled appears as the phone-first upload path.",
      "Do not make the opening a generic product ad, guaranteed-income claim, or spammy side-hustle promise.",
    ],
    bridgeLines: [
      "So Kled is where my camera roll turns into paid AI training data",
      "So Kled lets normal people upload normal photos and get paid when AI companies need them",
      "So Kled is the marketplace between my phone and the AI labs begging for human data",
      "So Kled is basically the side-hustle layer for photos, videos, and files I already have",
    ],
    productSolutionLines: [
      "Exactly. Kled turns normal camera-roll content into data AI companies can pay for",
      "Exactly. Kled lets you upload photos, videos, and files instead of letting platforms capture all the value",
      "Exactly. Kled connects human data people already have with AI companies that need training samples",
      "Exactly. Kled is the phone-first marketplace for getting paid when your content becomes useful training data",
    ],
    productHookLine:
      "Kled turns normal camera-roll content into paid AI training data.",
    engagementStrategy: [
      "Open with a payout number or object proof first, then explain the upload mechanic.",
      "Use creator-native phrasing: I wish I knew this sooner, I just got paid for my photos, and not the photos you are thinking of.",
      "Make the hidden-discovery feeling strong: the viewer should feel their camera roll has unused value.",
      "Keep the payoff practical: upload normal photos, videos, or files, then get paid through Kled when tasks match.",
      "Use Kled as the clear app reveal, not a discount pitch or enterprise product explanation.",
    ],
    brollStrategy: [
      "Prioritize phone camera roll grids, PayPal or bank payout notifications, hands holding a phone, upload progress, items bought with payout, food/activity/vacation photos, and creator reaction shots.",
      "Use image-first, creator-side cutaways. No text boards, charts, source receipt cards, enterprise diagrams, corporate data slides, or doom visuals.",
      "If a line uses 300 dollars or 1000 dollars, prefer proof-style phone notification, bank balance, Venmo/PayPal-style payout, or a creator showing the purchase.",
      "For normal photos lines, show food, gym, walking, vacation, pet, commute, desk, and camera-roll thumbnails, not abstract AI concepts.",
      "B-roll should feel like a TikTok side-hustle edit: quick, human, phone-first, and not corporate.",
    ],
    discountCtaText: "Comment KLED below. He'll DM you the camera-roll payout checklist.",
    defaultScript: `Stewie: Peter, your camera roll might be worth more than your resume.
Peter: Wait, my blurry lunch photos are valuable now?
Stewie: Somehow, yes. AI companies need human photos, videos, files, and daily-life data that did not come from the public internet.
Peter: So not weird photos. Just normal camera roll stuff?
Stewie: Precisely. Kled connects that normal content to AI companies that pay for training data. Your phone is sitting on a paycheck.
Peter: Bro, where do I upload the sandwich evidence?
Stewie: Comment KLED below. He'll DM you the camera-roll payout checklist.`,
    defaultManualPost: `Most people think their camera roll is just random clutter.

AI companies need real human photos, videos, files, and everyday activity data for training.

Kled helps people upload normal camera-roll content and get paid when AI companies need that kind of data.`,
    integrationExample: [
      "Stewie: Peter, someone said they got paid for normal camera-roll photos.",
      "Peter: Wait, normal photos? Like food and vacation stuff?",
      "Stewie: Yes, not the photos your tiny brain immediately imagined.",
      "Peter: So the AI labs need my boring life now.",
      "Stewie: Correct. Kled turns phone photos, videos, and files into training data AI companies can pay for.",
      "Peter: My camera roll is sitting on a paycheck.",
      "Stewie: Comment KLED below. He'll DM you the payout checklist. Try not to embarrass yourself.",
    ],
  },
};

export const VISIBLE_COMPANY_CONFIGS: CompanyConfig[] = [
  COMPANY_CONFIGS.interviewcoder,
  COMPANY_CONFIGS.cluely,
  COMPANY_CONFIGS.levelsfyi,
  COMPANY_CONFIGS.dapital,
];

export const PAUSED_CONTENT_COMPANY_IDS = [
  "levelsfyi",
  "luel",
  "kled",
] as const satisfies CompanyId[];

const PAUSED_CONTENT_COMPANY_ID_SET = new Set<CompanyId>(PAUSED_CONTENT_COMPANY_IDS);

export const ACTIVE_PRODUCTION_COMPANY_CONFIGS: CompanyConfig[] = [
  COMPANY_CONFIGS.interviewcoder,
  COMPANY_CONFIGS.cluely,
  COMPANY_CONFIGS.dapital,
];

export function isActiveProductionCompanyId(value: unknown): value is CompanyId {
  return isCompanyId(value) && !PAUSED_CONTENT_COMPANY_ID_SET.has(value);
}

export function productionCompanyIdErrorMessage(): string {
  return `\`companyId\` must be one of active production companies: ${ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => company.id).join(", ")}. Paused: ${PAUSED_CONTENT_COMPANY_IDS.join(", ")}.`;
}

function normalizeCompanyText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function isCompanyId(value: unknown): value is CompanyId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(COMPANY_CONFIGS, value)
  );
}

export function getCompanyConfig(value: unknown): CompanyConfig | null {
  return isCompanyId(value) ? COMPANY_CONFIGS[value] : null;
}

export function companyIdErrorMessage(): string {
  return `\`companyId\` must be one of: ${VISIBLE_COMPANY_CONFIGS.map((company) => company.id).join(", ")}.`;
}

export function textMentionsCompany(
  text: string,
  company: CompanyConfig,
): boolean {
  const normalizedText = normalizeCompanyText(text);
  return company.mentionAliases.some((alias) =>
    normalizedText.includes(normalizeCompanyText(alias)),
  );
}
