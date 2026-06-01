import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMPANY_CONFIGS } from "../config/brand";
import { buildMinecraftParkourScriptGuidance } from "../lib/minecraftParkourScriptGuidance";
import { buildScriptQualityV2Report } from "../lib/scriptQuality";
import type { ViralScriptVariant } from "../lib/types";

describe("Minecraft parkour script style", () => {
  it("locks generation to spoken InterviewPeter-style parkour shorts", () => {
    const guidance = buildMinecraftParkourScriptGuidance({
      companyName: "InterviewCoder",
      sourceText: "AI interview panic",
    });

    assert.match(guidance, /Minecraft parkour is the moving background/i);
    assert.match(guidance, /not the topic/i);
    assert.match(guidance, /Do not say Minecraft or parkour/i);
    assert.match(guidance, /InterviewPeter-style/i);
    assert.match(guidance, /short Create idea/i);
    assert.match(guidance, /public-facing episode angle/i);
    assert.match(guidance, /Do not invent a first-person story/i);
    assert.match(guidance, /avoid unsupported factual claims/i);
    assert.match(guidance, /does not depend on B-roll/i);
    assert.match(guidance, /Do not turn the script into product copy/i);
  });

  it("flags scripts that talk about Minecraft instead of using it as the background", () => {
    const variant: ViralScriptVariant = {
      id: "bad-parkour-meta",
      angle: "Wrong format",
      title: "Explains the format instead of the story",
      hook: "Minecraft parkour videos keep your brain awake.",
      script: [
        "Stewie: Minecraft parkour videos keep your brain awake during boring job stories.",
        "Peter: Wait, so the jumping blocks are the whole point?",
        "Stewie: Exactly. The movement tricks viewers into listening to career advice.",
        "Peter: So basically, I am watching stairs and learning trauma.",
        "Stewie: That is the format tax, fat man.",
        "Peter: But where is the actual story here?",
        "Stewie: Buried under the explanation of the edit.",
        "Peter: So I still do not know what happened.",
        "Stewie: Comment TRAP below. He'll DM you the breakdown.",
      ].join("\n"),
      caption: "minecraft parkour explains the format #jobsearch #techjobs #careeradvice #softwareengineer #codinginterview #interviewprep #recruiting #layoffs #faang #careertok",
      cta: "Comment TRAP below. He'll DM you the breakdown.",
      dmTemplate: "Here is the breakdown.",
      visualBeats: ["minecraft jump", "subtitle", "format explainer"],
      score: 1,
      keyword: "TRAP",
    };

    const report = buildScriptQualityV2Report({
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://test",
        canonicalUrl: null,
        authorName: "test",
        authorHeadline: null,
        companyName: null,
        postText:
          "I used a fake reference check and found out my old boss was quietly blocking my job search.",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: {},
      },
      company: COMPANY_CONFIGS.interviewcoder,
      variant,
      placementTier: "A",
    });

    assert.equal(
      report.issues.some((issue) =>
        /Minecraft parkour is the background, not the spoken topic/i.test(issue),
      ),
      true,
    );
  });

  it("flags invented personal stories when the seed is only a bare idea", () => {
    const variant: ViralScriptVariant = {
      id: "bad-invented-story",
      angle: "Fake storytime",
      title: "Invented confession",
      hook: "I spent three months getting ghosted after every interview.",
      script: [
        "Stewie: I spent three months getting ghosted after every interview.",
        "Peter: Wait, so your resume kept walking into a trap?",
        "Stewie: I found out my old boss was poisoning the back channel.",
        "Peter: Bro, that is actually insane for a job search.",
        "Stewie: My resume was not the problem. The hidden reference was.",
        "Peter: So basically, the gatekeeper was invisible?",
        "Stewie: Exactly. Get proof before you rewrite your whole life.",
        "Peter: Wait, so what do I ask for?",
        "Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      ].join("\n"),
      caption: "job search panic",
      cta: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      visualBeats: ["inbox", "phone call", "comment UI"],
      score: 1,
      keyword: "FREEZE",
    };

    const report = buildScriptQualityV2Report({
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://test",
        canonicalUrl: null,
        authorName: "test",
        authorHeadline: null,
        companyName: null,
        postText: "AI interview panic",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: {},
      },
      company: COMPANY_CONFIGS.interviewcoder,
      variant,
      placementTier: "A",
    });

    assert.equal(
      report.issues.some((issue) =>
        /short ideas must not become invented first-person storytime/i.test(issue),
      ),
      true,
    );
    assert.equal(report.readyToRender, false);
  });

  it("flags fake sourced news claims when the seed is only a bare idea", () => {
    const variant: ViralScriptVariant = {
      id: "bad-fake-news",
      angle: "Unsupported claim",
      title: "Fake AI interview evidence",
      hook: "Tech giants now use AI bots to score every awkward pause.",
      script: [
        "Stewie: Tech giants now use AI bots to score every awkward pause.",
        "Peter: Wait, so the robot watches me freak out?",
        "Stewie: The algorithm tracks every pause and flags you instantly.",
        "Peter: Bro, I panic before the camera even turns on.",
        "Stewie: That is why the live screen is the real pressure test.",
        "Peter: So basically, my nerves become the interview?",
        "Stewie: Exactly. You need structure before the timer eats you alive.",
        "Peter: Where do I get that structure?",
        "Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      ].join("\n"),
      caption: "ai interview panic",
      cta: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      visualBeats: ["camera", "timer", "comment UI"],
      score: 1,
      keyword: "FREEZE",
    };

    const report = buildScriptQualityV2Report({
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://test",
        canonicalUrl: null,
        authorName: "test",
        authorHeadline: null,
        companyName: null,
        postText: "AI interview panic",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: {},
      },
      company: COMPANY_CONFIGS.interviewcoder,
      variant,
      placementTier: "A",
    });

    assert.equal(
      report.issues.some((issue) =>
        /short ideas must not become fake sourced news/i.test(issue),
      ),
      true,
    );
    assert.equal(report.readyToRender, false);
  });

  it("flags invented AI scoring mechanics for bare ideas", () => {
    const variant: ViralScriptVariant = {
      id: "bad-ai-scoring",
      angle: "Unsupported AI mechanics",
      title: "AI scoring claim",
      hook: "AI-driven interviews punish you for every blank.",
      script: [
        "Stewie: AI-driven interviews punish you for every blank, Peter.",
        "Peter: Wait, so even if I stop talking, it dings me?",
        "Stewie: Precisely. The AI clocks every second you stall.",
        "Peter: Bro, my mind always blanks when the question goes sideways.",
        "Stewie: The machine wants answers, not panic.",
        "Peter: So basically, my nerves become the whole test?",
        "Stewie: Use answer structure before the timer eats you alive.",
        "Peter: Where do I get that structure?",
        "Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      ].join("\n"),
      caption: "ai interview panic",
      cta: "Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
      visualBeats: ["prompt", "freeze", "comment UI"],
      score: 1,
      keyword: "FREEZE",
    };

    const report = buildScriptQualityV2Report({
      post: {
        sourcePlatform: "web",
        sourceUrl: "manual://test",
        canonicalUrl: null,
        authorName: "test",
        authorHeadline: null,
        companyName: null,
        postText: "AI interview panic",
        postDate: null,
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        media: [],
        raw: {},
      },
      company: COMPANY_CONFIGS.interviewcoder,
      variant,
      placementTier: "A",
    });

    assert.equal(
      report.issues.some((issue) =>
        /short ideas must not become fake sourced news/i.test(issue),
      ),
      true,
    );
    assert.equal(report.readyToRender, false);
  });
});
