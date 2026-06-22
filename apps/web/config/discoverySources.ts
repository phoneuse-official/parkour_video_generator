import type { CompanyId } from "@/config/brand";
import type { DiscoveryConfig } from "@/lib/discovery/types";

const DEFAULT_X_HANDLES: Record<CompanyId, string[]> = {
  interviewcoder: [
    "InterviewCoder",
    "im_roy_lee",
    "abdullaababakre",
    "LeetCode",
    "hackerrank",
    "CodeSignalCom",
    "CoderPad",
    "HelloInterview",
    "interviewingio",
    "tryexponent",
    "pramp",
  ],
  cluely: ["cluely", "im_roy_lee", "otter_ai", "firefliesai", "ReadAI_"],
  luel: [
    "luel_ai",
    "LuelAI",
    "scale_AI",
    "huggingface",
    "databricks",
    "openai",
    "anthropicai",
    "runwayml",
  ],
  kled: [
    "kled_ai",
    "KledAI",
    "beermoneyglobal",
    "sidehustle",
    "PayPal",
    "Venmo",
    "OpenAI",
    "AnthropicAI",
    "scale_AI",
  ],
};

const DEFAULT_LINKEDIN_TARGET_URLS: Record<CompanyId, string[]> = {
  interviewcoder: [
    "https://www.linkedin.com/company/interviewcoder",
    "https://www.linkedin.com/company/leet-code",
    "https://www.linkedin.com/company/hello-interview",
    "https://www.linkedin.com/company/hackerrank",
    "https://www.linkedin.com/company/codesignal",
    "https://www.linkedin.com/company/coderpad",
    "https://www.linkedin.com/company/karat",
    "https://www.linkedin.com/company/interviewing-io",
    "https://www.linkedin.com/company/tryexponent",
    "https://www.linkedin.com/company/pramp",
  ],
  cluely: [
    "https://www.linkedin.com/company/cluely",
    "https://www.linkedin.com/company/otter-ai",
    "https://www.linkedin.com/company/fireflies-inc",
    "https://www.linkedin.com/company/fathom-video",
    "https://www.linkedin.com/company/readinc",
  ],
  luel: [
    "https://www.linkedin.com/company/luel-ai",
    "https://www.linkedin.com/company/scale-ai",
    "https://www.linkedin.com/company/huggingface",
    "https://www.linkedin.com/company/databricks",
  ],
  kled: [
    "https://www.linkedin.com/company/kled-ai",
    "https://www.linkedin.com/company/scale-ai",
    "https://www.linkedin.com/company/openai",
    "https://www.linkedin.com/company/anthropicresearch",
  ],
};

function csv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function mergeTargets(defaultTargets: string[], extraTargets: string | undefined): string[] {
  return Array.from(new Set([...defaultTargets, ...csv(extraTargets)]));
}

export const DISCOVERY_CONFIG: DiscoveryConfig = {
  freshnessHours: 48,
  scanCadenceMinutes: 120,
  manualRefreshEnabled: true,
  providerTimeoutMs: 60_000,
  maxCandidatesPerScan: 200,
  maxLlmScoresPerScan: 50,
  maxLlmScoresPerDay: 200,
  minCompositeScore: 50,
  weights: {
    engagementVelocity: 0.3,
    hookQuality: 0.3,
    bridgeable: 0.25,
    topicFit: 0.15,
  },
  reddit: {
    mode: "official-json",
    sorts: ["hot", "rising"],
    limitPerSubredditSort: 25,
    subreddits: {
      interviewcoder: [
        "cscareerquestions",
        "leetcode",
        "csMajors",
        "ExperiencedDevs",
        "codinginterview",
        "Salary",
        "recruitinghell",
        "jobs",
        "jobsearchhacks",
        "resumes",
        "careerguidance",
        "ITCareerQuestions",
        "programming",
        "webdev",
        "learnprogramming",
      ],
      cluely: [
        "cscareerquestions",
        "careerguidance",
        "jobs",
        "sales",
        "consulting",
        "productivity",
        "startups",
      ],
      luel: [
        "artificial",
        "MachineLearning",
        "datascience",
        "datasets",
        "DataHoarder",
        "LanguageTechnology",
        "LocalLLaMA",
        "Futurology",
        "videography",
      ],
      kled: [
        "beermoney",
        "sidehustle",
        "passive_income",
        "WorkOnline",
        "OnlineIncomeHustle",
        "BeerMoneyGlobal",
        "DataHoarder",
        "artificial",
        "ArtificialInteligence",
        "photography",
        "Flipping",
      ],
    },
  },
  x: {
    mode:
      process.env.APIFY_API_TOKEN || process.env.X_BEARER_TOKEN
        ? process.env.X_BEARER_TOKEN
          ? "official"
          : "apify"
        : "disabled",
    handles: {
      interviewcoder: mergeTargets(
        DEFAULT_X_HANDLES.interviewcoder,
        process.env.DISCOVERY_X_HANDLES_INTERVIEWCODER,
      ),
      cluely: mergeTargets(
        DEFAULT_X_HANDLES.cluely,
        process.env.DISCOVERY_X_HANDLES_CLUELY,
      ),
      luel: mergeTargets(
        DEFAULT_X_HANDLES.luel,
        process.env.DISCOVERY_X_HANDLES_LUEL,
      ),
      kled: mergeTargets(
        DEFAULT_X_HANDLES.kled,
        process.env.DISCOVERY_X_HANDLES_KLED,
      ),
    },
    searchQueries: {
      interviewcoder: [
        "coding interview",
        "leetcode",
        "system design interview",
        "technical interview",
        "failed coding interview",
        "onsite interview",
        "interviewer asked",
        "1000 applications no offers",
        "final interview ghosted",
        "got rejected after final interview",
        "new grad job search",
        "software engineer salary progression",
        "AI coding interview",
        "AI replacing software engineers",
        "job market is brutal",
        "resume not getting interviews",
        "edge cases",
        "time complexity",
        "blanked in interview",
        "OA coding test",
        "FAANG interview",
      ],
      cluely: [
        "job interview",
        "meeting anxiety",
        "sales call",
        "salary negotiation",
        "forgot what to say",
        "interview nerves",
        "AI meeting assistant",
      ],
      luel: [
        "AI training data marketplace",
        "rights cleared AI training data",
        "multimodal dataset licensing",
        "AI data contributors",
        "video dataset AI training",
        "audio dataset AI training",
        "synthetic data limitations",
        "AI copyright lawsuit training data",
        "data licensing generative AI",
      ],
      kled: [
        "get paid for photos",
        "camera roll income",
        "AI training data side hustle",
        "PayPal payout app",
        "side hustle apps",
        "upload photos get paid",
        "paid for data app",
        "phone photos AI training data",
        "camera roll side hustle",
      ],
    },
    minEngagement: 5,
  },
  linkedin: {
    mode: process.env.APIFY_API_TOKEN ? "apify" : "disabled",
    handles: {
      interviewcoder: mergeTargets(
        DEFAULT_LINKEDIN_TARGET_URLS.interviewcoder,
        process.env.DISCOVERY_LINKEDIN_HANDLES_INTERVIEWCODER,
      ),
      cluely: mergeTargets(
        DEFAULT_LINKEDIN_TARGET_URLS.cluely,
        process.env.DISCOVERY_LINKEDIN_HANDLES_CLUELY,
      ),
      luel: mergeTargets(
        DEFAULT_LINKEDIN_TARGET_URLS.luel,
        process.env.DISCOVERY_LINKEDIN_HANDLES_LUEL,
      ),
      kled: mergeTargets(
        DEFAULT_LINKEDIN_TARGET_URLS.kled,
        process.env.DISCOVERY_LINKEDIN_HANDLES_KLED,
      ),
    },
  },
  web: {
    mode: process.env.BRAVE_SEARCH_API_KEY ? "brave" : "disabled",
    maxResultsPerQuery: Number(process.env.DISCOVERY_WEB_RESULTS_PER_QUERY ?? 5),
    searchQueries: {
      interviewcoder: [
        "software engineer hiring 2026 report coding interviews",
        "coding interview AI tools detection 2026",
        "AI coding interview cheating candidates recruiters 2026",
        "AI layoffs tech hiring 2026 software engineers",
        "OpenAI Meta Google Amazon software engineer hiring news 2026",
        "H1B visa software engineer hiring freeze 2026",
        "AI replacing software engineers job market 2026",
        "technical interview ghosting data software engineers 2026",
        "FAANG coding interview process Google Meta Amazon 2026",
        "new grad software engineer hiring market 2026 data",
        "LeetCode interview experience Google Meta Amazon 2026",
        "coding interview anxiety candidates recruiters 2026",
        "software engineer interview pass rate data",
        "candidate ghosting recruiter survey 2026 tech jobs",
        "system design interview senior engineer hiring 2026",
        "OpenAI Meta Google software engineer hiring interview",
        "developer job market AI skills report 2026",
      ],
      cluely: [
        "AI meeting assistant market 2026 report",
        "sales call AI assistant live coaching 2026",
        "job interview AI assistant candidates 2026",
        "meeting productivity AI assistant statistics 2026",
      ],
      luel: [
        "AI training data marketplace 2026 report",
        "rights cleared AI training data licensing 2026",
        "multimodal dataset market 2026",
        "AI training data copyright lawsuit 2026",
        "video audio image dataset licensing AI 2026",
        "data labeling synthetic data limitations 2026",
        "enterprise AI data procurement training datasets",
        "creator data licensing AI marketplace",
      ],
      kled: [
        "Kled app get paid for photos",
        "Kled AI camera roll photos app",
        "Kled human data marketplace app",
        "Kled app store get paid for data",
        "get paid for camera roll photos",
        "AI training data side hustle app",
        "PayPal payout photo upload app",
        "side hustle apps upload photos get paid",
        "paid data app camera roll AI training",
        "make money from phone photos app",
      ],
    },
  },
  instagram: {
    mode: process.env.APIFY_API_TOKEN ? "apify" : "disabled",
    minViews: Number(process.env.DISCOVERY_INSTAGRAM_MIN_VIEWS ?? 30_000),
    maxPagesPerQuery: Number(process.env.DISCOVERY_INSTAGRAM_MAX_PAGES_PER_QUERY ?? 1),
    searchQueries: {
      interviewcoder: [
        "minecraft parkour",
        "minecraft parkour gameplay",
        "minecraft clutch parkour",
        "minecraft lava parkour",
        "viral minecraft parkour",
        "parkour gameplay",
      ],
      cluely: [
        "minecraft parkour",
        "minecraft parkour gameplay",
        "viral minecraft parkour",
        "parkour gameplay",
      ],
      luel: [
        "minecraft parkour",
        "minecraft parkour gameplay",
        "viral minecraft parkour",
        "parkour gameplay",
      ],
      kled: [
        "minecraft parkour",
        "minecraft parkour gameplay",
        "minecraft lava parkour",
        "viral minecraft parkour",
        "parkour gameplay",
      ],
    },
  },
};
