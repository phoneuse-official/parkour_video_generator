import type { ScriptMode } from "@/lib/types";

type CreateIdeaFallbackParams = {
  idea: string;
  companyId?: string;
  companyName: string;
  ctaText: string;
  scriptMode?: ScriptMode;
};

export function createIdeaExplicitlyDisablesAds(value: string): boolean {
  return /\b(?:no|without)\s+(?:soft[ -]?)?(?:advertis(?:ement|ing)?|ads?|promotion|promo|product placement|sponsor(?:ship)?)\b|不要(?:选)?软?广告|不要.*(?:广告|推广)|无广告|非广告/i.test(value);
}

function compactIdea(value: string, maxLength = 220): string {
  const normalized = value
    .replace(/^(idea|topic|hook)\s*:\s*/i, "")
    .replace(
      /\b(?:no|without)\s+(?:soft[ -]?)?(?:advertis(?:ement|ing)?|ads?|promotion|promo|product placement|sponsor(?:ship)?)\b/gi,
      " ",
    )
    .replace(/\b(?:and|or)\s+(?:product\s+)?(?:advertis(?:ement|ing)?|ads?|promotion|promo|sponsor(?:ship)?)\b/gi, " ")
    .replace(/不要(?:选)?软?广告|不要.*(?:广告|推广)|无广告|非广告/gi, " ")
    .replace(/\b(?:Peter|Stewie)\s*:/gi, " ")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/[.,;\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return "live coding interviews feel harder than practice";
  }

  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 3).trimEnd()}...`
    : normalized;
}

export function extractStudioDialogueLines(value: string): string[] {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const matches = Array.from(
    normalized.matchAll(/\b(Peter|Stewie)\s*:\s*([\s\S]*?)(?=\s+\b(?:Peter|Stewie)\s*:|$)/gi),
  );

  return matches
    .map((match) => {
      const speaker = match[1]?.toLowerCase() === "peter" ? "Peter" : "Stewie";
      const text = (match[2] ?? "")
        .replace(/\b(?:Peter|Stewie)\s*:/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      return text ? `${speaker}: ${text}` : "";
    })
    .filter(Boolean);
}

export function normalizeStudioDialogueScript(value: string): string | null {
  const lines = extractStudioDialogueLines(value);
  return lines.length >= 6 ? lines.slice(0, 9).join("\n") : null;
}

function isInterviewCodingIdea(value: string): boolean {
  return /\b(interview|coding|leetcode|algorithm|system design|resume|recruiter|job search|live round|technical round|screen share)\b/i.test(value);
}

function interviewCodingCta(topic: string, brand: string, ctaText: string): string {
  if (createIdeaExplicitlyDisablesAds(topic)) {
    return "Practice the explanation out loud, then repeat it once with a timer and a screen share.";
  }
  const wantsSoftAd = /\b(soft\s*ad|soft ad|subtle|not scammy|no hard sell|quiet|natural)\b|软广|自然|不要硬广/i.test(topic);
  if (wantsSoftAd) {
    return `Try ${brand} before your next live coding round if you freeze when someone watches you code.`;
  }

  const sanitized = ctaText
    .replace(/\s*(?:plus|and)?\s*interviewpeter20\b\.?/gi, ".")
    .replace(/\bdiscount\b/gi, "resource")
    .replace(/\s+/g, " ")
    .replace(/\s+\./g, ".")
    .trim();

  if (sanitized && !/\binterviewpeter20\b/i.test(sanitized)) {
    return sanitized;
  }
  return `Try ${brand} before your next live coding round if pressure makes you go silent.`;
}

function interviewCodingFallbackLines(
  topic: string,
  brand: string,
  cta: string,
  scriptMode: ScriptMode,
): string[] {
  const noAd = createIdeaExplicitlyDisablesAds(topic);
  const mentionsResources =
    /\b(free|resource|resources|github|repo|repos|roadmap|leetcode|mock interview|system design guide|study material|guide|guides)\b/i.test(topic);
  const mentionsFreeze =
    /\b(freeze|freezes|froze|panic|pressure|live round|watching your screen|watches your screen|under pressure|silent|buffering)\b/i.test(topic);
  const mentionsExplanation =
    /\b(approach|edge cases?|complexity|tradeoffs?|explain|explaining|structure|structured)\b/i.test(topic);
  const mentionsScreen =
    /\b(screen share|screen-share|cursor|live coding|coding round|technical round)\b/i.test(topic);

  if (scriptMode === "tool_or_resource") {
    return [
      "Stewie: Save the GitHub repo. It can help you find the patterns interviewers keep recycling.",
      "Peter: Wait, so one repo can stop me from doom-scrolling LeetCode forever?",
      "Stewie: It gives you the map: arrays, graphs, dynamic programming, and the usual system design traps.",
      "Peter: Bro, I love a free resource until the interviewer asks me to explain it live.",
      "Stewie: Exactly. A resource gives information. The live round tests retrieval under pressure.",
      "Peter: So the repo gets me the study plan, but not the panic plan?",
      "Stewie: Correct. Use the resource for the pattern, then practice saying the approach out loud.",
      `Peter: And ${brand} is where I rehearse the live explanation part?`,
      `Stewie: Precisely. ${cta}`,
    ];
  }

  if (scriptMode === "technical_explainer") {
    const lines = [
      "Stewie: The trick in coding interviews is not memorizing the answer. It is naming the mechanism.",
      "Peter: Mechanism? I thought I just needed to type fast and look employed.",
      "Stewie: No. You explain the invariant, the edge case, the complexity, and why your tradeoff is acceptable.",
      "Peter: Bro, I usually say hash map and hope the room respects me.",
      "Stewie: That is why candidates freeze. They know the move, but they cannot explain why the move works.",
      "Peter: So the real bug is my mouth, not my code?",
      "Stewie: Unfortunately, yes. The interviewer grades your reasoning while your cursor is still blinking.",
      noAd
        ? "Peter: So the fix is to rehearse the explanation, not buy another shortcut?"
        : `Peter: And ${brand} helps me keep that explanation in order?`,
      noAd ? `Stewie: Precisely. ${cta}` : `Stewie: Precisely. ${cta}`,
    ];
    return lines;
  }

  if (scriptMode === "fix_tutorial") {
    return [
      "Stewie: If you freeze in coding interviews, stop practicing like nobody is watching.",
      "Peter: Wait, my private LeetCode grind has been lying to me?",
      "Stewie: First, say the brute force approach before touching the keyboard.",
      "Peter: Painful, but at least I sound less like a haunted autocomplete.",
      "Stewie: Then name the optimization, the edge case, and the time complexity out loud.",
      "Peter: And when the interviewer stares into my soul?",
      "Stewie: Slow down, narrate the next small step, and do not let silence become the answer.",
      `Peter: So ${brand} is for practicing that live-pressure routine?`,
      `Stewie: Precisely. ${cta}`,
    ];
  }

  if (mentionsResources && mentionsFreeze) {
    return [
      "Stewie: Free coding resources can get you interviews. They do not save you when the live round starts.",
      "Peter: Wait, so the GitHub repo gets me the call, but the interviewer still cooks me?",
      "Stewie: Exactly. Practice feels calm because nobody is watching your cursor.",
      "Peter: Bro, the second they watch me type, my brain starts buffering.",
      mentionsExplanation
        ? "Stewie: That is the gap. You need the approach, edge cases, complexity, and tradeoffs in order while pressure is hitting."
        : "Stewie: That is the gap. You need a pattern plan before the call and a panic plan during it.",
      "Peter: So it is not just finding another roadmap?",
      "Stewie: No. The resource gets you in. Explaining clearly under pressure is the actual boss fight.",
      `Peter: And ${brand} is supposed to keep me from going silent?`,
      `Stewie: Precisely. ${cta}`,
    ];
  }

  if (mentionsExplanation || mentionsScreen || mentionsFreeze) {
    return [
      "Stewie: The brutal part of coding interviews is not the problem. It is explaining while your brain is on fire.",
      "Peter: Wait, so knowing the answer is still not enough?",
      "Stewie: Correct. The interviewer is listening for approach, edge cases, complexity, and tradeoffs.",
      "Peter: Bro, I can solve it alone and still sound like I just learned arrays yesterday.",
      "Stewie: That is why you need structure before panic starts making decisions for you.",
      "Peter: So the real test is talking while the clock is bullying me?",
      "Stewie: Exactly. Clear steps beat frantic typing every time.",
      `Peter: And ${brand} is the backup brain for that part?`,
      `Stewie: Precisely. ${cta}`,
    ];
  }

  return [
    `Stewie: Here is the brutal truth about ${topic}.`,
    "Peter: Wait, so that is why people keep getting cooked in coding interviews?",
    "Stewie: Exactly. Practice feels calm because nobody is watching your cursor.",
    "Peter: Bro, the second they watch me type, my brain starts buffering.",
    "Stewie: That is the trap. You need a pattern plan before the call and a panic plan during it.",
    "Peter: So it is not just solving the problem?",
    "Stewie: No. It is explaining the path while the clock is eating you alive.",
    `Peter: And ${brand} is supposed to keep me from going silent?`,
    `Stewie: Precisely. ${cta}`,
  ];
}

function genericCtaForTopic(topic: string): string {
  if (/(sleep|wake|wakeup|bedtime|起床|睡眠|睡觉|早起)/i.test(topic)) {
    return "Comment SLEEP below. He'll DM you the simple sleep and wake-up checklist.";
  }
  if (/(morning|energy|tired|fatigue|water|晨间|早晨|精力|疲劳|困|喝水|多喝水)/i.test(topic)) {
    return "Comment ENERGY below. He'll DM you the simple morning energy checklist.";
  }
  if (/(habit|routine|productivity|efficient|efficiency|高效|习惯|自律)/i.test(topic)) {
    return "Comment HABIT below. He'll DM you the simple habit checklist.";
  }
  if (/(study|learn|learning|school|学习|读书)/i.test(topic)) {
    return "Comment STUDY below. He'll DM you the simple study checklist.";
  }
  return "Comment PLAN below. He'll DM you the simple checklist.";
}

function callCta(topic: string): string {
  if (/(interview|面试)/i.test(topic)) {
    return "Comment CALL below. He'll DM you the live-call answer checklist.";
  }
  if (/(sales|client|customer|demo|pitch|销售|客户|演示)/i.test(topic)) {
    return "Comment CALL below. He'll DM you the client-call checklist.";
  }
  return "Comment CALL below. He'll DM you the meeting pressure checklist.";
}

function compensationCta(topic: string): string {
  if (/(equity|stock|rsu|股票|期权|股权)/i.test(topic)) {
    return "Comment EQUITY below. He'll DM you the equity offer checklist.";
  }
  if (/(level|underlevel|underleveled|职级|定级)/i.test(topic)) {
    return "Comment LEVELS below. He'll DM you the leveling negotiation checklist.";
  }
  return "Comment LEVELS below. He'll DM you the offer negotiation checklist.";
}

function cluelyFallbackLines(topic: string, cta: string): string[] {
  const meetingHook = /\b(meeting|call|sales|client|demo|presentation|manager|boss|performance review|standup|interview)\b|会议|电话|面试|销售|客户|汇报/i.test(topic);
  return [
    meetingHook
      ? "Stewie: The scariest part of work is not the meeting. It is the moment everyone waits for your answer."
      : `Stewie: Here is the brutal truth about ${topic}. The problem is not knowing nothing. It is freezing live.`,
    "Peter: Wait, so my brain can have the information and still refuse to speak?",
    "Stewie: Exactly. Pressure deletes context faster than your calendar creates meetings.",
    "Peter: Bro, I hear one serious question and suddenly become a loading screen.",
    "Stewie: That is why the real skill is keeping the thread, the stakes, and the next sentence in front of you.",
    "Peter: So the issue is not studying more notes. It is answering while the room is staring.",
    "Stewie: Precisely. The meeting is live, so your support has to be live too.",
    "Peter: And Cluely is the backup for that moment?",
    `Stewie: Exactly. ${cta}`,
  ];
}

function levelsFallbackLines(topic: string, cta: string): string[] {
  const hasOfferSignal = /\b(offer|salary|compensation|equity|rsu|bonus|level|underlevel|recruiter|negotiat|pay|tc|total comp)\b|薪资|工资|offer|股权|职级|谈判/i.test(topic);
  return [
    hasOfferSignal
      ? "Stewie: The most expensive career mistake is accepting an offer before you know what the level is worth."
      : `Stewie: Here is the compensation angle inside ${topic}. The title is not the receipt.`,
    "Peter: Wait, so the salary number can look good and still be a lowball?",
    "Stewie: Obviously. Base salary is only one piece. Level, equity, bonus, and location change the whole deal.",
    "Peter: Bro, I was about to negotiate using confidence and vibes.",
    "Stewie: That is how people get underleveled politely.",
    "Peter: So I need proof before I ask for more?",
    "Stewie: Exactly. You compare the offer against what similar roles actually pay.",
    "Peter: And levels.fyi is where I bring receipts?",
    `Stewie: Precisely. ${cta}`,
  ];
}

function dapitalCta(topic: string): string {
  if (/(creator|kol|influencer|fee|revenue|monetiz|创作者|分成)/i.test(topic)) {
    return "Comment CREATOR below. He'll DM you the creator trade-post checklist.";
  }
  if (/(private|spacex|neuralink|anduril|私募)/i.test(topic)) {
    return "Comment PRIVATE below. He'll DM you the private-market explainer checklist.";
  }
  if (/(feed|copy|follow|rank|ranking|leaderboard|跟单|排名)/i.test(topic)) {
    return "Comment FEED below. He'll DM you the social trading feed checklist.";
  }
  return "Comment ALPHA below. He'll DM you the global-alpha watchlist.";
}

function dapitalFallbackLines(topic: string, cta: string): string[] {
  const creatorHook = /(creator|kol|influencer|fee|revenue|monetiz|post|创作者|分成)/i.test(topic);
  const privateHook = /(private|spacex|neuralink|anduril|私募)/i.test(topic);
  const feedHook = /(feed|copy|follow|rank|ranking|leaderboard|跟单|排名)/i.test(topic);

  if (creatorHook) {
    return [
      "Stewie: Trading creators already post ideas for free. That is economically offensive.",
      "Peter: Wait, so they move volume and get paid in likes?",
      "Stewie: Precisely. The post creates attention, but the trading activity happens somewhere else.",
      "Peter: Bro, that is just affiliate marketing with extra chart trauma.",
      "Stewie: Dapital is building a feed where creators can share in trading fees generated by their posts.",
      "Peter: So the trading idea and the monetization finally live in the same room?",
      `Stewie: Exactly. ${cta}`,
    ];
  }

  if (privateHook) {
    return [
      "Stewie: Private-market names get attention because most people only see them after the headline is obvious.",
      "Peter: Wait, so SpaceX and Neuralink are not just words people use to farm engagement?",
      "Stewie: They are also signals. But access claims need receipts, not vibes.",
      "Peter: Bro, I was ready to buy a screenshot.",
      "Stewie: Dapital frames private-market curiosity inside a social-first trading product, but proof still matters.",
      "Peter: So I should want the source before I want the flex?",
      `Stewie: Exactly. ${cta}`,
    ];
  }

  if (feedHook) {
    return [
      "Stewie: The loudest trader on the feed is not automatically the best one.",
      "Peter: Wait, all caps is not a risk model?",
      "Stewie: Unfortunately no. Social feeds reward virality, not whether the trader was actually right.",
      "Peter: Bro, I have been following font size as financial analysis.",
      "Stewie: Dapital is building rankings around real trading performance instead of pure engagement.",
      "Peter: So the feed stops treating yelling as alpha?",
      `Stewie: Precisely. ${cta}`,
    ];
  }

  return [
    "Stewie: English Twitter is usually late to the trade.",
    "Peter: Wait, so I am buying the top because I only speak timeline?",
    "Stewie: Precisely. The move can start in Seoul, Tokyo, or a tiny token feed before your group chat wakes up.",
    "Peter: Bro, my trading strategy is reading a screenshot four hours late.",
    "Stewie: That is the language-arbitrage problem. The alpha is global, but most feeds reward local noise.",
    "Peter: So where do I see signal before the English victory lap?",
    `Stewie: Dapital is building that social-first trading feed. ${cta}`,
  ];
}

export function expandCreateIdeaToStudioScript({
  idea,
  companyId,
  companyName,
  ctaText,
  scriptMode,
}: CreateIdeaFallbackParams): string {
  const normalizedDialogue = normalizeStudioDialogueScript(idea);
  if (normalizedDialogue) {
    return normalizedDialogue;
  }

  const noAd = createIdeaExplicitlyDisablesAds(idea);
  const topic = compactIdea(idea);
  const brand = companyName.trim() || "the tool";
  const mode = scriptMode ?? "soft_ad_short";

  if (noAd) {
    if (mode === "fix_tutorial") {
      return [
        `Stewie: Here is the practical fix for ${topic}.`,
        "Peter: Good, because my current method is mostly panic followed by guessing.",
        "Stewie: First, define the exact result you need before changing anything.",
        "Peter: So I stop fixing five imaginary problems at once?",
        "Stewie: Correct. Then change the smallest testable step and check what actually improved.",
        "Peter: And if it still fails?",
        "Stewie: Keep the evidence, undo the bad change, and test the next likely cause.",
        "Peter: So the plan is observe, change one thing, and verify?",
        "Stewie: Exactly. Small verified steps turn a vague problem into a solvable one.",
      ].join("\n");
    }
    if (mode === "tool_or_resource") {
      return [
        `Stewie: Use one focused resource to understand ${topic}.`,
        "Peter: One resource? What happens to my collection of forty open tabs?",
        "Stewie: Close them. Pick the example that shows the mechanism, not the one with the loudest headline.",
        "Peter: Bro, I have been collecting links instead of learning.",
        "Stewie: Exactly. Read one explanation, reproduce its example, then change one input yourself.",
        "Peter: So the resource is only useful if I can use it without copying?",
        "Stewie: Correct. Retrieval and adaptation prove that the idea actually stuck.",
        "Peter: Then I keep the notes short and practice immediately?",
        "Stewie: Precisely. One useful example plus one repetition beats a folder you never open.",
      ].join("\n");
    }
    return [
      `Stewie: Here is the core mechanism behind ${topic}.`,
      "Peter: Please make it simpler than the explanation I pretended to understand.",
      "Stewie: Start with the input, identify the rule that changes it, and track the result after each step.",
      "Peter: So I should not memorize the final answer without the middle?",
      "Stewie: Correct. The middle is the mechanism. It tells you why the result changes and when it will not.",
      "Peter: What is the fastest way to see whether I understand it?",
      "Stewie: Use a tiny example, predict the next step, and compare your prediction with the actual result.",
      "Peter: So if my prediction is wrong, I found the part I need to learn?",
      "Stewie: Exactly. Explain the rule in one sentence, test it once, and keep the evidence.",
    ].join("\n");
  }

  if (companyId === "cluely") {
    return cluelyFallbackLines(topic, callCta(topic)).join("\n");
  }

  if (companyId === "levelsfyi") {
    return levelsFallbackLines(topic, compensationCta(topic)).join("\n");
  }

  if (companyId === "dapital") {
    return dapitalFallbackLines(topic, dapitalCta(topic)).join("\n");
  }

  if (isInterviewCodingIdea(topic)) {
    const cta = interviewCodingCta(topic, brand, ctaText);
    return interviewCodingFallbackLines(topic, brand, cta, mode).join("\n");
  }

  const cta = genericCtaForTopic(topic);
  if (mode === "tool_or_resource") {
    return [
      `Stewie: Save this resource before you overcomplicate ${topic}.`,
      "Peter: Wait, so I do not need another 40-tab research spiral?",
      `Stewie: No. You need one useful checklist, one concrete example, and one tiny first step for ${topic}.`,
      "Peter: Bro, I collect resources like trophies and then use none of them.",
      "Stewie: That is the trap. A resource only works when it turns into a repeatable action.",
      "Peter: So the point is not more links. It is less guessing.",
      `Stewie: Exactly. Use the resource to start ${topic}, then practice the first action immediately.`,
      noAd ? "Peter: So I use the resource and actually do the first step?" : "Peter: So where do I get the simple version instead of hoarding tabs?",
      `Stewie: Precisely. ${cta}`,
    ].join("\n");
  }

  if (mode === "technical_explainer") {
    return [
      `Stewie: The mechanism behind ${topic} is smaller than people make it.`,
      "Peter: Wait, so the secret is not becoming a totally different person by Monday?",
      `Stewie: Correct. ${topic} improves when the trigger is obvious, the action is tiny, and the feedback is immediate.`,
      "Peter: Bro, I keep trying to redesign my entire personality.",
      "Stewie: That is why it fails. Big identity promises collapse when the first step is vague.",
      "Peter: So the system matters more than the motivational speech?",
      `Stewie: Exactly. Make ${topic} easy to start before you make it impressive.`,
      noAd ? "Peter: So I test the system instead of shopping for motivation?" : "Peter: So where do I get the simple version instead of overthinking it?",
      `Stewie: Precisely. ${cta}`,
    ].join("\n");
  }

  if (mode === "fix_tutorial") {
    return [
      `Stewie: If ${topic} keeps falling apart, fix the first two minutes.`,
      "Peter: Wait, only two minutes? My plan has a 19-step villain arc.",
      "Stewie: First, choose the smallest visible action.",
      "Peter: Like something so easy I cannot negotiate with myself?",
      "Stewie: Then attach it to a trigger you already do, and give yourself immediate feedback.",
      "Peter: So I stop relying on future me, the least reliable employee?",
      `Stewie: Exactly. ${topic} needs a starting ritual, not a fantasy schedule.`,
      noAd ? "Peter: So I start with the smallest action and measure it?" : "Peter: So where do I get the simple checklist?",
      `Stewie: Precisely. ${cta}`,
    ].join("\n");
  }

  return [
    `Stewie: Here is the brutal truth about ${topic}.`,
    `Peter: Wait, so ${topic} is not just motivation and a pretty checklist?`,
    `Stewie: Exactly. Most people make ${topic} too big, too vague, and too easy to abandon.`,
    "Peter: Bro, I make a plan at night and betray it before lunch.",
    `Stewie: That is the trap. For ${topic}, make the trigger obvious, the first step tiny, and the reward immediate.`,
    "Peter: So I should stop trying to become a completely new person overnight?",
    `Stewie: Yes. Win the first two minutes, then let ${topic} build momentum instead of pressure.`,
    noAd ? "Peter: So I stop browsing and do the first two minutes?" : "Peter: So where do I get the simple version instead of overthinking it?",
    `Stewie: Precisely. ${cta}`,
  ].join("\n");
}

export function hasUsableStudioDialogueScript(value: string): boolean {
  return extractStudioDialogueLines(value).length >= 6;
}
