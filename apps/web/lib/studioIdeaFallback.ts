type CreateIdeaFallbackParams = {
  idea: string;
  companyId?: string;
  companyName: string;
  ctaText: string;
};

function compactIdea(value: string, maxLength = 220): string {
  const normalized = value
    .replace(/^(idea|topic|hook)\s*:\s*/i, "")
    .replace(/\b(?:Peter|Stewie)\s*:/gi, " ")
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

function interviewCodingFallbackLines(topic: string, brand: string, cta: string): string[] {
  const mentionsResources =
    /\b(free|resource|resources|github|repo|repos|roadmap|leetcode|mock interview|system design guide|study material|guide|guides)\b/i.test(topic);
  const mentionsFreeze =
    /\b(freeze|freezes|froze|panic|pressure|live round|watching your screen|watches your screen|under pressure|silent|buffering)\b/i.test(topic);
  const mentionsExplanation =
    /\b(approach|edge cases?|complexity|tradeoffs?|explain|explaining|structure|structured)\b/i.test(topic);
  const mentionsScreen =
    /\b(screen share|screen-share|cursor|live coding|coding round|technical round)\b/i.test(topic);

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

export function expandCreateIdeaToStudioScript({
  idea,
  companyId,
  companyName,
  ctaText,
}: CreateIdeaFallbackParams): string {
  const normalizedDialogue = normalizeStudioDialogueScript(idea);
  if (normalizedDialogue) {
    return normalizedDialogue;
  }

  const topic = compactIdea(idea);
  const brand = companyName.trim() || "the tool";

  if (companyId === "cluely") {
    return cluelyFallbackLines(topic, callCta(topic)).join("\n");
  }

  if (companyId === "levelsfyi") {
    return levelsFallbackLines(topic, compensationCta(topic)).join("\n");
  }

  if (isInterviewCodingIdea(topic)) {
    const cta = interviewCodingCta(topic, brand, ctaText);
    return interviewCodingFallbackLines(topic, brand, cta).join("\n");
  }

  const cta = genericCtaForTopic(topic);
  return [
    `Stewie: Here is the brutal truth about ${topic}.`,
    `Peter: Wait, so ${topic} is not just motivation and a pretty checklist?`,
    `Stewie: Exactly. Most people make ${topic} too big, too vague, and too easy to abandon.`,
    "Peter: Bro, I make a plan at night and betray it before lunch.",
    `Stewie: That is the trap. For ${topic}, make the trigger obvious, the first step tiny, and the reward immediate.`,
    "Peter: So I should stop trying to become a completely new person overnight?",
    `Stewie: Yes. Win the first two minutes, then let ${topic} build momentum instead of pressure.`,
    "Peter: So where do I get the simple version instead of overthinking it?",
    `Stewie: Precisely. ${cta}`,
  ].join("\n");
}

export function hasUsableStudioDialogueScript(value: string): boolean {
  return extractStudioDialogueLines(value).length >= 6;
}
