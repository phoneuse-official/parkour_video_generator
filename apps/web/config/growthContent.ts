import type { CompanyId } from "@/config/brand";

export type GrowthTopic = {
  id: string;
  label: string;
  keywords: string[];
  hook: string;
  pain: string;
  tip: string;
  mistake: string;
  brollSearchHints: string[];
};

export type GrowthSourceInput = {
  title?: string | null;
  text?: string | null;
  platform?: string | null;
  query?: string | null;
};

export const GROWTH_TOPIC_MAP: Record<CompanyId, GrowthTopic[]> = {
  interviewcoder: [
    {
      id: "interview-panic",
      label: "live interview panic",
      keywords: ["interview", "coding interview", "leetcode", "system design", "technical round", "oa"],
      hook: "if you freeze in interviews, the problem is usually pressure, not intelligence",
      pain: "brain becomes a blank Google Doc",
      tip: "say the brute force idea first, then improve it out loud so the interviewer sees your thinking",
      mistake: "silently coding for four minutes because silence feels safer than a rough plan",
      brollSearchHints: ["coding interview tips", "leetcode interview prep", "system design interview whiteboard"],
    },
    {
      id: "job-market",
      label: "job search leverage",
      keywords: ["job", "hiring", "layoff", "recruiter", "resume", "new grad", "internship"],
      hook: "the job market rewards proof faster than polite applications",
      pain: "sending resumes into a black hole with a cover letter attached",
      tip: "turn one project into a short demo, a pinned post, and a resume bullet with numbers",
      mistake: "applying to every role with the same resume and calling it a strategy",
      brollSearchHints: ["tech job market news", "resume project portfolio", "software engineer hiring"],
    },
    {
      id: "technical-learning",
      label: "technical learning",
      keywords: ["github", "python", "react", "sql", "algorithm", "backend", "frontend"],
      hook: "learning faster usually means shrinking the feedback loop",
      pain: "watching tutorials until confidence becomes a browser tab",
      tip: "build the smallest ugly version first, then only study the part that broke",
      mistake: "collecting roadmaps instead of shipping one tiny working thing",
      brollSearchHints: ["coding project tutorial", "github portfolio project", "software engineering roadmap"],
    },
  ],
  cluely: [
    {
      id: "meeting-panic",
      label: "meeting panic",
      keywords: ["meeting", "zoom", "call", "client", "sales", "standup", "manager"],
      hook: "the fastest way to sound smarter in meetings is to slow the first answer down",
      pain: "mouth opens before the thought has loaded",
      tip: "repeat the question in your own words, then answer with one point and one next step",
      mistake: "trying to sound impressive before confirming what people actually asked",
      brollSearchHints: ["meeting communication tips", "zoom call productivity", "workplace communication"],
    },
    {
      id: "dating-conversation",
      label: "dating conversation",
      keywords: ["dating", "date", "texting", "conversation", "social", "awkward"],
      hook: "good conversation is less about perfect lines and more about clean follow-ups",
      pain: "turning one normal text into a Supreme Court case",
      tip: "ask about the specific detail they gave you instead of jumping to a new topic",
      mistake: "interviewing them like a podcast guest because silence feels illegal",
      brollSearchHints: ["dating conversation tips", "texting advice", "social confidence"],
    },
    {
      id: "negotiation",
      label: "negotiation",
      keywords: ["negotiate", "salary", "offer", "raise", "performance review", "promotion"],
      hook: "negotiation gets easier when you stop treating it like a personality test",
      pain: "asking for more money like you are apologizing to the table",
      tip: "anchor on scope, market value, and recent wins before naming the ask",
      mistake: "giving a number before you have made the value obvious",
      brollSearchHints: ["salary negotiation tips", "performance review preparation", "job offer negotiation"],
    },
  ],
  levelsfyi: [],
  dapital: [
    {
      id: "market-news",
      label: "market news literacy",
      keywords: ["stock", "market", "fed", "inflation", "earnings", "rates", "cpi", "macro"],
      hook: "most market news is not a signal until you know what expectation it broke",
      pain: "watching a green candle and deciding you are suddenly an economist",
      tip: "ask whether the news changed growth, inflation, rates, or positioning before reacting",
      mistake: "trading the headline without checking what the market had already priced in",
      brollSearchHints: ["stock market news", "fed inflation rates", "earnings market reaction"],
    },
    {
      id: "risk-management",
      label: "risk management",
      keywords: ["risk", "trade", "stop loss", "position", "portfolio", "drawdown"],
      hook: "the boring part of trading is usually the part that keeps you alive",
      pain: "turning one bad entry into a full identity crisis",
      tip: "decide the invalidation point before the entry, then size the trade around that loss",
      mistake: "moving the stop because the chart hurt your feelings",
      brollSearchHints: ["trading risk management", "portfolio risk", "stop loss strategy"],
    },
    {
      id: "chart-psychology",
      label: "chart psychology",
      keywords: ["chart", "breakout", "liquidity", "support", "resistance", "volume"],
      hook: "a chart setup is weaker when everyone sees it and nobody is trapped",
      pain: "drawing twelve lines and calling it market structure",
      tip: "look for where late buyers or sellers would be forced to exit if price snaps back",
      mistake: "treating every breakout as truth before volume or follow-through confirms it",
      brollSearchHints: ["trading chart analysis", "support resistance volume", "liquidity sweep trading"],
    },
  ],
  luel: [],
  kled: [],
};

export function growthTopicsForCompany(companyId: CompanyId): GrowthTopic[] {
  return GROWTH_TOPIC_MAP[companyId] ?? [];
}

export function selectGrowthTopic(companyId: CompanyId, text: string): GrowthTopic {
  const topics = growthTopicsForCompany(companyId);
  if (topics.length === 0) {
    throw new Error(`No growth topics configured for ${companyId}.`);
  }
  const normalized = text.toLowerCase();
  return (
    topics
      .map((topic) => ({
        topic,
        score: topic.keywords.reduce(
          (total, keyword) => total + (normalized.includes(keyword.toLowerCase()) ? 1 : 0),
          0,
        ),
      }))
      .sort((left, right) => right.score - left.score)[0]?.topic ?? topics[0]
  );
}

export function growthCompanySourceFit(companyId: CompanyId, text: string): boolean {
  const lower = text.toLowerCase();
  if (companyId === "interviewcoder") {
    return /\b(interview|coding interview|technical round|online assessment|oa\b|leetcode|system design|recruiter|resume|job search|hiring|layoff|software engineer|developer|new grad|internship|faang|openai|anthropic|google|meta|amazon|microsoft|nvidia)\b/i.test(lower);
  }
  if (companyId === "cluely") {
    return /\b(meeting|zoom|teams|sales call|client call|standup|manager|boss|performance review|dating|first date|texting|conversation|awkward|panic|froze|freeze|what to say|negotiation|salary negotiation)\b/i.test(lower);
  }
  if (companyId === "dapital") {
    return /\b(crypto|bitcoin|ethereum|solana|token|wallet|defi|binance|coinbase|robinhood|trading|trader|trade setup|copy trading|social trading|stock|stocks|equity|earnings|fed|inflation|rates|cpi|portfolio|risk management|stop loss|chart|breakout|liquidity|whale|perpetuals?|private markets?|non-custodial|sec clears)\b/i.test(lower);
  }
  return false;
}

function compactGrowthText(value: string, maxLength: number): string {
  const cleaned = value
    .replace(/\bDiscovery query:\s*/gi, "")
    .replace(/\bhttps?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const truncated = cleaned.slice(0, maxLength + 1);
  const boundary = Math.max(
    truncated.lastIndexOf(": "),
    truncated.lastIndexOf("; "),
    truncated.lastIndexOf(", "),
    truncated.lastIndexOf(" "),
  );
  const cut = boundary >= Math.floor(maxLength * 0.62)
    ? truncated.slice(0, boundary)
    : cleaned.slice(0, maxLength);
  return cut.replace(/[-,:;]+$/g, "").trim();
}

function sourcePlatformLabel(platform?: string | null): string {
  if (platform === "x") return "X";
  if (platform === "instagram") return "Instagram";
  if (platform === "reddit") return "Reddit";
  if (platform === "linkedin") return "LinkedIn";
  if (platform === "web") return "news/source";
  return "source";
}

export function growthSourceTakeaway(source: GrowthSourceInput, topic: GrowthTopic): string {
  const headline = compactGrowthText(source.title ?? "", 96);
  if (headline) {
    return `${sourcePlatformLabel(source.platform)} angle: ${headline}`;
  }
  const body = compactGrowthText(source.text ?? "", 104);
  if (body) {
    return `${sourcePlatformLabel(source.platform)} angle: ${body}`;
  }
  const query = compactGrowthText(source.query ?? "", 80);
  if (query) {
    return `current search angle: ${query}`;
  }
  return `useful ${topic.label} angle`;
}

export function growthTitleFromSource(source: GrowthSourceInput, topic: GrowthTopic): string {
  const headline = compactGrowthText(source.title ?? "", 64);
  if (headline && headline.toLowerCase() !== topic.label.toLowerCase()) {
    return `${topic.label}: ${headline}`;
  }
  const body = compactGrowthText(source.text ?? "", 64);
  if (body && body.toLowerCase() !== topic.hook.toLowerCase()) {
    return `${topic.label}: ${body}`;
  }
  const query = compactGrowthText(source.query ?? "", 64);
  if (query) {
    return `${topic.label}: ${query}`;
  }
  return `${topic.label}: one useful rule`;
}

export function growthKeywordFromSource(source: GrowthSourceInput, topic: GrowthTopic): string {
  const headline = compactGrowthText(source.title ?? "", 72);
  const body = compactGrowthText(source.text ?? "", 72);
  const query = compactGrowthText(source.query ?? "", 80);
  const sourceAngle = headline || body || query;
  if (sourceAngle) {
    return `${topic.brollSearchHints[0] ?? topic.label} ${sourceAngle}`;
  }
  return topic.brollSearchHints[0] ?? topic.label;
}
