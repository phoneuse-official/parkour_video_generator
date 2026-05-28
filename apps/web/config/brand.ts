export type CompanyId = "interviewcoder" | "cluely" | "luel";

export type CompanyConfig = {
  id: CompanyId;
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
  scriptGuardrails?: string[];
  contentAngles: string[];
  contentFocusInstruction: string;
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
      "InterviewCoder helps candidates handle coding interviews with real-time structure, solution reasoning, edge cases, complexity analysis, and tradeoff guidance.",
    contentAngles: [
      "coding interview panic",
      "LeetCode brain freeze",
      "system design pressure",
      "technical round cheat sheet",
      "interview confidence unlock",
      "edge case rescue",
      "algorithm explanation shortcut",
      "live coding survival",
    ],
    contentFocusInstruction:
      "Prefer interview pressure, blanking under stress, missed edge cases, recruiter screens, live coding panic, or system design confusion over calm product explanation.",
    bridgeLines: [
      "So InterviewCoder is what stops me from freezing in the live round",
      "So InterviewCoder helps me turn panic into an actual solution plan",
      "So InterviewCoder catches the edge cases before the interviewer does",
      "So InterviewCoder gives me the approach, tradeoffs, and complexity while I talk",
    ],
    productSolutionLines: [
      "Exactly. InterviewCoder gives you the structure while the clock is melting your brain",
      "Exactly. InterviewCoder helps with the approach, edge cases, and tradeoffs in real time",
      "Exactly. InterviewCoder turns the question into steps you can actually explain",
      "Exactly. InterviewCoder keeps you from rambling when the interviewer goes silent",
    ],
    productHookLine:
      "InterviewCoder is the backup brain for coding interviews.",
    engagementStrategy: [
      "Open with high-urgency job-market hooks like 'being unemployed in 2026 is a crime', 'nobody will tell you this', or 'this free resource can land you a job faster'.",
      "Use comment/save utility bait: underrated job sites, GitHub repos, free certifications, resume cheats, roadmaps, and tool lists.",
      "Turn free resources, GitHub repos, roadmaps, cheat sheets, AI hiring shifts, and tool comparisons into the middle proof.",
      "Use the payoff pattern: the resource gets you into the interview, InterviewCoder gets you through the live round.",
      "Frame InterviewCoder around live panic, explaining tradeoffs out loud, edge cases, and not going mute under pressure.",
    ],
    brollStrategy: [
      "Target B-roll on roughly 60% of lines; the 60 analyzed reels averaged 58% B-roll frames.",
      "Use meme/reaction visuals for panic, rejection, vibe checks, blanking, and punchlines.",
      "Use app screenshots, GitHub pages, roadmaps, job sites, certification pages, resume sheets, or tool UI for concrete resources and workflow steps.",
      "Use code, terminal, system-design diagrams, charts, and screenshot text when the line claims technical credibility or gives a list.",
      "Keep each B-roll flash short, around 2 seconds, and anchor it to the exact phrase being spoken.",
    ],
    discountCtaText: "Use interviewpeter20 for 20% discount.",
    defaultScript: `Peter: Bro, you can grind LeetCode all day and still get rejected.
Stewie: Wait, you solved the problem and still fumbled the interview?
Peter: Yeah. I knew the code, then went full mute explaining tradeoffs.
Stewie: So the cheat sheet gets you ready, but the live round still cooks you.
Peter: Exactly. InterviewCoder helps with the approach, edge cases, and complexity while I talk.
Stewie: A backup brain for the part where humans start judging you.
Peter: Use interviewpeter20 for 20% discount.`,
    defaultManualPost: `Most candidates do not fail coding interviews because they know nothing.

They fail because the timer starts, pressure hits, and their thoughts stop coming out in a clean order.

InterviewCoder helps turn coding interview panic into structured approaches, edge cases, complexity analysis, and clearer explanations.`,
    integrationExample: [
      "Peter: Being unemployed in 2026 is a crime because these underrated job sites are everywhere.",
      "Stewie: Wonderful. So LinkedIn is just a landfill with networking features.",
      "Peter: The sites get you interviews, but the live coding round is where people freeze.",
      "Stewie: So I finally get the call and forget what an array is.",
      "Peter: InterviewCoder helps with the approach, edge cases, and tradeoffs while you talk.",
      "Stewie: The resource gets you in. InterviewCoder gets you through it. Use interviewpeter20 for 20% discount.",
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
      "Open with job-market urgency, hidden opportunities, free certifications, resume cheats, or underrated sites.",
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
    discountCtaText: "Use cluelypeter20 for 20% discount.",
    defaultScript: `Peter: Being unprepared on a live call in 2026 is a crime.
Stewie: Fantastic. My boss asks one question and I become a loading screen.
Peter: The opportunity is everywhere, but the call is where people freeze.
Stewie: So I find the job, then immediately forget how language works.
Peter: Cluely helps understand the conversation and gives prompts in real time.
Stewie: A live backup brain for interviews and meetings.
Peter: Use cluelypeter20 for 20% discount.`,
    defaultManualPost: `Most people do not freeze on calls because they are unprepared.

They freeze because the moment gets live, the pressure spikes, and they cannot turn thoughts into the right words fast enough.

Cluely helps during interviews, meetings, and calls by giving real-time context and prompts when your brain starts buffering.`,
    integrationExample: [
      "Peter: These underrated sites are full of job opportunities and nobody is looking there.",
      "Stewie: Wonderful. More tabs to open while unemployed.",
      "Peter: The sites get you interviews, but the live call is where people freeze.",
      "Stewie: So I finally get the call and instantly forget my own resume.",
      "Peter: Cluely gives real-time context and prompts while the conversation happens.",
      "Stewie: The opportunity gets you in. Cluely helps you answer. Use cluelypeter20 for 20% discount.",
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
};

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

export function textMentionsCompany(
  text: string,
  company: CompanyConfig,
): boolean {
  const normalizedText = normalizeCompanyText(text);
  return company.mentionAliases.some((alias) =>
    normalizedText.includes(normalizeCompanyText(alias)),
  );
}
