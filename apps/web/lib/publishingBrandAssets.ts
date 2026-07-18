import "server-only";

import { createHash } from "node:crypto";

import type { CompanyId } from "@/config/brand";

export type PublishingAvatarBrandId = CompanyId;

export type PublishingAvatarSceneComposition = {
  key: string;
  /** Concrete visual direction. This must remain free of factual claims. */
  sceneBrief: string;
};

export type PublishingAvatarSceneLane = {
  key: string;
  label: string;
  /** A short account/content vertical that can be stored with the generated bundle. */
  vertical: string;
  intent: string;
  compositions: readonly PublishingAvatarSceneComposition[];
};

export type PublishingAvatarBrandTheme = {
  companyId: PublishingAvatarBrandId;
  brandName: string;
  positioning: string;
  visualTone: string;
  requiredVisualRules: readonly string[];
  forbiddenVisuals: readonly string[];
  sceneLanes: readonly PublishingAvatarSceneLane[];
};

export type SelectedPublishingAvatarScene = {
  companyId: PublishingAvatarBrandId;
  brandName: string;
  laneKey: string;
  laneLabel: string;
  vertical: string;
  intent: string;
  compositionKey: string;
  sceneBrief: string;
  visualSignature: string;
  freshnessDirective: string;
};

export type PublishingAvatarReferenceIdentity = {
  id: string;
  kind: "peter" | "stewie";
  label: string;
  brandName: string;
  description: string;
  clothingContract?: string;
};

const STANDARD_FRESHNESS_DIRECTIONS = [
  "Use a confident three-quarter portrait with a strong foreground prop and clear depth behind the character.",
  "Use an energetic waist-up action pose with an asymmetrical environment and the face turned toward camera.",
  "Use a centered hero portrait with a clean silhouette, layered practical props, and restrained cinematic lighting.",
  "Use an over-the-desk or over-the-console composition while keeping the face and chest branding unobstructed.",
] as const;

const CLUELY_THEME: PublishingAvatarBrandTheme = {
  companyId: "cluely",
  brandName: "Cluely",
  positioning:
    "Cluely's 'cheat on everything' attitude: mischievous real-time backup for high-pressure conversations and screen-based work.",
  visualTone:
    "Bright electric blue, socially native, playful and slightly audacious; show the exact live moment where someone would want an invisible conversational advantage.",
  requiredVisualRules: [
    "The situation must read immediately as an interview, date, meeting, sales call, negotiation, presentation, or other live conversational pressure moment.",
    "Use scene props and body language to express real-time context and quick-thinking assistance, never a generic AI or corporate background.",
    "Keep Cluely's approved blue clothing treatment visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "spyware, hacking, surveillance, data theft, exposed-secret, or cybersecurity-crime imagery",
    "a generic blue gradient, empty logo wall, or floating chat icon with no recognizable real-world situation",
    "a second person, crowd, duplicate character, or visible conversation partner",
    "invented Cluely interface text, fake testimonials, fake metrics, or newly generated logos",
  ],
  sceneLanes: [
    {
      key: "interview",
      label: "Interview answer rescue",
      vertical: "job interview confidence",
      intent: "The exact second a difficult interview question lands and the character regains confidence.",
      compositions: [
        {
          key: "video-call-desk",
          sceneBrief: "A polished home-office video interview: laptop camera glow, tidy notes, an abstract question-card shape on screen, and Peter or Stewie leaning in with a ready answer.",
        },
        {
          key: "onsite-waiting-room",
          sceneBrief: "A modern onsite interview room moments before an answer, with a portfolio folder, glass-office depth, subtle microphone, and a composed ready-to-speak gesture.",
        },
      ],
    },
    {
      key: "date",
      label: "Date conversation save",
      vertical: "dating conversation confidence",
      intent: "A playful date setting where the character suddenly knows what to say next.",
      compositions: [
        {
          key: "restaurant-table",
          sceneBrief: "A stylish restaurant date from the empty opposite-seat viewpoint, with warm table lighting, two place settings, a subtle phone cue, and a charming confident expression.",
        },
        {
          key: "coffee-date",
          sceneBrief: "A modern coffee-shop date from across the table, with one unused cup suggesting the unseen partner, soft city bokeh, and an effortless conversation-ready pose.",
        },
      ],
    },
    {
      key: "meeting",
      label: "Meeting brain-freeze recovery",
      vertical: "work meetings and collaboration",
      intent: "A meeting turns serious and the character has a clear response instead of freezing.",
      compositions: [
        {
          key: "conference-table",
          sceneBrief: "A premium conference room with an empty presentation screen, notebook, speakerphone, and the character confidently taking the floor at the table.",
        },
        {
          key: "remote-standup",
          sceneBrief: "A remote team standup at a clean desk with abstract participant tiles, a desk microphone, and a quick confident hand gesture as the character answers live.",
        },
      ],
    },
    {
      key: "sales-call",
      label: "Sales-call closer",
      vertical: "sales calls and objection handling",
      intent: "The character handles a live objection and turns the call back toward the close.",
      compositions: [
        {
          key: "headset-call",
          sceneBrief: "A high-energy sales-call desk with headset, phone, unlabeled deal-stage cards, and the character confidently responding to an objection.",
        },
        {
          key: "demo-close",
          sceneBrief: "A sleek product-demo setup with an abstract screen, presentation remote, subtle upward momentum shapes, and a decisive closing gesture.",
        },
      ],
    },
    {
      key: "negotiation",
      label: "Negotiation backup",
      vertical: "salary and business negotiation",
      intent: "A tense negotiation becomes a calm, prepared counteroffer moment.",
      compositions: [
        {
          key: "salary-counter",
          sceneBrief: "A salary-negotiation desk with an unreadable offer folder, balanced scales motif, calculator, and the character calmly presenting a counteroffer.",
        },
        {
          key: "deal-table",
          sceneBrief: "A premium deal table with two unsigned document folders, fountain pen, restrained blue lighting, and a poised hold-the-line hand gesture.",
        },
      ],
    },
    {
      key: "presentation-qa",
      label: "Presentation Q&A",
      vertical: "presentations and public speaking",
      intent: "A difficult audience question becomes a crisp, confident answer.",
      compositions: [
        {
          key: "stage-qa",
          sceneBrief: "A modern presentation stage with abstract slides, spotlight depth, handheld clicker, and the character answering a difficult unseen audience question.",
        },
        {
          key: "boardroom-pitch",
          sceneBrief: "An executive boardroom pitch from the empty audience viewpoint, with an abstract diagram, tablet, and a confident point toward the key idea.",
        },
      ],
    },
    {
      key: "performance-review",
      label: "Performance-review composure",
      vertical: "career conversations",
      intent: "The character stays articulate during a high-stakes performance review.",
      compositions: [
        {
          key: "review-desk",
          sceneBrief: "A clean manager-office review setting viewed from the empty manager chair, with an unreadable review folder and the character making a calm evidence-based point.",
        },
        {
          key: "promotion-case",
          sceneBrief: "A modern office promotion conversation with a small portfolio of unlabeled achievement cards and the character confidently framing the case.",
        },
      ],
    },
    {
      key: "client-pitch",
      label: "Client-pitch confidence",
      vertical: "client communication",
      intent: "The character adapts a pitch in real time without losing momentum.",
      compositions: [
        {
          key: "studio-pitch",
          sceneBrief: "A bright creative-studio client pitch with samples, an abstract mood board, presentation tablet, and a lively persuasive pose.",
        },
        {
          key: "executive-call",
          sceneBrief: "A polished executive client call with desk microphone, abstract call panels, and the character confidently reframing a difficult question.",
        },
      ],
    },
  ],
};

const DAPITAL_THEME: PublishingAvatarBrandTheme = {
  companyId: "dapital",
  brandName: "Dapital",
  positioning:
    "Premium, global, receipts-over-vibes market intelligence and disciplined social trading discovery; never hype and never a profit promise.",
  visualTone:
    "Black, gold, deep green, premium editorial finance, global-market depth, restrained data motifs, and a calm risk-aware operator energy.",
  requiredVisualRules: [
    "Make the financial concept legible through physical props and environment rather than fabricated UI or readable claims.",
    "Favor research, risk discipline, global information flow, diversification, and supply-chain context over wealth fantasy.",
    "Keep the approved black Dapital clothing treatment and its existing brand details visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "guaranteed returns, easy money, profit promises, money rain, casino imagery, leverage hype, or get-rich-quick symbolism",
    "fake PnL, fake account balances, fake rankings, fake brokerage dashboards, fake exact percentages, prices, dates, or performance numbers",
    "a second person, crowd, duplicate character, or visible trader counterpart",
    "newly generated Dapital text or logos beyond the brand treatment already present in the supplied reference",
  ],
  sceneLanes: [
    {
      key: "market-research",
      label: "Global market research",
      vertical: "global market research",
      intent: "A serious research-desk view of markets across regions, assets, and information sources.",
      compositions: [
        {
          key: "research-ledger",
          sceneBrief: "A premium market research desk with a bound ledger, world-market map, unlabeled chart shapes, research notes, and the character calmly connecting the evidence.",
        },
        {
          key: "global-signal-room",
          sceneBrief: "A dark global signal room with three region clocks without labels, abstract market panels without numbers, and the character comparing information flow across time zones.",
        },
      ],
    },
    {
      key: "risk",
      label: "Risk and financial security",
      vertical: "risk management education",
      intent: "Protection, position discipline, and downside awareness rather than promised upside.",
      compositions: [
        {
          key: "security-shield",
          sceneBrief: "The character holds a refined black-and-gold security shield beside balanced risk blocks and a restrained downward-risk boundary motif.",
        },
        {
          key: "risk-control-desk",
          sceneBrief: "A risk-control desk with a balance scale, position-size blocks, closed vault detail, and the character making a measured stop-and-check gesture.",
        },
      ],
    },
    {
      key: "portfolio",
      label: "Disciplined portfolio",
      vertical: "portfolio discipline",
      intent: "Portfolio construction and rebalancing as measured tradeoffs, never guaranteed growth.",
      compositions: [
        {
          key: "rebalancing-scale",
          sceneBrief: "A gold balance scale with abstract asset blocks on each side, a disciplined rebalancing workspace, and the character adjusting the balance without any numbers.",
        },
        {
          key: "allocation-board",
          sceneBrief: "A premium allocation room with unlabeled segment shapes, research folders, diversified physical tokens, and the character reviewing tradeoffs.",
        },
      ],
    },
    {
      key: "macro",
      label: "Macro and employment",
      vertical: "macro economy education",
      intent: "Macro forces, employment, rates, and market transmission explained without invented releases.",
      compositions: [
        {
          key: "macro-briefing",
          sceneBrief: "A macro briefing room with abstract employment bars, rate-path curves without scales or numbers, a globe, and the character explaining the transmission chain.",
        },
        {
          key: "economic-dashboard",
          sceneBrief: "An editorial economic research setup with unlabeled indicator cards, factory and office silhouettes, and the character pointing to relationships rather than a fake statistic.",
        },
      ],
    },
    {
      key: "housing",
      label: "Housing market context",
      vertical: "housing and real-estate markets",
      intent: "Housing supply, demand, affordability, and rates shown as market structure rather than price prediction.",
      compositions: [
        {
          key: "housing-model",
          sceneBrief: "The character presents a detailed architectural house model beside restrained supply-and-demand shapes and an editorial city backdrop.",
        },
        {
          key: "property-research",
          sceneBrief: "A real-estate research desk with neighborhood model, key, rolled plans without text, and abstract rate and inventory motifs without numbers.",
        },
      ],
    },
    {
      key: "supply-chain",
      label: "Global supply chain",
      vertical: "global supply-chain markets",
      intent: "Show how source, production, shipping, and markets connect across regions.",
      compositions: [
        {
          key: "port-to-factory",
          sceneBrief: "A global port and factory panorama connected by restrained gold route lines, with containers, cargo ship, and the character tracing the supply chain.",
        },
        {
          key: "chip-supply-chain",
          sceneBrief: "A premium semiconductor supply-chain scene with abstract chip, factory, cargo, and global exchange nodes, plus the character connecting each stage.",
        },
      ],
    },
    {
      key: "export",
      label: "Export and trade flows",
      vertical: "exports and global trade",
      intent: "Cross-border trade routes and export demand without fabricated growth figures.",
      compositions: [
        {
          key: "export-port",
          sceneBrief: "A cinematic container port with cargo cranes, world route arcs, an unlabeled export notebook, and the character explaining cross-border flow.",
        },
        {
          key: "trade-corridor",
          sceneBrief: "A premium global trade corridor with ship, rail, warehouse, and restrained directional lines while the character surveys the full route.",
        },
      ],
    },
    {
      key: "market-signals",
      label: "Information-order advantage",
      vertical: "global market signals",
      intent: "Information moves across regions before an engagement-ranked feed catches up.",
      compositions: [
        {
          key: "timezone-flow",
          sceneBrief: "A dark editorial world map with unlabeled regional signal pulses moving through time zones, and the character studying who receives information first.",
        },
        {
          key: "receipts-over-vibes",
          sceneBrief: "A calm evidence desk contrasting a neat stack of verified-looking blank records with noisy abstract social cards, without readable claims or fake performance data.",
        },
      ],
    },
  ],
};

const LEVELSFYI_THEME: PublishingAvatarBrandTheme = {
  companyId: "levelsfyi",
  brandName: "levels.fyi",
  positioning:
    "Evidence-led salary transparency for comparing tech compensation, leveling, offers, and negotiation tradeoffs without inventing pay data.",
  visualTone:
    "Clean compensation editorial, neutral charcoal and white with restrained data accents, practical career-decision props, and a calm receipts-over-rumors energy.",
  requiredVisualRules: [
    "The situation must read as a tech compensation, job-level, offer-comparison, or negotiation decision rather than generic career advice.",
    "Express comparisons with physical folders, unlabeled bands, balanced blocks, ladders, or abstract charts; never fabricate readable salary data or a product interface.",
    "Keep the approved black levels.fyi hoodie and its existing brand treatment visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "invented salaries, compensation bands, percentages, company pay figures, offer details, dates, rankings, or readable compensation tables",
    "guaranteed raises, guaranteed negotiation outcomes, wealth fantasy, money rain, or get-rich-quick symbolism",
    "fake employer logos, fake offer letters, fake levels.fyi interface screens, or fake recruiter messages",
    "a second person, recruiter, crowd, duplicate character, or visible negotiation counterpart",
    "newly generated levels.fyi text or logos beyond the brand treatment already present in the supplied reference",
  ],
  sceneLanes: [
    {
      key: "offer-comparison",
      label: "Offer comparison",
      vertical: "tech offer comparison",
      intent: "Two offers become a structured comparison of their components rather than a decision based on headline salary.",
      compositions: [
        {
          key: "two-offer-desk",
          sceneBrief: "A clean decision desk with two unreadable offer folders, balanced component blocks, a calculator, and the character comparing the full packages without any numbers.",
        },
        {
          key: "tradeoff-board",
          sceneBrief: "An editorial comparison board with two columns of abstract base, equity, and bonus shapes, while the character weighs the tradeoffs without readable labels.",
        },
      ],
    },
    {
      key: "total-compensation",
      label: "Total compensation breakdown",
      vertical: "total compensation education",
      intent: "Base, equity, and bonus are treated as distinct parts of one compensation package.",
      compositions: [
        {
          key: "compensation-blocks",
          sceneBrief: "A polished workspace with three differently shaped compensation blocks and an empty total tray, with the character assembling the package logically.",
        },
        {
          key: "package-balance",
          sceneBrief: "A restrained balance-scale composition using abstract cash, equity, and bonus tokens with no currency amounts, while the character explains the mix.",
        },
      ],
    },
    {
      key: "leveling",
      label: "Leveling mismatch",
      vertical: "tech career leveling",
      intent: "The role title and actual scope are checked against a clear career ladder before accepting an offer.",
      compositions: [
        {
          key: "career-ladder",
          sceneBrief: "A modern career studio with an unlabeled stepped ladder, responsibility blocks, and the character checking where the role truly belongs.",
        },
        {
          key: "scope-map",
          sceneBrief: "A clean role-scope map made of abstract project and leadership nodes, with the character comparing responsibility to level without employer branding.",
        },
      ],
    },
    {
      key: "negotiation",
      label: "Offer negotiation",
      vertical: "compensation negotiation",
      intent: "Evidence and preparation turn a tense compensation conversation into a measured counteroffer.",
      compositions: [
        {
          key: "counteroffer-desk",
          sceneBrief: "An offer-negotiation desk viewed from the empty recruiter-chair perspective, with an unreadable folder, evidence cards, and a composed counteroffer gesture.",
        },
        {
          key: "negotiation-notes",
          sceneBrief: "A remote negotiation setup with blank benchmark notes, headset, calculator, and the character calmly presenting a prepared case.",
        },
      ],
    },
    {
      key: "equity-tradeoff",
      label: "Equity tradeoff",
      vertical: "equity and compensation tradeoffs",
      intent: "Equity is evaluated as one uncertain component of an offer rather than guaranteed wealth.",
      compositions: [
        {
          key: "equity-puzzle",
          sceneBrief: "A premium desk with abstract equity puzzle pieces, a risk-weight block, and the character fitting equity into the broader package without price claims.",
        },
        {
          key: "vesting-timeline",
          sceneBrief: "A clean unlabeled timeline made of four abstract milestones and a balance scale, with the character examining timing and uncertainty.",
        },
      ],
    },
    {
      key: "location",
      label: "Location and compensation",
      vertical: "location-adjusted compensation",
      intent: "Location and work arrangement are considered as context around an offer without inventing regional pay figures.",
      compositions: [
        {
          key: "city-comparison",
          sceneBrief: "Two stylized city miniatures beside an unlabeled offer folder and commute props, with the character comparing practical context without any city names or numbers.",
        },
        {
          key: "remote-hybrid",
          sceneBrief: "A split workspace showing home and office environments connected by a clean path, with the character evaluating the work arrangement as part of compensation.",
        },
      ],
    },
    {
      key: "market-benchmark",
      label: "Market benchmark",
      vertical: "tech salary benchmarking",
      intent: "A role is compared with an evidence range instead of a single rumor or anecdote.",
      compositions: [
        {
          key: "benchmark-bands",
          sceneBrief: "An editorial research wall with several unlabeled horizontal range bands and the character locating an offer within the market context without values.",
        },
        {
          key: "evidence-desk",
          sceneBrief: "A compensation research desk with blank source cards, a magnifier, and abstract distribution shapes while the character separates evidence from rumor.",
        },
      ],
    },
    {
      key: "promotion-scope",
      label: "Promotion scope review",
      vertical: "promotion and role scope",
      intent: "A promotion conversation checks responsibility, level, and compensation together rather than relying on title alone.",
      compositions: [
        {
          key: "promotion-case",
          sceneBrief: "A modern review room with a blank promotion folder, responsibility blocks, and the character presenting a clear evidence-based case.",
        },
        {
          key: "title-versus-scope",
          sceneBrief: "A clean comparison scene with a small title plaque shape beside a larger scope map, while the character points out the mismatch without readable text.",
        },
      ],
    },
  ],
};

const KLED_THEME: PublishingAvatarBrandTheme = {
  companyId: "kled",
  brandName: "Kled",
  positioning:
    "A consent-based, phone-first human-data marketplace where ordinary camera-roll photos, videos, and files can become useful AI training data without guaranteed earnings.",
  visualTone:
    "Bright creator-native mobile imagery, everyday camera-roll moments, clean upload cues, playful curiosity, and a human side-hustle feel that stays credible rather than spammy.",
  requiredVisualRules: [
    "The scene must center ordinary human-created photos, videos, files, a phone camera roll, or a consent-based upload task rather than generic AI imagery.",
    "Show real everyday content categories through physical scenes and thumbnail-like shapes, but keep every interface element abstract and unreadable.",
    "Keep the approved white Kled shirt and its existing brand treatment visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "guaranteed income, passive-income promises, instant wealth, money rain, casino imagery, or fabricated payout amounts",
    "stolen private data, surveillance, scraping, hidden recording, breached accounts, or uploads without consent",
    "adult, sexual, suggestive, OnlyFans, NSFW, or voyeuristic camera-roll imagery",
    "fake banking, PayPal, Venmo, Solana, Kled app, earnings, notification, or upload UI with readable details",
    "a second person, crowd, duplicate character, visible data buyer, or visible contributor counterpart",
    "newly generated Kled text or logos beyond the brand treatment already present in the supplied reference",
  ],
  sceneLanes: [
    {
      key: "camera-roll",
      label: "Everyday camera roll",
      vertical: "camera-roll data contribution",
      intent: "Ordinary daily-life photos are recognized as potentially useful training material without making an earnings promise.",
      compositions: [
        {
          key: "phone-gallery",
          sceneBrief: "The character holds a phone with an abstract camera-roll grid showing unreadable food, pet, travel, and desk thumbnails in a bright creator workspace.",
        },
        {
          key: "photo-sort",
          sceneBrief: "A playful photo-sorting desk with unlabeled everyday snapshots, a phone, and the character organizing useful categories before an upload.",
        },
      ],
    },
    {
      key: "food-photos",
      label: "Food and daily-life photos",
      vertical: "everyday image data",
      intent: "A familiar meal or daily object becomes a clear example of normal, non-sensitive human data.",
      compositions: [
        {
          key: "lunch-photo",
          sceneBrief: "A bright café table where the character photographs an ordinary meal with a phone, surrounded by a few abstract thumbnail cards and no other diner.",
        },
        {
          key: "kitchen-capture",
          sceneBrief: "A clean home kitchen scene with the character capturing everyday ingredients and objects for an organized, consent-based data task.",
        },
      ],
    },
    {
      key: "travel-activity",
      label: "Travel and activity photos",
      vertical: "travel and activity data",
      intent: "Normal vacation and activity photos show the variety already present in a personal camera roll.",
      compositions: [
        {
          key: "travel-camera",
          sceneBrief: "A cheerful travel overlook with the character taking a landscape photo, a small daypack, and abstract photo thumbnails floating near the phone.",
        },
        {
          key: "activity-capture",
          sceneBrief: "An outdoor walking-trail scene with the character recording a simple first-person activity clip using a phone mounted safely in hand.",
        },
      ],
    },
    {
      key: "pet-and-home",
      label: "Pet and home moments",
      vertical: "everyday lifestyle data",
      intent: "Safe, ordinary home and pet content illustrates human variety without exposing sensitive information.",
      compositions: [
        {
          key: "pet-photo",
          sceneBrief: "A cozy living-room setup with a pet bed and toys but no visible animal or other character, while the character reviews an abstract pet-photo thumbnail on a phone.",
        },
        {
          key: "home-objects",
          sceneBrief: "A tidy home desk with common objects arranged for a simple image-capture task and the character photographing them one at a time.",
        },
      ],
    },
    {
      key: "cloud-upload",
      label: "Phone and cloud upload",
      vertical: "data upload workflow",
      intent: "Chosen files move from a personal device into a clearly consented upload workflow.",
      compositions: [
        {
          key: "device-to-cloud",
          sceneBrief: "A creator desk with phone and laptop connected by restrained upload-flow shapes, while the character deliberately selects a small set of files.",
        },
        {
          key: "file-selection",
          sceneBrief: "An over-the-desk view of the character sorting abstract photo and video cards into a chosen upload tray, with unselected content kept separate.",
        },
      ],
    },
    {
      key: "consent-control",
      label: "Consent and control",
      vertical: "consensual human data",
      intent: "The contributor visibly chooses what is shared and keeps control of the selection.",
      compositions: [
        {
          key: "permission-check",
          sceneBrief: "A clean privacy-conscious workspace with a physical permission check token, selected and unselected file trays, and the character making a deliberate confirmation gesture.",
        },
        {
          key: "selective-share",
          sceneBrief: "A phone-first scene with a small set of chosen thumbnail cards moving through an open gate while private cards remain securely closed away.",
        },
      ],
    },
    {
      key: "data-task",
      label: "Matched data task",
      vertical: "human data collection tasks",
      intent: "A specific, ordinary capture request becomes a focused creator task without fabricated instructions or rewards.",
      compositions: [
        {
          key: "capture-kit",
          sceneBrief: "A bright creator table with phone tripod, simple household objects, blank task card, and the character preparing a small image-capture session.",
        },
        {
          key: "video-task",
          sceneBrief: "A casual home recording corner with a phone rig, neutral backdrop, blank storyboard cards, and the character preparing a short everyday demonstration clip.",
        },
      ],
    },
    {
      key: "completed-contribution",
      label: "Completed contribution",
      vertical: "creator data contribution",
      intent: "A successfully completed upload feels useful and rewarding without implying a specific or guaranteed payout.",
      compositions: [
        {
          key: "upload-complete",
          sceneBrief: "A celebratory but restrained creator desk with a completed upload tray, abstract confirmation glow, and the character looking satisfied without money or numbers.",
        },
        {
          key: "value-exchange",
          sceneBrief: "A clean scene with approved content cards on one side and a simple neutral reward token on the other, while the character acknowledges a fair exchange without currency claims.",
        },
      ],
    },
  ],
};

const LUEL_THEME: PublishingAvatarBrandTheme = {
  companyId: "luel",
  brandName: "Luel",
  positioning:
    "A premium marketplace and collection engine for curated, rights-cleared AI training data supplied by verified contributors.",
  visualTone:
    "Premium enterprise data-studio imagery, a reference-led brand palette, clean capture environments, physical media and licensing cues, and a credible human-to-model data supply chain.",
  requiredVisualRules: [
    "The scene must communicate rights-cleared collection, contributor verification, multimodal data quality, or enterprise dataset delivery rather than generic artificial intelligence.",
    "Use real capture tools, media cards, organized trays, and secure handoff motifs; keep interfaces abstract and make consent and provenance feel deliberate.",
    "Keep the approved Luel clothing and existing brand treatment from the supplied workflow reference visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "web scraping, stolen content, copyright infringement, surveillance, hidden recording, breached systems, or data acquired without consent",
    "fabricated customer logos, dataset sizes, collection speeds, payouts, prices, rankings, legal claims, or performance metrics",
    "cheap data-broker, spam, get-rich-quick, money-rain, or anonymous hacker imagery",
    "a second person, crowd, duplicate character, visible enterprise buyer, or visible contributor counterpart",
    "newly generated Luel text or logos beyond the brand treatment already present in the supplied reference",
  ],
  sceneLanes: [
    {
      key: "rights-clearance",
      label: "Rights-cleared data",
      vertical: "data licensing and provenance",
      intent: "Media moves through an explicit permission and provenance check before becoming training data.",
      compositions: [
        {
          key: "provenance-desk",
          sceneBrief: "A premium review desk with organized media cards, blank permission records, a seal motif, and the character checking provenance before approval.",
        },
        {
          key: "licensed-library",
          sceneBrief: "A secure curated media library with image, video, and audio containers, restrained permission markers, and the character presenting an approved collection.",
        },
      ],
    },
    {
      key: "verified-contributors",
      label: "Verified contributor network",
      vertical: "verified data contribution",
      intent: "Contributor-supplied media is organized around verification and consent without showing or fabricating individual people.",
      compositions: [
        {
          key: "verification-station",
          sceneBrief: "A clean verification station with abstract contributor cards, approved media trays, and the character confirming a rights-cleared submission.",
        },
        {
          key: "network-map",
          sceneBrief: "A tasteful global contributor map made of unlabeled nodes feeding into one curated collection, with the character tracing the permission-aware flow.",
        },
      ],
    },
    {
      key: "video-data",
      label: "Video data collection",
      vertical: "rights-cleared video datasets",
      intent: "A structured video-capture environment produces useful, consented training footage.",
      compositions: [
        {
          key: "video-studio",
          sceneBrief: "A compact capture studio with camera, soft lights, blank storyboard frames, and the character preparing a controlled product-demonstration recording.",
        },
        {
          key: "pov-capture",
          sceneBrief: "A first-person capture workbench with wearable camera gear, ordinary task props, and the character reviewing safe recording coverage.",
        },
      ],
    },
    {
      key: "audio-data",
      label: "Audio and voice data",
      vertical: "rights-cleared audio datasets",
      intent: "Clean audio is captured deliberately with consent and useful recording conditions.",
      compositions: [
        {
          key: "voice-booth",
          sceneBrief: "A professional voice booth with studio microphone, acoustic panels, blank prompt cards, and the character monitoring a clean recording session.",
        },
        {
          key: "field-audio",
          sceneBrief: "A controlled field-recording setup with handheld recorder, headphones, environmental props, and the character checking sound quality.",
        },
      ],
    },
    {
      key: "image-data",
      label: "Image data collection",
      vertical: "rights-cleared image datasets",
      intent: "A diverse but carefully organized image collection is captured and reviewed for quality.",
      compositions: [
        {
          key: "object-capture",
          sceneBrief: "A clean object-photography table with camera, softbox, turntable, everyday objects, and the character checking consistent capture angles.",
        },
        {
          key: "image-curation",
          sceneBrief: "An editorial curation desk with abstract image cards sorted by visual variety and quality, while the character removes unusable duplicates.",
        },
      ],
    },
    {
      key: "custom-campaign",
      label: "Custom data campaign",
      vertical: "custom dataset collection",
      intent: "A specialized data need becomes a structured, rights-aware collection plan.",
      compositions: [
        {
          key: "campaign-workbench",
          sceneBrief: "A premium campaign workbench with blank collection brief, capture kit, media-type samples, and the character assembling the right workflow.",
        },
        {
          key: "collection-blueprint",
          sceneBrief: "A clean collection studio with an abstract sequence from brief to capture to review, and the character directing the workflow without readable labels.",
        },
      ],
    },
    {
      key: "quality-review",
      label: "Dataset quality review",
      vertical: "training data quality",
      intent: "Collected media is checked for coverage, consistency, and usability before delivery.",
      compositions: [
        {
          key: "quality-lab",
          sceneBrief: "A premium quality lab with media sample trays, magnifier, abstract coverage grid, and the character inspecting consistency without numeric claims.",
        },
        {
          key: "duplicate-check",
          sceneBrief: "An organized review wall with varied media cards and a few duplicates being removed, while the character improves dataset diversity.",
        },
      ],
    },
    {
      key: "secure-delivery",
      label: "Secure dataset delivery",
      vertical: "enterprise dataset delivery",
      intent: "An approved collection is packaged and handed off with licensing and provenance intact.",
      compositions: [
        {
          key: "curated-handoff",
          sceneBrief: "A secure enterprise handoff scene with sealed media containers, blank licensing folder, and the character presenting a curated dataset package.",
        },
        {
          key: "data-supply-chain",
          sceneBrief: "A cinematic data-supply-chain room showing capture, verification, curation, and secure delivery as physical stations connected by restrained light paths.",
        },
      ],
    },
  ],
};

const INTERVIEWCODER_THEME: PublishingAvatarBrandTheme = {
  companyId: "interviewcoder",
  brandName: "InterviewCoder",
  positioning:
    "Tactical, slightly chaotic real-time backup for the pressure of technical and coding interviews.",
  visualTone:
    "High-contrast yellow and black, energetic developer workspace, practical interview pressure, code-adjacent props, and a visible transition from panic to a structured solution.",
  requiredVisualRules: [
    "The scene must unmistakably concern a coding or technical interview rather than generic software development.",
    "Show interview pressure through a timer shape, camera, whiteboard, microphone, system diagram, or live-coding desk, but do not render readable code or questions.",
    "Keep InterviewCoder's approved yellow clothing treatment and existing wing/wordmark details visually dominant on the character.",
  ],
  forbiddenVisuals: [
    "generic hacker imagery, cybercrime, green code rain, masks, or security-breach symbolism",
    "readable generated code, fake interview questions, fake scorecards, fake employer logos, or invented product interface",
    "a second person, panel, crowd, duplicate character, or visible interviewer",
    "newly generated InterviewCoder text or logos beyond the brand treatment already present in the supplied reference",
  ],
  sceneLanes: [
    {
      key: "live-coding",
      label: "Live-coding survival",
      vertical: "live coding interviews",
      intent: "A timed live-coding round where the character turns panic into a clear solution plan.",
      compositions: [
        {
          key: "screen-share-desk",
          sceneBrief: "A live-coding desk with camera, microphone, timer shape without numbers, abstract code blocks, and the character confidently explaining the next step.",
        },
        {
          key: "pairing-console",
          sceneBrief: "A technical interview console from the empty interviewer viewpoint, with abstract editor panels, scratchpad, and the character thinking aloud with a decisive gesture.",
        },
      ],
    },
    {
      key: "system-design",
      label: "System-design clarity",
      vertical: "system design interviews",
      intent: "A complex architecture question becomes a structured tradeoff discussion.",
      compositions: [
        {
          key: "architecture-whiteboard",
          sceneBrief: "A system-design whiteboard with unlabeled boxes and arrows, sticky-note shapes, and the character calmly explaining tradeoffs.",
        },
        {
          key: "scale-diagram",
          sceneBrief: "A modern architecture studio with abstract service nodes and flow lines, plus the character comparing two design paths without readable labels.",
        },
      ],
    },
    {
      key: "recruiter-screen",
      label: "Technical recruiter screen",
      vertical: "technical recruiter screens",
      intent: "A first-round technical screen where the character sounds prepared and concise.",
      compositions: [
        {
          key: "phone-screen",
          sceneBrief: "A polished technical phone-screen desk with headset, resume folder without text, laptop camera, and a concise ready-to-answer expression.",
        },
        {
          key: "video-intro",
          sceneBrief: "A remote recruiter-screen setup with abstract call tile, portfolio props, and the character delivering a clear technical introduction.",
        },
      ],
    },
    {
      key: "behavioral",
      label: "Behavioral story structure",
      vertical: "behavioral tech interviews",
      intent: "The character organizes a pressured behavioral answer into a clear story.",
      compositions: [
        {
          key: "story-cards",
          sceneBrief: "An interview desk with four blank story-sequence cards, subtle camera light, and the character arranging a clear response structure.",
        },
        {
          key: "leadership-example",
          sceneBrief: "A clean office interview setting with an abstract project timeline and the character confidently explaining a leadership example.",
        },
      ],
    },
    {
      key: "debugging",
      label: "Debugging under pressure",
      vertical: "debugging interviews",
      intent: "A broken technical task becomes a methodical debugging walkthrough.",
      compositions: [
        {
          key: "bug-trace",
          sceneBrief: "A debugging workstation with abstract error blocks, magnifier, flow arrows, and the character isolating the root cause step by step.",
        },
        {
          key: "test-failure",
          sceneBrief: "A live interview desk with red and green status shapes but no text, a test-path diagram, and the character calmly narrowing the failure.",
        },
      ],
    },
    {
      key: "algorithm-freeze",
      label: "Algorithm brain-freeze rescue",
      vertical: "algorithm interview practice",
      intent: "A blank-mind algorithm moment becomes a structured approach with edge cases.",
      compositions: [
        {
          key: "array-blocks",
          sceneBrief: "A coding-interview whiteboard with abstract array blocks, pointers without labels, timer shape, and the character discovering the pattern.",
        },
        {
          key: "graph-path",
          sceneBrief: "A technical interview scene with a clean node-and-edge puzzle, scratchpad, and the character tracing a solution path with renewed confidence.",
        },
      ],
    },
    {
      key: "edge-cases",
      label: "Edge-case review",
      vertical: "coding interview edge cases",
      intent: "The character catches the case that would otherwise fail after explaining the main solution.",
      compositions: [
        {
          key: "checklist-review",
          sceneBrief: "A live-coding desk with a blank checklist, boundary blocks, test-path arrows, and the character catching a final edge case.",
        },
        {
          key: "complexity-tradeoff",
          sceneBrief: "A technical whiteboard contrasting two abstract solution paths, balance scale motif, and the character explaining the tradeoff.",
        },
      ],
    },
    {
      key: "technical-panel",
      label: "Technical deep-dive",
      vertical: "technical interview communication",
      intent: "A deep follow-up question becomes a clear verbal explanation of assumptions and tradeoffs.",
      compositions: [
        {
          key: "deep-dive-board",
          sceneBrief: "A focused technical interview room with an abstract architecture board, desk microphone, and the character confidently defending assumptions.",
        },
        {
          key: "tradeoff-explanation",
          sceneBrief: "A remote technical deep-dive with two abstract option cards, a camera light, and the character explaining why one path fits the constraints.",
        },
      ],
    },
  ],
};

export const PUBLISHING_AVATAR_BRAND_THEMES: Readonly<
  Record<PublishingAvatarBrandId, PublishingAvatarBrandTheme>
> = {
  interviewcoder: INTERVIEWCODER_THEME,
  cluely: CLUELY_THEME,
  dapital: DAPITAL_THEME,
  levelsfyi: LEVELSFYI_THEME,
  kled: KLED_THEME,
  luel: LUEL_THEME,
};

function assertSupportedBrand(companyId: CompanyId): asserts companyId is PublishingAvatarBrandId {
  if (!(companyId in PUBLISHING_AVATAR_BRAND_THEMES)) {
    throw new Error(`Publishing avatar scenes are not configured for company: ${companyId}`);
  }
}

function stableNumber(value: string): number {
  return createHash("sha256").update(value).digest().readUInt32BE(0);
}

function baseVisualSignature(
  companyId: PublishingAvatarBrandId,
  laneKey: string,
  compositionKey: string,
): string {
  return `publishing-avatar-v1:${companyId}:${laneKey}:${compositionKey}`;
}

export function getPublishingAvatarBrandTheme(companyId: CompanyId): PublishingAvatarBrandTheme {
  assertSupportedBrand(companyId);
  return PUBLISHING_AVATAR_BRAND_THEMES[companyId];
}

export function listPublishingAvatarSceneLanes(companyId: CompanyId): readonly PublishingAvatarSceneLane[] {
  return getPublishingAvatarBrandTheme(companyId).sceneLanes;
}

/**
 * Picks a deterministic, unused scene composition. `batchOrdinal` rotates the
 * starting position even before a caller has persisted the prior batch item;
 * `usedVisualSignatures` makes the same rule work against stored history.
 *
 * A finite scene library will eventually be exhausted. At that point the
 * selector keeps the lane but emits a new revision signature and a different
 * camera/composition directive, so an account can continue generating without
 * silently reusing the exact same visual recipe.
 */
export function selectPublishingAvatarScene(input: {
  companyId: CompanyId;
  seedKey: string;
  batchOrdinal?: number;
  usedVisualSignatures?: readonly string[];
}): SelectedPublishingAvatarScene {
  const theme = getPublishingAvatarBrandTheme(input.companyId);
  const candidates = theme.sceneLanes.flatMap((lane) =>
    lane.compositions.map((composition) => ({ lane, composition })),
  );
  if (candidates.length === 0) {
    throw new Error(`Publishing avatar scene library is empty for company: ${theme.companyId}`);
  }

  const batchOrdinal = Math.max(0, Math.trunc(input.batchOrdinal ?? 0));
  const used = new Set((input.usedVisualSignatures ?? []).map((value) => value.trim()).filter(Boolean));
  const start = (stableNumber(`${theme.companyId}\n${input.seedKey}`) + batchOrdinal) % candidates.length;

  let selectedIndex = -1;
  let revision = 0;
  for (let offset = 0; offset < candidates.length; offset += 1) {
    const candidateIndex = (start + offset) % candidates.length;
    const candidate = candidates[candidateIndex]!;
    const signature = baseVisualSignature(theme.companyId, candidate.lane.key, candidate.composition.key);
    if (!used.has(signature)) {
      selectedIndex = candidateIndex;
      break;
    }
  }

  if (selectedIndex < 0) {
    selectedIndex = start;
    const selected = candidates[selectedIndex]!;
    const base = baseVisualSignature(theme.companyId, selected.lane.key, selected.composition.key);
    revision = 2;
    while (used.has(`${base}:revision-${revision}`)) revision += 1;
  }

  const { lane, composition } = candidates[selectedIndex]!;
  const base = baseVisualSignature(theme.companyId, lane.key, composition.key);
  const visualSignature = revision > 0 ? `${base}:revision-${revision}` : base;
  const freshnessIndex = (selectedIndex + batchOrdinal + Math.max(0, revision - 1))
    % STANDARD_FRESHNESS_DIRECTIONS.length;

  return {
    companyId: theme.companyId,
    brandName: theme.brandName,
    laneKey: lane.key,
    laneLabel: lane.label,
    vertical: lane.vertical,
    intent: lane.intent,
    compositionKey: composition.key,
    sceneBrief: composition.sceneBrief,
    visualSignature,
    freshnessDirective: STANDARD_FRESHNESS_DIRECTIONS[freshnessIndex]!,
  };
}

export function buildPublishingAvatarReferencePrompt(input: {
  scene: SelectedPublishingAvatarScene;
  reference: PublishingAvatarReferenceIdentity;
  optionalDirection?: string;
  /** A visual-QA repair note for one retry. It may tighten, but never relax, the hard rules. */
  correction?: string;
}): string {
  const theme = getPublishingAvatarBrandTheme(input.scene.companyId);
  if (input.scene.companyId !== theme.companyId) {
    throw new Error("Publishing avatar scene and brand theme do not match.");
  }
  const suppliedBrand = input.reference.brandName.normalize("NFKC").trim().toLowerCase();
  if (suppliedBrand && suppliedBrand !== theme.brandName.toLowerCase()) {
    throw new Error(
      `Character reference brand ${input.reference.brandName} does not match ${theme.brandName}.`,
    );
  }
  const optionalDirection = input.optionalDirection?.normalize("NFKC").trim().slice(0, 600);
  const correction = input.correction?.normalize("NFKC").trim().slice(0, 800);

  return [
    "Create a new square social-media account avatar by using the supplied image as the character reference.",
    "This is a full-scene reference-guided image edit, not a background replacement or a compositing task.",
    `Approved reference: ${input.reference.label} (${input.reference.kind}), reference id ${input.reference.id}.`,
    `Reference description: ${input.reference.description}`,
    `Brand: ${theme.brandName}`,
    `Brand positioning: ${theme.positioning}`,
    `Brand visual tone: ${theme.visualTone}`,
    `Scene lane: ${input.scene.laneLabel}`,
    `Scene intent: ${input.scene.intent}`,
    `Full-scene brief: ${input.scene.sceneBrief}`,
    `Composition variation: ${input.scene.freshnessDirective}`,
    "REFERENCE IDENTITY AND OUTFIT — HARD REQUIREMENTS:",
    `- The supplied reference is the only character identity. Preserve the same recognizable ${input.reference.kind} face, head shape, hair, glasses when present, body proportions, line-art language, and cartoon rendering style.`,
    `- Preserve the approved ${theme.brandName} outfit's garment type, colors, placement, and existing brand treatment from the reference. Do not change brands, recolor the outfit, redesign it, or dress the character in a new costume.`,
    "- Re-pose and re-render that same character naturally inside the new scene. You may change pose, gesture, expression, camera angle, lighting, hand position, and interaction with scene props.",
    "- The person, clothing, props, lighting, and environment must look like one coherent illustration made together. Do not paste the reference cutout over a background; do not make a collage, sticker, cardboard cutout, halo edge, or mismatched foreground layer.",
    "- Show exactly one character. No second person, duplicate Peter or Stewie, reflection duplicate, portrait inside the portrait, crowd, hands belonging to someone else, or visible conversation partner.",
    "BRAND-SCENE REQUIREMENTS:",
    ...theme.requiredVisualRules.map((rule) => `- ${rule}`),
    "FORBIDDEN:",
    ...theme.forbiddenVisuals.map((rule) => `- ${rule}`),
    "- Do not invent, redraw, restyle, or add any readable wordmark, slogan, headline, UI copy, chart label, number, signature, watermark, or logo. Existing brand details on the reference clothing may remain; all other display elements must be abstract and unreadable.",
    "AVATAR COMPOSITION:",
    "- Output one 1024x1024 square illustration. Compose for a circular profile crop: keep the full face, hair, chin, and core chest branding inside the central 72% safe area.",
    "- Keep the face and upper torso large and immediately recognizable at thumbnail size. Do not let props cover the eyes, face, or chest branding.",
    "- Use a complete scene with meaningful depth and context, but keep the silhouette clean and the background less visually dominant than the character.",
    optionalDirection ? `Optional operator direction (apply only if it does not conflict with any hard rule): ${optionalDirection}` : "",
    correction ? `VISUAL-QA RETRY CORRECTION (fix this issue while preserving every hard rule above): ${correction}` : "",
    `Internal visual signature (do not render this text): ${input.scene.visualSignature}`,
  ].filter(Boolean).join("\n");
}
