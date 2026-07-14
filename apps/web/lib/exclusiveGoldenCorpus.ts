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
  "a fictional group chat leaves the speaker unable to find which saved post their paraphrase came from",
  "a saved personal claim has no source link in the notes, so the speaker pauses before trusting memory",
  "the speaker cannot compare translated wording with the original because their saved context is missing",
  "the speaker has a cropped screenshot but cannot find the surrounding sentence",
  "saved market posts pile up until the speaker cannot match personal notes to source links",
  "personal source-checking notes lose attribution and blur observation with opinion",
  "the speaker opens the surrounding explanation before deciding how persuasive a dramatic headline feels",
  "two personal summaries disagree and send the speaker back to check the original wording",
  "too many open source-checking tabs blur together during one fictional decision",
  "the speaker's personal paraphrases disagree, so the original wording is unclear",
  "a personal decision journal shows that confidence replaced source comparison",
  "an old saved post has no context note, so the speaker reopens the original before deciding",
] as const;

const SAFE_CLUELY_THEMES = [
  "a surprise question in a fictional meeting scatters the speaker's prepared notes",
  "a fictional interview pause makes a memorized answer collapse",
  "a client follow-up arrives while the speaker is searching disconnected notes",
  "a presentation Q&A forces the speaker to organize relevant context before answering",
  "an awkward silence on a fictional call makes the speaker rush the wrong response",
  "a negotiation question breaks the speaker's train of thought",
  "a remote conversation loses context and the speaker clarifies before responding",
  "a meeting participant has plenty of notes but cannot find the relevant detail",
  "a prepared opening turns into rambling when the first question changes direction",
  "a speaker misses a useful follow-up because their notes are organized by topic, not conversation",
  "a difficult customer question makes the speaker choose clarity over a memorized script",
  "a high-pressure call improves when the speaker slows down and keeps judgment in their own hands",
] as const;

const DAPITAL_PRODUCTION_SETTINGS = [
  "a fictional apartment desk lit by a small lamp",
  "a quiet cafe corner with a phone beside a notebook",
  "a kitchen table covered with personal source-checking notes",
  "a home-office chair facing a crowded browser",
  "a park bench where the speaker checks a saved post",
  "a commuter seat with a phone balanced above a backpack",
  "a bedroom floor where loose notes surround a laptop",
  "a library table with muted headphones and open notes",
  "an office break-room table during a personal source-checking pause",
  "a living-room coffee table with a laptop and phone",
  "a hallway chair where the speaker reopens an original post",
] as const;

const CLUELY_PRODUCTION_SETTINGS = [
  "a fictional video call at a tidy home-office desk",
  "a quiet meeting room while a difficult question hangs in the air",
  "a kitchen-table remote interview with notes beside the laptop",
  "a coworking booth during an awkward client follow-up",
  "a presentation desk just as the prepared opening changes direction",
  "a living-room work call with scattered personal notes",
  "a small conference room during a tense question-and-answer exchange",
  "a cafe work table where a remote conversation suddenly becomes serious",
  "a bedroom desk during a practice interview that stops feeling rehearsed",
  "an office phone booth during a careful negotiation response",
  "a shared workspace where the speaker must clarify the question first",
] as const;

const DAPITAL_VISIBLE_OBJECTS = [
  "a phone, an open notebook, and a missing-link placeholder",
  "a cropped screenshot beside a handwritten source note",
  "a laptop with crowded tabs and a cooling coffee mug",
  "two conflicting personal summaries on separate sheets of paper",
  "a translated post beside the original saved page",
  "a stack of bookmarks and one empty attribution field",
  "a bold headline above the surrounding paragraph",
  "a group-chat printout beside the original wording",
  "sticky notes that no longer identify their sources",
  "a decision journal beside an unchecked saved post",
  "a phone search field and a notebook with crossed-out paraphrases",
  "a browser tab row beside a pen circling the original link",
  "a folded screenshot printout that hides the lower paragraph",
] as const;

const CLUELY_VISIBLE_OBJECTS = [
  "a laptop camera, a question card, and scattered personal notes",
  "a muted microphone icon beside a handwritten response outline",
  "a client brief buried under unrelated note pages",
  "a presentation remote beside a newly opened question sheet",
  "a notebook tab that points to the wrong conversation topic",
  "a half-written response beside the exact question on paper",
  "a desk timer beside a calm breathing note",
  "a negotiation prompt beside a crossed-out memorized answer",
  "a headset, a blank page, and one relevant note card",
  "a laptop trackpad beside a stack of poorly sorted notes",
  "a meeting agenda beside a question that was not on it",
  "a pen hovering over the wrong paragraph in a client brief",
  "a prepared opening card flipped over after the first question",
] as const;

const PRODUCTION_PHYSICAL_REACTIONS = [
  "Stewie confidently points at the wrong page before slowly lowering his hand",
  "Stewie freezes mid-gesture while Peter slides the relevant object back into view",
  "Stewie shuffles the papers faster until one sheet lands upside down",
  "Stewie celebrates too early, then notices the missing context and sinks into the chair",
  "Stewie hides one messy note behind another while Peter watches in silence",
  "Stewie taps the screen with confidence, pauses, and checks the notebook again",
  "Stewie leans toward the camera, loses the thought, and physically resets his posture",
  "Stewie spins the chair away from the problem before Peter turns it back",
  "Stewie holds up the wrong object as proof and quietly swaps it for the right one",
  "Stewie starts a victory pose that collapses into an embarrassed shrug",
  "Stewie covers the clutter with one hand while Peter uncovers the key page",
  "Stewie reaches for another shortcut, then stops with his hand in midair",
  "Stewie stares at the mess, takes one deliberate breath, and separates the useful item",
  "Stewie pushes every note toward Peter until Peter returns only the relevant one",
  "Stewie mimics total confidence while his eyes keep returning to the missing detail",
  "Stewie tries to leave the scene, then backs into frame when the contradiction appears",
  "Stewie raises the phone like a trophy before Peter points to what the crop removed",
] as const;

const PRODUCTION_DIALOGUE_PRESSURE = [
  "Stewie defends an impulsive shortcut; Peter exposes the exact moment it stopped matching the scene",
  "Peter asks one narrowing question each time Stewie tries to change the subject",
  "Stewie gives an overconfident summary; Peter makes him compare it with the visible object",
  "Stewie mistakes speed for clarity; Peter slows the exchange until the missing context becomes obvious",
  "Peter lets Stewie's first answer fail naturally, then names the underlying mechanism in plain English",
  "Stewie keeps adding unrelated detail; Peter removes one distraction at a time",
  "Stewie treats the awkward pause as an emergency; Peter turns the pause into a careful check",
  "Peter challenges one vague word from Stewie, forcing the next reply to become concrete",
  "Stewie tries a memorized slogan; Peter asks what the person can actually see and do in the scene",
  "Peter mirrors Stewie's logic back to him until the contradiction becomes the punchline",
  "Stewie wants a magic answer; Peter keeps personal judgment with him and offers only the approved bridge",
  "Peter contrasts the object Stewie trusted with the object he ignored, without inventing outside claims",
  "Stewie blames the situation; Peter traces the confusion back to one visible behavior",
  "Peter turns Stewie's dramatic complaint into a concrete before-and-after inside the same scene",
  "Stewie rushes to a conclusion; Peter makes him restate the original question before continuing",
  "Peter refuses a checklist and solves one immediate point of confusion through back-and-forth",
  "Stewie attempts a second shortcut; Peter catches it with a callback to the opening object",
  "Peter makes Stewie choose between two visible interpretations and explain the choice personally",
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
 * production scene. The four co-prime pools yield a very long rotation while
 * staying inside fictional, source-free behavior: they contain no metrics,
 * outside facts, named events, or historical product features.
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
  const objects = companyId === "dapital" ? DAPITAL_VISIBLE_OBJECTS : CLUELY_VISIBLE_OBJECTS;
  const theme = themes[(reference.number - 1) % themes.length];
  const setting = productionVariantItem(settings, reference.number, productionCycle, 3, 5);
  const visibleObject = productionVariantItem(objects, reference.number, productionCycle, 5, 7);
  const physicalReaction = productionVariantItem(
    PRODUCTION_PHYSICAL_REACTIONS,
    reference.number,
    productionCycle,
    7,
    11,
  );
  const dialoguePressure = productionVariantItem(
    PRODUCTION_DIALOGUE_PRESSURE,
    reference.number,
    productionCycle,
    11,
    13,
  );
  const currentBridge = companyId === "dapital"
    ? "official Dapital social-first market-conversation feed across languages and assets"
    : "official Cluely live-context organization while the person composes their own response";
  return [
    `${reference.id}: ${theme}`,
    `production setting: ${setting}`,
    `visible object: ${visibleObject}`,
    `physical reaction and comic escalation: ${physicalReaction}`,
    `dialogue pressure mechanic: ${dialoguePressure}`,
    `current safe product bridge: ${currentBridge}`,
  ].join(" | ");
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
      "Turns 3-8: deepen skepticism with concrete examples and the real personal cost. Keep the scene visual and specific instead of delivering abstract slogans, and do not name the brand yet.",
      "Turn 9: reveal Dapital only after the pain is obvious, using only the approved canonical brand bridge.",
      "Turns 10-12: show how the same scene changes, keep judgment with the person, land a memorable punchline, and end with the approved canonical CTA without turning the ending into an ad read.",
      "Keep the overall scene concrete and easy to follow, but protect the conversation first. A short natural reaction may simply answer the previous turn and continue its visual; it does not need a new prop, action, screen, or separate shot. A pure moral, slogan, or process filler line still fails as copy.",
    ].join("\n");
  }
  if (companyId === "cluely") {
    return [
      "PROVEN CLUELY STORY GRAMMAR (derived from the original 60 approved videos):",
      "Write exactly 12 alternating dialogue turns and start with Stewie. Target 165-200 spoken words; hard allowance remains 145-220. Short reactions may be 1-5 words and a useful Peter explanation may exceed 20 words while staying inside the current writer cap.",
      "Turns 1-2: open inside one high-pressure call, interview, meeting, negotiation, or awkward pause; Peter identifies the mistake or pressure mechanism.",
      "Turns 3-8: escalate with concrete behavior and sharp back-and-forth, not generic productivity advice, and do not name the brand yet.",
      "Turn 9: reveal Cluely only after the live pressure is obvious, using only the approved canonical brand bridge; never claim invisibility, secret recording, bypass, cheating, guaranteed outcomes, or a hidden screen-share overlay.",
      "Turns 10-12: keep personal judgment with the speaker, land a punchline, and end with the approved canonical CTA.",
      "Keep the overall scene concrete and easy to follow, but protect the conversation first. A short natural reaction may simply answer the previous turn and continue its visual; it does not need a new prop, action, screen, room, or separate shot. Abstract filler still fails as copy.",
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
