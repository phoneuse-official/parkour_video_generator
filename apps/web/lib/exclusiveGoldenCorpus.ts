import dapitalRaw from "@/config/golden/dapital-60.json";
import cluelyRaw from "@/config/golden/cluely-60.json";

export type ExclusiveGoldenReference = {
  id: string;
  number: number;
  companyId: "dapital" | "cluely";
  angle: string;
  feature: string;
  hookType: string;
  teachingPoint: string;
  script: string;
};

export type ExclusiveGoldenProductionAssignment = {
  number: number;
  referenceId: string;
  brief: string;
};

type GoldenRow = Record<string, unknown>;

function requiredString(row: GoldenRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Golden corpus row is missing ${key}.`);
  }
  return value.trim();
}

function normalizeCorpus(
  companyId: ExclusiveGoldenReference["companyId"],
  rows: readonly GoldenRow[],
): readonly ExclusiveGoldenReference[] {
  const scriptKey = "Script (Stewie asks / Peter explains)";
  const featureKey = companyId === "dapital" ? "Dapital Feature" : "Cluely Feature";
  return rows.map((row, index) => {
    const rawNumber = Number(row["#"]);
    const number = Number.isFinite(rawNumber) ? Math.trunc(rawNumber) : index + 1;
    return {
      id: `G${String(number).padStart(2, "0")}`,
      number,
      companyId,
      angle: requiredString(row, "Angle"),
      feature: requiredString(row, featureKey),
      hookType: requiredString(row, "Hook Type"),
      teachingPoint: requiredString(row, "The 'Meat' (what the viewer learns)"),
      script: requiredString(row, scriptKey),
    };
  });
}

const CORPORA: Record<ExclusiveGoldenReference["companyId"], readonly ExclusiveGoldenReference[]> = {
  dapital: normalizeCorpus("dapital", dapitalRaw as GoldenRow[]),
  cluely: normalizeCorpus("cluely", cluelyRaw as GoldenRow[]),
};

export function isGoldenExclusiveCompany(
  companyId: string,
): companyId is ExclusiveGoldenReference["companyId"] {
  return companyId === "dapital" || companyId === "cluely";
}

export function exclusiveGoldenCorpus(companyId: string): readonly ExclusiveGoldenReference[] {
  return isGoldenExclusiveCompany(companyId) ? CORPORA[companyId] : [];
}

export function exclusiveGoldenReference(
  companyId: string,
  referenceId: string,
): ExclusiveGoldenReference | null {
  return exclusiveGoldenCorpus(companyId).find((reference) => reference.id === referenceId) ?? null;
}

const SAFE_DAPITAL_THEMES = [
  "Stewie swears BTC is about to pump because a group chat said so, and Peter cooks the unverified confidence without giving advice",
  "Stewie repeats an ETH dump rumor with zero source link, and Peter roasts him for running on pure vibes",
  "Stewie parrots a mistranslated Tesla hot take word for word and Peter drags him for losing the whole meaning",
  "Stewie waves around a cropped Fed rumor missing the one sentence that mattered, and eats the roast for it",
  "Stewie's saved posts pile up into a mess he can't match to anything real while Peter clowns his memory",
  "Stewie's own notes blur his opinion with the source until Peter exposes he's just guessing",
  "Stewie claims every account sees a rally coming and Peter humiliates him for never checking the loud post",
  "Stewie's two summaries flat-out contradict each other and Peter refuses to let him live it down",
  "Stewie drowns in a hundred open tabs during one decision while Peter roasts his whole process",
  "Stewie's own paraphrases disagree, exposing he never actually read the original, to Peter's delight",
  "Stewie's decision journal proves he trusted confidence instead of the source, and Peter reads him for it",
  "Stewie trusts an old saved post with no context and gets cooked when Peter reopens the original",
] as const;

const SAFE_CLUELY_THEMES = [
  "a surprise question in a meeting makes Stewie fumble his notes and choke while Peter roasts him",
  "an interview pause makes Stewie's memorized answer collapse and Peter clowns him for folding",
  "a client follow-up lands mid-scramble and Stewie face-plants while Peter drags him for it",
  "a Q&A puts Stewie on the spot and he rambles into oblivion until Peter cooks him",
  "an awkward silence on a call makes Stewie blurt the wrong thing and Peter refuses to let it slide",
  "a negotiation question shatters Stewie's train of thought and Peter roasts the whole meltdown",
  "a remote call loses context and Stewie panics while Peter humiliates him back into composure",
  "Stewie has a mountain of notes and still can't find the one detail, and Peter reads him for it",
  "Stewie's smooth opening turns into desperate rambling the second the question shifts, to Peter's delight",
  "Stewie misses the obvious follow-up because his notes are a disaster, and Peter never lets him forget it",
  "a brutal customer question makes Stewie choke on his script until Peter drags him toward clarity",
  "a high-pressure call only stops being a disaster once Peter roasts Stewie into slowing down and keeping his head",
] as const;

const DAPITAL_PRODUCTION_SETTINGS = [
  "a fictional apartment desk",
  "a quiet cafe corner",
  "a kitchen table",
  "a home office",
  "a park bench",
  "a commuter seat",
  "a bedroom floor",
  "a library table",
  "an office break-room table",
  "a living-room coffee table",
  "a hallway seating area",
] as const;

const CLUELY_PRODUCTION_SETTINGS = [
  "a fictional video call at a tidy home-office desk",
  "a quiet meeting room while a difficult question hangs in the air",
  "a kitchen-table remote interview",
  "a coworking booth during an awkward client follow-up",
  "a presentation desk just as the prepared opening changes direction",
  "a living-room work call",
  "a small conference room during a tense question-and-answer exchange",
  "a cafe work table where a remote conversation suddenly becomes serious",
  "a bedroom desk during a practice interview that stops feeling rehearsed",
  "an office phone booth during a careful negotiation response",
  "a shared workspace where the speaker must clarify the question first",
] as const;

const PRODUCTION_DIALOGUE_PRESSURE = [
  "Stewie defends an impulsive shortcut; Peter exposes the exact moment it stopped matching the scene",
  "Peter asks one narrowing question each time Stewie tries to change the subject",
  "Stewie gives an overconfident summary; Peter makes him compare it with a detail already established in the scene",
  "Stewie mistakes speed for clarity; Peter slows the exchange until the missing context becomes obvious",
  "Peter lets Stewie's first answer fail naturally, then names the underlying mechanism in plain English",
  "Stewie keeps adding unrelated detail; Peter removes one distraction at a time",
  "Stewie treats the awkward pause as an emergency; Peter turns the pause into a careful check",
  "Peter challenges one vague word from Stewie, forcing the next reply to become concrete",
  "Stewie tries a memorized slogan; Peter asks what the person actually knows and does in the scene",
  "Peter mirrors Stewie's logic back to him until the contradiction becomes the punchline",
  "Stewie wants a magic answer; Peter keeps personal judgment with him and offers only the approved bridge",
  "Peter contrasts the version Stewie trusted with the detail he ignored, without inventing outside claims",
  "Stewie blames the situation; Peter traces the confusion back to one established behavior",
  "Peter turns Stewie's dramatic complaint into a concrete before-and-after inside the same scene",
  "Stewie rushes to a conclusion; Peter makes him restate the original question before continuing",
  "Peter refuses a checklist and solves one immediate point of confusion through back-and-forth",
  "Stewie attempts a second shortcut; Peter catches it with a callback to the opening mistake",
  "Peter makes Stewie choose between two stated interpretations and explain the choice personally",
  "Stewie expects certainty; Peter lands the joke by preserving uncertainty and improving the comparison",
] as const;

function positiveInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
}

function productionVariantItem(
  items: readonly string[],
  referenceNumber: number,
  productionCycle: number,
  referenceStride: number,
  cycleStride: number,
): string {
  return items[(referenceNumber * referenceStride + productionCycle * cycleStride) % items.length];
}

/**
 * Turn one of the sixty proven story skeletons into a new, deterministic
 * production scene. The setting and dialogue-pressure pools yield a long
 * rotation while staying inside fictional, source-free behavior. Dapital may
 * use named assets and market rumors as character gossip; neither corpus may
 * invent research authority or historical product features.
 */
export function exclusiveGoldenProductionAngleBrief(
  companyId: string,
  referenceId: string,
  globalScriptNumber: number,
): string | null {
  const reference = exclusiveGoldenReference(companyId, referenceId);
  if (!reference) return null;
  const corpus = exclusiveGoldenCorpus(companyId);
  const productionCycle = Math.floor((positiveInteger(globalScriptNumber) - 1) / Math.max(1, corpus.length));
  const themes = companyId === "dapital" ? SAFE_DAPITAL_THEMES : SAFE_CLUELY_THEMES;
  const settings = companyId === "dapital" ? DAPITAL_PRODUCTION_SETTINGS : CLUELY_PRODUCTION_SETTINGS;
  const theme = themes[(reference.number - 1) % themes.length];
  const setting = productionVariantItem(settings, reference.number, productionCycle, 3, 5);
  const selectedDialoguePressure = productionVariantItem(
    PRODUCTION_DIALOGUE_PRESSURE,
    reference.number,
    productionCycle,
    11,
    13,
  );
  const dialoguePressure = companyId === "dapital"
    ? selectedDialoguePressure.replace(
        "without inventing outside claims",
        "without inventing research authority or product claims",
      )
    : selectedDialoguePressure;
  const currentBridge = companyId === "dapital"
    ? "official Dapital social-first market-conversation feed across languages and assets"
    : "official Cluely live-context organization while the person composes their own response";
  return [
    `${reference.id}: SCRIPT THESIS — ${theme}`,
    `EXPLANATORY ANGLE: ${dialoguePressure}`,
    `PRODUCT ROLE IN THIS STORY: after the personal problem is understood, connect that same problem to the ${currentBridge}; do not change the subject or add another capability`,
    `OPTIONAL SETTING INSPIRATION: ${setting}`,
    "NATURAL DIALOGUE PRIORITY: make the cause-and-effect easy to follow. The setting is optional; omit it when it does not help the exchange. Never add a prop, physical action, or analogy merely to satisfy this brief.",
  ].join("\n");
}

export function exclusiveGoldenAngleBriefs(
  companyId: string,
  startNumber = 1,
): readonly string[] {
  const corpus = exclusiveGoldenCorpus(companyId);
  return exclusiveGoldenProductionAssignments(companyId, startNumber, corpus.length)
    .map((assignment) => assignment.brief);
}

/**
 * Reserve production numbers before any provider call. A number determines
 * both its golden reference and its cycle-specific brief, so provider order,
 * local rejection, and retries cannot silently move a draft onto a different
 * reference. The returned sequence is always consecutive across G60 -> G01.
 */
export function exclusiveGoldenProductionAssignments(
  companyId: string,
  startNumber: number,
  count: number,
): readonly ExclusiveGoldenProductionAssignment[] {
  const corpus = exclusiveGoldenCorpus(companyId);
  if (corpus.length === 0) return [];
  const safeStart = positiveInteger(startNumber);
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  return Array.from({ length: safeCount }, (_, offset) => {
    const number = safeStart + offset;
    const referenceNumber = ((number - 1) % corpus.length) + 1;
    const referenceId = `G${String(referenceNumber).padStart(2, "0")}`;
    const reference = exclusiveGoldenReference(companyId, referenceId);
    if (!reference) {
      throw new Error(`Golden production assignment ${companyId} #${number} is missing ${referenceId}.`);
    }
    const brief = exclusiveGoldenProductionAngleBrief(companyId, reference.id, number);
    if (!brief) {
      throw new Error(`Golden production assignment ${companyId} #${number} has no ${reference.id} brief.`);
    }
    return {
      number,
      referenceId: reference.id,
      brief,
    };
  });
}

function referenceTurnRhythm(script: string): string {
  const matches = [...script.matchAll(/\b(Peter|Stewie)\s*:\s*/gi)];
  const shapes = matches.map((match, index) => {
    const next = matches[index + 1];
    const body = script.slice((match.index ?? 0) + match[0].length, next?.index ?? script.length);
    const words = body.match(/[A-Za-z0-9']+/g)?.length ?? 0;
    return words <= 5
      ? "short reaction"
      : words <= 14
        ? "concise turn"
        : "full explanation";
  });
  const present = new Set(shapes);
  return [
    "alternating Peter and Stewie replies",
    ...(present.has("short reaction") ? ["occasional short reactions"] : []),
    ...(present.has("concise turn") ? ["concise connective turns"] : []),
    ...(present.has("full explanation") ? ["full explanation beats"] : []),
  ].join(", ");
}

/**
 * One nearest positive example is enough to recover the proven rhythm without
 * paying to resend all sixty scripts on every writer call. The example is
 * explicitly style-only: current playbook facts and deterministic safety
 * gates remain authoritative, so old metrics or capabilities cannot leak into
 * a new production script.
 */
export function exclusiveGoldenReferencePrompt(reference: ExclusiveGoldenReference): string {
  return [
    `GOLD REFERENCE ${reference.id} — STYLE AND STORY MECHANICS ONLY`,
    `Production-safe turn rhythm: ${referenceTurnRhythm(reference.script)}`,
    "Historical line lengths and beat count are not production authority. The current exact 12-turn writer envelope and current word limits in this request override the historical sequence.",
    "Use the turn-taking, escalation rhythm, pain-first reveal, specificity, and comic pressure as the positive pattern. The historical angle, dialogue, facts, and product feature are intentionally withheld because they are not evidence for a new video.",
    "COPY BOUNDARY: write completely original sentences. The current approved truth, visual palette, and source rules in this prompt are the only content authority.",
  ].join("\n");
}

export function exclusiveGoldenStructurePrompt(companyId: string): string {
  if (companyId === "dapital") {
    return [
      "PROVEN DAPITAL STORY GRAMMAR (derived from the original 60 approved videos):",
      "Write exactly 12 alternating dialogue turns and start with Stewie. Target 165-190 spoken words; hard allowance remains 145-205. Short reactions may be 1-5 words and a useful Peter explanation may exceed 20 words while staying inside the current writer cap.",
      "Turns 1-2: Stewie is already losing, confused, late, noisy, or overwhelmed; Peter names the underlying mechanism in plain English.",
      "Turns 3-8: escalate the roast with concrete examples, crude slang, dirty innuendo, and the real personal cost — Peter cooking Stewie for running on vibes. Keep it visual and specific instead of abstract slogans, and do not name the brand yet. Clean, corporate, or slogan-y lines fail; be filthy and funny about the characters.",
      "Turn 9: reveal Dapital only after the pain is obvious, using only the approved canonical brand bridge. This one line stays clean and claim-safe even though the scene around it is raunchy.",
      "Turns 10-12: the crude energy already lived in the hook and turns 1-9, so the ending can wind down naturally — show how the same scene changes, keep judgment with the person, and end on the approved canonical CTA without turning the ending into an ad read. It does NOT need a crude or filthy punchline; a clean, natural resolution here is correct.",
      "Keep the overall scene concrete and easy to follow, but protect the conversation first. A short natural reaction may simply answer the previous turn and continue its visual; it does not need a new prop, action, screen, or separate shot. A pure moral, slogan, or process filler line still fails as copy — and so does a clean, corporate tone.",
    ].join("\n");
  }
  if (companyId === "cluely") {
    return [
      "PROVEN CLUELY STORY GRAMMAR (derived from the original 60 approved videos):",
      "Write exactly 12 alternating dialogue turns and start with Stewie. Target 165-200 spoken words; hard allowance remains 145-220. Short reactions may be 1-5 words and a useful Peter explanation may exceed 20 words while staying inside the current writer cap.",
      "Turns 1-2: open inside one high-pressure call, interview, meeting, negotiation, or awkward pause; Peter identifies the mistake or pressure mechanism.",
      "Turns 3-8: escalate with concrete, funny, character-driven back-and-forth — Peter dragging Stewie for choking under pressure — not generic productivity advice, and do not name the brand yet. Crude slang and edgy roasts are welcome and the opening should land hard, but a sharp, funny, clean-ish line is fine too; do not force filth into every single turn if the roast reads better without it. Keep every specific fictional and personal to Stewie's own mess: no real company or app names, no dollar amounts, percentages, stats, dates, or named tools/sources — those read as external facts that need a receipt and get the line rejected. The concreteness is Stewie's own scattered notes and choking, not a cited number.",
      "Turn 9: reveal Cluely only after the live pressure is obvious, using only the approved canonical brand bridge; this one line stays clean and claim-safe, and never claim invisibility, secret recording, bypass, cheating, guaranteed outcomes, or a hidden screen-share overlay.",
      "Turns 10-12: wind the scene down and end on the approved canonical CTA; it does NOT need a crude punchline, a clean natural resolution is correct. The ending MAY credit Cluely with a mild, concrete benefit — that with your own relevant context and notes kept handy you walk in ready and answer for yourself instead of choking. Phrase it either as Cluely helping you prepare or as the person now being ready; both are fine, so a line like 'Cluely keeps your context lined up so that renewal date won't catch you slipping' is acceptable. Keep it claim-safe: Cluely only keeps your OWN context organized so you are prepared — never say or imply an overlay, a screen or screen-share, recording, listening, invisibility, secrecy, a bypass, cheating, exact answers, or 'only you can see it'. Do not attach a vague 'it', 'the app', or 'your tool' capability; name Cluely or the person's own notes. Never claim a measured result, guaranteed outcome, or external metric.",
      "Keep the overall scene concrete and easy to follow, but protect the conversation first. A short natural reaction may simply answer the previous turn and continue its visual; it does not need a new prop, action, screen, room, or separate shot. Abstract filler and pure moral slogans still fail as copy.",
    ].join("\n");
  }
  return "Write a pain-first, concrete, visually filmable dialogue that introduces the product only after the tension is clear.";
}

export function exclusiveGoldenCorpusHealth(): {
  dapital: number;
  cluely: number;
  valid: boolean;
} {
  return {
    dapital: CORPORA.dapital.length,
    cluely: CORPORA.cluely.length,
    valid: CORPORA.dapital.length === 60 && CORPORA.cluely.length === 60,
  };
}
