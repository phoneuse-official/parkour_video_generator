export function sourceAllowsMinecraftMention(sourceText: string): boolean {
  return /\b(minecraft|parkour|block jump|obby|speedrun|bedrock|java edition)\b/i.test(sourceText);
}

export function hasSpokenMinecraftFormatLeak(script: string, sourceText: string): boolean {
  if (sourceAllowsMinecraftMention(sourceText)) {
    return false;
  }

  return /\b(minecraft|parkour|jumping blocks|gameplay background|background video|subway surfers)\b/i.test(script);
}

export function sourceAllowsPersonalStory(sourceText: string): boolean {
  const normalized = sourceText.trim();
  if (!normalized) {
    return false;
  }

  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  return (
    /\b(reddit|storytime|confession|aitah?|tifu|personal story|my story)\b/i.test(normalized) ||
    (wordCount >= 12 && /\b(i|me|my|mine|we|our|us)\b/i.test(normalized))
  );
}

export function sourceLooksLikeBareIdea(sourceText: string): boolean {
  const normalized = sourceText.trim();
  if (!normalized || /^https?:\/\//i.test(normalized)) {
    return false;
  }
  return normalized.split(/\s+/).filter(Boolean).length <= 18;
}

export function hasInventedPersonalStory(script: string, sourceText: string): boolean {
  if (sourceAllowsPersonalStory(sourceText)) {
    return false;
  }

  const spoken = script.replace(/^(Peter|Stewie):\s*/gim, "");
  const numberWord =
    "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a few|several)";
  return [
    /\bI spent (?:the )?(?:last )?\d+\s+(?:days|weeks|months|years)\b/i,
    new RegExp(`\\bI spent (?:the )?(?:last )?${numberWord}\\s+(?:days|weeks|months|years)\\b`, "i"),
    /\bI used (?:a|an|the)\s+(?:fake|secret|hidden)\b/i,
    /\bI found out\b/i,
    /\bmy (?:old|former|ex)[-\s]?boss\b/i,
    /\bmy job search\b/i,
    /\bmy resume (?:was|kept|did|didn't|did not)\b/i,
    /\bI (?:applied|sent|interviewed|got rejected|was getting)\b/i,
    /\bI would (?:blast|send|apply|interview)\b/i,
  ].some((pattern) => pattern.test(spoken));
}

export function hasUnsupportedBareIdeaClaims(script: string, sourceText: string): boolean {
  if (!sourceLooksLikeBareIdea(sourceText)) {
    return false;
  }

  const sourceLower = sourceText.toLowerCase();
  const spoken = script.replace(/^(Peter|Stewie):\s*/gim, "");
  const riskyClaims = [
    /\btech giants\b/i,
    /\bmajor tech firms\b/i,
    /\bcompanies (?:are|now|just)\b/i,
    /\b(?:now|just) use AI bots\b/i,
    /\bAI(?:-driven)? interviews? (?:punish|score|track|clock|ding|dock|flag|fire|toss|judge)\b/i,
    /\bAI (?:bots?|systems?|panels?) (?:run|score|judge|dock|flag|punish|clock|track|fire|toss)\b/i,
    /\balgorithm (?:scores|judges|tracks|flags|docks)\b/i,
    /\b(?:system|machine|bot) (?:does not care|wants answers|scores|clocks|dings|tracks|flags|punishes)\b/i,
    /\btracks? every (?:pause|shift|eye|voice|stumble)\b/i,
    /\bclocks? every (?:pause|second|stall|blank)\b/i,
    /\b(?:silent strike|bad points|instant failure)\b/i,
    /\bcurveball questions\b/i,
    /\bproof you crack\b/i,
    /\beye flicks?\b/i,
    /\bdock(?:s|ed)? you\b/i,
    /\bding(?:s|ed)? (?:me|you|them|candidates?)\b/i,
    /\bflag(?:s|ged)? you\b/i,
    /\bno feedback, no do-overs\b/i,
  ];

  return riskyClaims.some((pattern) => {
    const match = spoken.match(pattern)?.[0];
    return match ? !sourceLower.includes(match.toLowerCase()) : false;
  });
}

export function buildMinecraftParkourScriptGuidance(options: {
  companyName?: string;
  sourceText?: string;
} = {}): string {
  const companyName = options.companyName?.trim() || "the product";
  const sourceText = options.sourceText?.trim() ?? "";
  const shortIdea = sourceLooksLikeBareIdea(sourceText);
  const personalStoryAllowed = sourceAllowsPersonalStory(sourceText);

  return [
    "[MINECRAFT PARKOUR FORMAT LOCK]",
    "Minecraft parkour is the moving background, not the topic. The spoken script should sound like an InterviewPeter-style short that happens over gameplay.",
    "Do not say Minecraft or parkour in the spoken dialogue unless the source itself is about Minecraft.",
    "The target format is rapid Peter and Stewie dialogue over gameplay: tech/job-market shock, resource, platform trap, AI hiring change, coding interview pressure, or useful career internet bait.",
    "The script must still work if the visuals are only gameplay, captions, character cutouts, and tiny proof overlays.",
    "The video does not depend on B-roll. Visual beats are optional overlay cues, receipt flashes, caption emphasis, or character reactions; never write a script that requires a full screenshot montage to make sense.",
    "Start from the seed as a public-facing episode angle: conflict, unfair rule, hidden mechanism, useful resource, hot tech/job news, list, or warning. Do not explain the video format.",
    shortIdea
      ? "This is a short Create idea, not a source transcript. Do not pretend the idea is a first-person confession or sourced news event. Turn it into an episode angle with a resource, warning, list, generic pressure scenario, or hiring mechanism."
      : "",
    shortIdea
      ? "For a short Create idea, avoid unsupported factual claims like tech giants now use AI bots, algorithms track every pause, eye flicks, hidden surveillance, new company policies, or exact platform behavior unless the idea itself says that."
      : "",
    shortIdea
      ? "Bare idea hook examples. Good: The scariest AI interview moment is the freeze after the question. Bad: Tech giants now use AI bots to score every pause."
      : "",
    personalStoryAllowed
      ? "The source itself appears to be a personal story, so preserve only the concrete story facts that are present."
      : "Do not invent a first-person story. Avoid lines like I spent three months, my old boss, my resume, or I found out unless the source text literally says that.",
    "Good shapes: free resource then live-round pressure; tech news then interview consequence; platform/job-market trap then survival move; coding mistake then pressure-screen payoff.",
    "Bad shapes: generic motivational advice, calm product explanation, fake workplace confession, long Reddit story, or talking about why parkour videos work.",
    "Line 1 should feel like the viewer walked into drama already happening. Line 2 should be Peter reacting like the viewer.",
    "Keep one spoken beat per line. Short, punchy, subtitle-friendly lines beat polished narration.",
    `Do not turn the script into product copy for ${companyName}. If a product bridge is required, keep it earned and late: pain first, mechanism second, product or CTA last.`,
    "[END MINECRAFT PARKOUR FORMAT LOCK]",
  ].join("\n");
}
