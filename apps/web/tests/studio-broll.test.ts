import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VariantCard } from "../app/_components/VariantCardGrid";
import type { StudioBrollCandidate, StudioVisualSlot } from "../lib/studioBrollTypes";

describe("Studio B-roll workflow APIs", () => {
  it("plans editable visual slots from the current script", async () => {
    const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const route = await import(`../app/api/studio/broll/plan/route.ts?studioBrollPlan=${Date.now()}`);
    try {
      const response = await route.POST(
        new Request("http://localhost/api/studio/broll/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            script: [
              "Stewie: This GitHub repo is the actual proof.",
              "Peter: Wait, that screenshot makes it look real.",
            ].join("\n"),
          }),
        }),
      );

      assert.equal(response.status, 200);
      const payload = (await response.json()) as {
        planSource?: string;
        slots?: Array<{
          lineNumber: number;
          query: string;
          preferredTypes: string[];
          candidates: unknown[];
        }>;
      };
      assert.equal(payload.slots?.length, 2);
      assert.equal(payload.planSource, "rules");
      assert.equal(payload.slots?.[0]?.lineNumber, 1);
      assert.match(payload.slots?.[0]?.query ?? "", /GitHub repo/i);
      assert.ok(payload.slots?.[0]?.preferredTypes.includes("proof"));
      assert.deepEqual(payload.slots?.[0]?.candidates, []);
    } finally {
      if (originalAnthropicKey) {
        process.env.ANTHROPIC_API_KEY = originalAnthropicKey;
      }
    }
  });

  it("returns a proof receipt candidate for the original source URL", async () => {
    const route = await import(`../app/api/studio/broll/search/route.ts?studioBrollSearch=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "proof",
          query: "official pricing screenshot",
          sourceUrl: "https://github.com/example/repo",
        }),
      }),
    );

    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      candidates?: Array<{
        type: string;
        title: string;
        url: string;
        sourceUrl?: string;
        aiGenerated: boolean;
      }>;
    };
    assert.equal(payload.candidates?.some((candidate) => candidate.url.startsWith("card://")), false);
    assert.equal(payload.candidates?.some((candidate) => /\.svg(?:$|[?#])/i.test(candidate.url)), false);
  });

  it("can prefill planned slots with first-pass B-roll candidates", async () => {
    const route = await import(`../app/api/studio/broll/plan/route.ts?studioBrollPrefill=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script: "Stewie: This official GitHub page is the receipt.",
          includeCandidates: true,
          sourceUrl: "https://github.com/example/repo",
        }),
      }),
    );

    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      slots?: Array<{
        selectedCandidateId?: string;
        candidates: Array<{
          title: string;
          type: string;
          sourceUrl?: string;
          url?: string;
        }>;
      }>;
    };
    assert.equal(payload.slots?.length, 1);
    assert.equal(payload.slots?.[0]?.selectedCandidateId, undefined);
    assert.equal(payload.slots?.[0]?.candidates.some((candidate) => candidate.url?.startsWith("card://")), false);
    assert.equal(payload.slots?.[0]?.candidates.some((candidate) => /\.svg(?:$|[?#])/i.test(candidate.url ?? "")), false);
  });

  it("keeps first-pass B-roll prefill bounded to fast local candidates", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const proofWithoutSource = await searchStudioBrollCandidates({
      mode: "proof",
      query: "official pricing screenshot",
      fastPrefill: true,
    });
    const proofWithSource = await searchStudioBrollCandidates({
      mode: "proof",
      query: "official pricing screenshot",
      sourceUrl: "https://github.com/example/repo",
      fastPrefill: true,
    });

    assert.deepEqual(proofWithoutSource, []);
    assert.deepEqual(proofWithSource, []);
  });

  it("scores proof candidates by semantic overlap instead of generic image availability", async () => {
    const { scoreStudioProofCandidate } = await import("../lib/studioBroll");
    const relevant = scoreStudioProofCandidate("official GitHub repo source", {
      title: "GitHub - example/repo: official project repository",
      source: "GitHub",
      pageUrl: "https://github.com/example/repo",
    });
    const unrelatedStock = scoreStudioProofCandidate("official GitHub repo source", {
      title: "Spinning coin animation isolated icon",
      source: "Shutterstock",
      pageUrl: "https://www.shutterstock.com/image-vector/spinning-coin-animation",
    });

    assert.ok(relevant >= 70, `expected relevant score >= 70, got ${relevant}`);
    assert.ok(unrelatedStock < 58, `expected unrelated score < 58, got ${unrelatedStock}`);
    assert.ok(relevant > unrelatedStock + 25);
  });

  it("extracts source preview images from Open Graph metadata", async () => {
    const { extractSourcePreviewImageUrl } = await import("../lib/studioBroll");
    const html = `
      <html><head>
        <meta property="og:title" content="Report">
        <meta property="og:image" content="/images/report-preview.png">
      </head></html>
    `;

    assert.equal(
      extractSourcePreviewImageUrl(html, "https://example.com/reports/ai-salary"),
      "https://example.com/images/report-preview.png",
    );
  });

  it("auto-attaches the most relevant ready candidate for proof slots", async () => {
    const { bestReadyCandidate, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-proof",
      lineNumber: 1,
      speaker: "stewie",
      scriptText: "Anthropic pays senior AI engineers 60 percent more than software engineers.",
      intent: "Show concrete proof.",
      timingHint: "proof",
      preferredTypes: ["proof"],
      query: "Anthropic senior AI engineer salary proof",
      confirmed: false,
      candidates: [],
    };
    const genericMeme: StudioBrollCandidate = {
      id: "generic-meme",
      type: "meme",
      title: "Money rain reaction",
      url: "/assets/reactions/t028-tenor-leonardo-dicaprio-laughing-a-man-in-a-tuxedo-is-laughing-with-his-hand-on-his-mouth.gif",
      relevanceScore: 86,
      memeScore: 95,
      aiGenerated: false,
      provider: "placeholder",
      mediaType: "image",
      status: "ready",
    };
    const relevantProof: StudioBrollCandidate = {
      id: "relevant-proof",
      type: "proof",
      title: "Anthropic senior AI engineer salary comparison",
      url: "/generated/proof/anthropic-salary.png",
      sourceUrl: "https://example.com/anthropic-ai-engineer-salary",
      evidenceText: "Anthropic senior AI engineer compensation compared with software engineers.",
      relevanceScore: 80,
      freshnessScore: 70,
      aiGenerated: false,
      provider: "proof",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, genericMeme), false);
    assert.equal(bestReadyCandidate({ ...slot, candidates: [genericMeme, relevantProof] })?.id, "relevant-proof");
  });

  it("does not create synthetic proof cards when proof search has no remote screenshot", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const slot: StudioVisualSlot = {
      id: "slot-proof-fallback",
      lineNumber: 3,
      speaker: "stewie",
      scriptText: "The official compensation report shows senior AI engineers making 60 percent more.",
      intent: "Show concrete proof.",
      timingHint: "proof",
      preferredTypes: ["proof", "web_screenshot"],
      query: "official compensation report senior AI engineers 60 percent more",
      confirmed: false,
      candidates: [],
    };
    const candidates = await searchStudioBrollCandidates({
      mode: "proof",
      query: slot.query,
      sourceUrl: "https://example.com/official-compensation-report",
      fastPrefill: true,
    });

    assert.deepEqual(candidates, []);
  });

  it("hydrates auto-attach gaps with a full candidate search before choosing proof B-roll", async () => {
    const { hydrateMissingAutoAttachCandidates } = await import("../components/studio/use-studio-broll");
    const originalFetch = globalThis.fetch;
    const slot: StudioVisualSlot = {
      id: "slot-proof-gap",
      lineNumber: 1,
      speaker: "stewie",
      scriptText: "The source report shows the salary gap.",
      intent: "Show proof.",
      timingHint: "proof",
      preferredTypes: ["proof", "web_screenshot"],
      query: "source report salary gap",
      confirmed: false,
      candidates: [
        {
          id: "source-card",
          type: "proof",
          title: "Original source link",
          url: "card://source",
          sourceUrl: "https://example.com/report",
          relevanceScore: 78,
          aiGenerated: false,
          provider: "proof",
          mediaType: "image",
        },
      ],
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      assert.match(String(input), /\/api\/studio\/broll\/search$/);
      return new Response(JSON.stringify({
        candidates: [
          {
            id: "source-preview",
            type: "proof",
            title: "Source preview image: example.com",
            url: "/generated/broll/source-preview.png",
            sourceUrl: "https://example.com/report",
            evidenceText: "source report salary gap example.com",
            relevanceScore: 91,
            aiGenerated: false,
            provider: "proof",
            mediaType: "image",
            status: "ready",
          },
        ],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const hydrated = await hydrateMissingAutoAttachCandidates([slot], "https://example.com/report");
      assert.ok(hydrated[0]?.candidates.some((candidate) => candidate.id === "source-preview"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls back to meme search when unsourced proof search has no renderable candidate", async () => {
    const { hydrateMissingAutoAttachCandidates } = await import("../components/studio/use-studio-broll");
    const originalFetch = globalThis.fetch;
    const modes: string[] = [];
    const slot: StudioVisualSlot = {
      id: "slot-unsourced-proof",
      lineNumber: 3,
      speaker: "stewie",
      scriptText: "LeetCode practice is calm. The real round is a pressure test.",
      intent: "Show proof.",
      timingHint: "proof",
      preferredTypes: ["proof", "web_screenshot"],
      query: "LeetCode practice calm real round pressure test",
      confirmed: false,
      candidates: [],
    };
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { mode?: string };
      modes.push(body.mode ?? "");
      return new Response(JSON.stringify({
        candidates: body.mode === "meme"
          ? [
              {
                id: "pressure-meme",
                type: "meme",
                title: "Typing panic reaction",
                url: "/assets/reactions/025-tenor-panic-reaction-a-man-s-head-with-the-word-panik-written-on-it.gif",
                evidenceText: "typing coding pressure panic",
                relevanceScore: 90,
                memeScore: 95,
                aiGenerated: false,
                provider: "manual",
                mediaType: "image",
                status: "ready",
              },
            ]
          : [],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const hydrated = await hydrateMissingAutoAttachCandidates([slot], "");
      assert.deepEqual(modes, ["proof", "meme"]);
      assert.ok(hydrated[0]?.candidates.some((candidate) => candidate.id === "pressure-meme"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("auto-attach avoids repeating the same B-roll URL when alternatives are available", async () => {
    const { attachBestCandidates } = await import("../components/studio/use-studio-broll");
    const candidate = (
      id: string,
      title: string,
      url: string,
      relevanceScore: number,
      memeScore = 95,
    ): StudioBrollCandidate => ({
      id,
      type: "meme",
      title,
      url,
      relevanceScore,
      memeScore,
      aiGenerated: false,
      provider: "manual",
      mediaType: "image",
      status: "ready",
    });
    const slot = (lineNumber: number): StudioVisualSlot => ({
      id: `slot-${lineNumber}`,
      lineNumber,
      speaker: lineNumber % 2 ? "stewie" : "peter",
      scriptText: "Wait, that money gap is huge.",
      intent: "Add a fast emotional meme beat.",
      timingHint: "meme",
      preferredTypes: ["meme"],
      query: "money gap reaction",
      confirmed: false,
      candidates: [
        candidate("panic", "Panic reaction", "/assets/reactions/025-tenor-panic-reaction-a-man-s-head-with-the-word-panik-written-on-it.gif", 95),
        candidate("confused", "Confused reaction", "/assets/reactions/023-tenor-confused-reaction-a-man-with-curly-hair-and-glasses-is-making-a-funny-face.gif", 93),
        candidate("side-eye", "Side-eye reaction", "/assets/reactions/036-tenor-side-eye-a-young-boy-in-a-yellow-shirt-is-holding-a-cup-in-his-hand.gif", 85),
      ],
    });

    const result = attachBestCandidates([slot(1), slot(2), slot(3)]);
    const selectedUrls = result.slots.map((item) =>
      item.candidates.find((candidateItem) => candidateItem.id === item.selectedCandidateId)?.url,
    );

    assert.deepEqual(new Set(selectedUrls).size, 3);
  });

  it("does not auto-attach placeholder, failed, or unrelated proof candidates", async () => {
    const { autoAttachDecision, bestReadyCandidate, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-explain",
      lineNumber: 3,
      speaker: "peter",
      scriptText: "At entry level, the gap is only 11 percent.",
      intent: "Support the spoken line with a concrete visual.",
      timingHint: "explain",
      preferredTypes: ["proof", "web_screenshot"],
      query: "entry level salary gap 11 percent chart",
      confirmed: false,
      candidates: [],
    };
    const cardReceipt: StudioBrollCandidate = {
      id: "card-receipt",
      type: "proof",
      title: "Original source link",
      url: "card://source",
      relevanceScore: 100,
      aiGenerated: false,
      provider: "proof",
      mediaType: "image",
      status: "ready",
    };
    const failedRelevant: StudioBrollCandidate = {
      id: "failed-relevant",
      type: "proof",
      title: "Entry level salary gap chart",
      url: "/generated/proof/failed.png",
      relevanceScore: 96,
      aiGenerated: false,
      provider: "proof",
      mediaType: "image",
      status: "failed",
    };
    const unrelated: StudioBrollCandidate = {
      id: "unrelated",
      type: "proof",
      title: "Snowboarding gameplay clip",
      url: "/backgrounds/snowboarding.mp4",
      relevanceScore: 92,
      aiGenerated: false,
      provider: "placeholder",
      mediaType: "video",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, cardReceipt), false);
    assert.equal(canAutoAttach(slot, failedRelevant), false);
    assert.equal(canAutoAttach(slot, unrelated), false);
    assert.equal(autoAttachDecision(slot, cardReceipt).reason, "source card only");
    assert.equal(autoAttachDecision(slot, failedRelevant).reason, "not render-ready");
    assert.equal(autoAttachDecision(slot, unrelated).reason, "no line match");
    assert.equal(bestReadyCandidate({ ...slot, candidates: [cardReceipt, failedRelevant, unrelated] }), undefined);
  });

  it("does not auto-attach SVG B-roll candidates", async () => {
    const { autoAttachDecision, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-svg-block",
      lineNumber: 2,
      speaker: "peter",
      scriptText: "Bro, my brain freezes on the live screen.",
      intent: "Add a fast emotional meme beat.",
      timingHint: "meme",
      preferredTypes: ["meme"],
      query: "brain freeze reaction",
      confirmed: false,
      candidates: [],
    };
    const svgCandidate: StudioBrollCandidate = {
      id: "svg-card",
      type: "meme",
      title: "Generated typing card",
      url: "/generated/broll/evidence-card.svg",
      relevanceScore: 95,
      memeScore: 95,
      aiGenerated: false,
      provider: "manual",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, svgCandidate), false);
    assert.equal(autoAttachDecision(slot, svgCandidate).reason, "svg b-roll blocked");
  });

  it("does not auto-attach proof candidates to generic explain lines", async () => {
    const { autoAttachDecision, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-generic-explain",
      lineNumber: 5,
      speaker: "stewie",
      scriptText: "That is the trap. You need patterns before the call and backup during it.",
      intent: "Support the spoken line with a concrete visual.",
      timingHint: "explain",
      preferredTypes: ["meme", "ai_image", "proof"],
      query: "trap patterns before call backup",
      confirmed: false,
      candidates: [],
    };
    const unrelatedProof: StudioBrollCandidate = {
      id: "proof-trap",
      type: "proof",
      title: "Payment Proof Trap: Why Blackmailers Want Transaction Screenshots",
      url: "/generated/broll/payment-proof-trap.png",
      evidenceText: "Payment proof trap screenshots",
      relevanceScore: 88,
      aiGenerated: false,
      provider: "proof",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, unrelatedProof), false);
    assert.equal(autoAttachDecision(slot, unrelatedProof).reason, "not a proof line");
  });

  it("does not auto-attach weak remote memes to generic explain lines", async () => {
    const { autoAttachDecision, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-generic-explain-remote",
      lineNumber: 5,
      speaker: "stewie",
      scriptText: "That is the trap. You need patterns before the call and backup during it.",
      intent: "Support the spoken line with a concrete visual.",
      timingHint: "explain",
      preferredTypes: ["meme", "ai_image", "proof"],
      query: "trap patterns before call backup",
      confirmed: false,
      candidates: [],
    };
    const remoteMeme: StudioBrollCandidate = {
      id: "remote-parent-trap",
      type: "meme",
      title: "The Parent Trap: You Need Some Serious Help",
      url: "/generated/broll/parent-trap.mp4",
      evidenceText: "giphy",
      relevanceScore: 80,
      memeScore: 86,
      aiGenerated: false,
      provider: "giphy",
      mediaType: "video",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, remoteMeme), false);
    assert.equal(autoAttachDecision(slot, remoteMeme).reason, "weak remote meme match");
  });

  it("uses high-scoring local memes as explain-line fallback", async () => {
    const { autoAttachDecision, canAutoAttach } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-generic-explain-local",
      lineNumber: 7,
      speaker: "stewie",
      scriptText: "Precisely. Preparation gets you in. Structure gets you through.",
      intent: "Support the spoken line with a concrete visual.",
      timingHint: "explain",
      preferredTypes: ["meme", "ai_image", "proof"],
      query: "preparation structure interview plan",
      confirmed: false,
      candidates: [],
    };
    const localMeme: StudioBrollCandidate = {
      id: "local-typing-panic",
      type: "meme",
      title: "Project-owned typing panic reaction",
      url: "/assets/reactions/025-tenor-panic-reaction-a-man-s-head-with-the-word-panik-written-on-it.gif",
      evidenceText: "coding typing panic keyboard",
      relevanceScore: 90,
      memeScore: 95,
      aiGenerated: false,
      provider: "manual",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(canAutoAttach(slot, localMeme), true);
    assert.equal(autoAttachDecision(slot, localMeme).reason, "local fallback");
  });

  it("auto-attaches high-scoring meme candidates for reaction slots", async () => {
    const { bestReadyCandidate } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-meme",
      lineNumber: 2,
      speaker: "peter",
      scriptText: "Wait, so they both say engineer but one gets way more money?",
      intent: "Add a fast emotional meme beat.",
      timingHint: "meme",
      preferredTypes: ["meme"],
      query: "money reaction meme",
      confirmed: false,
      candidates: [],
    };
    const weak: StudioBrollCandidate = {
      id: "weak",
      type: "meme",
      title: "Confused reaction",
      url: "/assets/reactions/023-tenor-confused-reaction-a-man-with-curly-hair-and-glasses-is-making-a-funny-face.gif",
      relevanceScore: 42,
      memeScore: 50,
      aiGenerated: false,
      provider: "placeholder",
      mediaType: "image",
      status: "ready",
    };
    const strong: StudioBrollCandidate = {
      id: "strong",
      type: "meme",
      title: "Money rain reaction meme",
      url: "/assets/reactions/t021-tenor-patrick-bateman-a-man-in-a-suit-and-tie-is-smiling-with-his-eyes-closed.gif",
      relevanceScore: 78,
      memeScore: 95,
      aiGenerated: false,
      provider: "placeholder",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(bestReadyCandidate({ ...slot, candidates: [weak, strong] })?.id, "strong");
  });

  it("plans opening hooks with hook graphic as the first B-roll mode", async () => {
    const { planStudioVisualSlots } = await import("../lib/studioBroll");
    const slots = planStudioVisualSlots("Stewie: AI apps are using tricks to make you keep scrolling.");

    assert.equal(slots[0]?.timingHint, "opening");
    assert.equal(slots[0]?.preferredTypes[0], "hook_graphic");
    assert.ok(slots[0]?.preferredTypes.includes("meme"));
  });

  it("does not classify ordinary code dialogue as CTA", async () => {
    const { planStudioVisualSlots } = await import("../lib/studioBroll");
    const slots = planStudioVisualSlots([
      "Stewie: The setup is calm.",
      "Peter: Bro, my brain turns into mashed potatoes when they watch me code.",
    ].join("\n"));

    assert.equal(slots[1]?.timingHint, "meme");
    assert.equal(slots[1]?.preferredTypes[0], "meme");
  });

  it("keeps comment freeze lines classified as CTA instead of generic meme", async () => {
    const { planStudioVisualSlots } = await import("../lib/studioBroll");
    const slots = planStudioVisualSlots([
      "Stewie: The setup is calm.",
      "Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.",
    ].join("\n"));

    assert.equal(slots[1]?.timingHint, "cta");
    assert.equal(slots[1]?.preferredTypes[0], "meme");
  });

  it("keeps generic explain lines off proof-first evidence graphics", async () => {
    const { planStudioVisualSlots } = await import("../lib/studioBroll");
    const slots = planStudioVisualSlots([
      "Stewie: The hook starts here.",
      "Stewie: That is the trap. You need patterns before the call and backup during it.",
    ].join("\n"));

    assert.equal(slots[1]?.timingHint, "explain");
    assert.equal(slots[1]?.preferredTypes[0], "meme");
  });

  it("does not create local evidence graphics for unsourced generic proof-like lines", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const candidates = await searchStudioBrollCandidates({
      mode: "proof",
      query: "LeetCode practice calm real round pressure test",
      fastPrefill: true,
    });

    assert.deepEqual(candidates, []);
  });

  it("prefills hook graphic searches with fast local speed memes", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const candidates = await searchStudioBrollCandidates({
      mode: "hook_graphic",
      query: "company spent 500 million on AI fast reaction",
      fastPrefill: true,
    });

    assert.ok(candidates.length > 0);
    assert.ok(candidates.every((candidate) => candidate.type === "meme"));
    assert.ok(candidates.every((candidate) => candidate.provider === "manual"));
  });

  it("does not auto-prefill local memes marked unsafe for automatic use", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const candidates = await searchStudioBrollCandidates({
      mode: "meme",
      query: "engineer money salary reaction",
      fastPrefill: true,
    });

    assert.ok(candidates.length > 0);
    assert.equal(
      candidates.some((candidate) => /spinning coin|brain mri|frontal lobe/i.test(candidate.title)),
      false,
    );
  });

  it("keeps hook prefill on renderable non-SVG local media", async () => {
    const { searchStudioBrollCandidates } = await import("../lib/studioBroll");
    const candidates = await searchStudioBrollCandidates({
      mode: "hook_graphic",
      query: "A company just spent 500 million dollars on AI in one month",
      fastPrefill: true,
    });

    assert.ok(candidates.length > 0);
    assert.equal(candidates.some((candidate) => /\.svg(?:$|[?#])/i.test(candidate.url)), false);
    assert.equal(candidates.some((candidate) => candidate.url.startsWith("card://")), false);
  });

  it("auto-attaches high-scoring hook graphics and speed memes for opening slots", async () => {
    const { bestReadyCandidate } = await import("../components/studio/studio-broll-selection");
    const slot: StudioVisualSlot = {
      id: "slot-opening",
      lineNumber: 1,
      speaker: "stewie",
      scriptText: "A company just spent 500 million on AI in one month.",
      intent: "Open with a high-retention hook visual.",
      timingHint: "opening",
      preferredTypes: ["hook_graphic", "meme", "proof"],
      query: "company spent 500 million AI one month",
      confirmed: false,
      candidates: [],
    };
    const speedMeme: StudioBrollCandidate = {
      id: "speed-meme",
      type: "meme",
      title: "Fast typing panic reaction",
      url: "/assets/reactions/025-tenor-panic-reaction-a-man-s-head-with-the-word-panik-written-on-it.gif",
      relevanceScore: 82,
      memeScore: 90,
      aiGenerated: false,
      provider: "manual",
      mediaType: "image",
      status: "ready",
    };

    assert.equal(bestReadyCandidate({ ...slot, candidates: [speedMeme] })?.id, "speed-meme");
  });

  it("rejects unsupported candidate search modes", async () => {
    const route = await import(`../app/api/studio/broll/search/route.ts?studioBrollInvalid=${Date.now()}`);
    const response = await route.POST(
      new Request("http://localhost/api/studio/broll/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "stock",
          query: "pricing proof",
        }),
      }),
    );

    assert.equal(response.status, 400);
  });

  it("does not send unconfirmed prefilled B-roll to generation", async () => {
    const { selectedBrollPayload } = await import("../components/studio/studio-utils");
    const payload = selectedBrollPayload([
      {
        id: "slot-1",
        lineNumber: 1,
        speaker: "stewie",
        scriptText: "This GitHub repo is the receipt.",
        intent: "Show proof.",
        timingHint: "proof",
        preferredTypes: ["proof"],
        query: "GitHub repo receipt",
        selectedCandidateId: "candidate-1",
        confirmed: false,
        candidates: [
          {
            id: "candidate-1",
            type: "proof",
            title: "GitHub repo screenshot",
            url: "/assets/reactions/023-tenor-confused-reaction-a-man-with-curly-hair-and-glasses-is-making-a-funny-face.gif",
            relevanceScore: 90,
            aiGenerated: false,
            provider: "manual",
            mediaType: "image",
            status: "ready",
          },
        ],
      },
    ]);

    assert.deepEqual(payload, []);
  });

  it("does not treat source cards or failed assets as confirmed renderable B-roll", async () => {
    const {
      confirmedRenderableSlotCount,
      selectedBrollPayload,
      studioBrollReadiness,
    } = await import("../components/studio/studio-utils");
    const slots: StudioVisualSlot[] = [
      {
        id: "slot-card",
        lineNumber: 1,
        speaker: "stewie",
        scriptText: "This source link is only a receipt.",
        intent: "Show proof.",
        timingHint: "proof",
        preferredTypes: ["proof"],
        query: "source receipt",
        selectedCandidateId: "source-card",
        confirmed: true,
        candidates: [
          {
            id: "source-card",
            type: "proof",
            title: "Original source link",
            url: "card://source",
            relevanceScore: 100,
            aiGenerated: false,
            provider: "proof",
            mediaType: "image",
            status: "ready",
          },
        ],
      },
      {
        id: "slot-failed",
        lineNumber: 2,
        speaker: "peter",
        scriptText: "This failed image should not count.",
        intent: "Show proof.",
        timingHint: "proof",
        preferredTypes: ["proof"],
        query: "failed proof",
        selectedCandidateId: "failed-proof",
        confirmed: true,
        candidates: [
          {
            id: "failed-proof",
            type: "proof",
            title: "Failed proof image",
            url: "/generated/broll/failed.png",
            relevanceScore: 100,
            aiGenerated: false,
            provider: "proof",
            mediaType: "image",
            status: "failed",
          },
        ],
      },
    ];

    assert.equal(confirmedRenderableSlotCount(slots), 0);
    assert.deepEqual(selectedBrollPayload(slots), []);
    const readiness = studioBrollReadiness({ visualSlots: slots, brollPlanStale: false });
    assert.equal(readiness.kind, "needs_picks");
    assert.deepEqual(readiness.missingLineNumbers, [1, 2]);
  });

  it("marks selected B-roll failed when media preflight rejects it", async () => {
    const { markFailedBrollCandidatesFromPreflight } = await import("../components/studio/studio-utils");
    const slots: StudioVisualSlot[] = [
      {
        id: "slot-1",
        lineNumber: 1,
        speaker: "stewie",
        scriptText: "Anthropic salary proof.",
        intent: "Show proof.",
        timingHint: "proof",
        preferredTypes: ["proof"],
        query: "Anthropic salary proof",
        selectedCandidateId: "candidate-1",
        confirmed: true,
        candidates: [
          {
            id: "candidate-1",
            type: "proof",
            title: "Anthropic salary proof image",
            url: "/generated/broll/bad.png",
            relevanceScore: 96,
            aiGenerated: false,
            provider: "proof",
            mediaType: "image",
            status: "ready",
          },
        ],
      },
    ];

    const next = markFailedBrollCandidatesFromPreflight(slots, [
      {
        lineNumber: 1,
        url: "/generated/broll/bad.png",
        title: "Anthropic salary proof image",
        message: "B-roll image file cannot be decoded by the local media decoder.",
      },
    ]);

    assert.equal(next[0]?.confirmed, false);
    assert.equal(next[0]?.selectedCandidateId, undefined);
    assert.equal(next[0]?.candidates[0]?.status, "failed");
    assert.match(next[0]?.candidates[0]?.note ?? "", /Preflight failed/i);
  });

  it("marks planned B-roll stale when the script changes after planning", async () => {
    const { isBrollPlanStale } = await import("../components/studio/studio-utils");

    assert.equal(isBrollPlanStale({
      currentScript: "Stewie: New script.",
      plannedScript: null,
      visualSlotCount: 0,
    }), false);
    assert.equal(isBrollPlanStale({
      currentScript: "Stewie: Same script.\nPeter: Same beat.",
      plannedScript: "Stewie: Same script. Peter: Same beat.",
      visualSlotCount: 2,
    }), false);
    assert.equal(isBrollPlanStale({
      currentScript: "Stewie: Changed script.",
      plannedScript: "Stewie: Old script.",
      visualSlotCount: 2,
    }), true);
  });

  it("requires planned and confirmed B-roll before building Studio quality previews", async () => {
    const { canBuildStudioQualityPreviews, studioBrollReadiness, studioPreviewBrollError } = await import("../components/studio/studio-utils");
    const baseSlot = (lineNumber: number, confirmed: boolean, selectedCandidateId?: string): StudioVisualSlot => ({
      id: `slot-${lineNumber}`,
      lineNumber,
      speaker: lineNumber % 2 ? "stewie" : "peter",
      scriptText: `Line ${lineNumber}`,
      intent: "Show a visual.",
      timingHint: "explain",
      preferredTypes: ["proof"],
      query: `line ${lineNumber}`,
      selectedCandidateId,
      confirmed,
      candidates: selectedCandidateId
        ? [
            {
              id: selectedCandidateId,
              type: "proof",
              title: `Proof ${lineNumber}`,
              url: `/generated/broll/proof-${lineNumber}.png`,
              relevanceScore: 90,
              aiGenerated: false,
              provider: "proof",
              mediaType: "image",
              status: "ready",
            },
          ]
        : [],
    });

    assert.equal(canBuildStudioQualityPreviews({
      visualSlotCount: 0,
      confirmedSlotCount: 0,
      brollPlanStale: false,
    }), false);
    assert.equal(canBuildStudioQualityPreviews({
      visualSlotCount: 3,
      confirmedSlotCount: 0,
      brollPlanStale: false,
    }), false);
    assert.equal(canBuildStudioQualityPreviews({
      visualSlotCount: 3,
      confirmedSlotCount: 2,
      brollPlanStale: true,
    }), false);
    assert.equal(canBuildStudioQualityPreviews({
      visualSlotCount: 3,
      confirmedSlotCount: 1,
      brollPlanStale: false,
    }), false);
    assert.equal(canBuildStudioQualityPreviews({
      visualSlotCount: 3,
      confirmedSlotCount: 3,
      brollPlanStale: false,
    }), true);
    assert.equal(studioPreviewBrollError({
      enableBroll: false,
      selectedBrollCount: 0,
      plannedSlotCount: 3,
    }), null);
    assert.match(studioPreviewBrollError({
      enableBroll: true,
      selectedBrollCount: 0,
      plannedSlotCount: 3,
    }) ?? "", /every planned slot/i);
    assert.match(studioPreviewBrollError({
      enableBroll: true,
      selectedBrollCount: 2,
      plannedSlotCount: 3,
    }) ?? "", /every planned slot/i);
    assert.equal(studioPreviewBrollError({
      enableBroll: true,
      selectedBrollCount: 3,
      plannedSlotCount: 3,
    }), null);

    assert.deepEqual(studioBrollReadiness({
      visualSlots: [],
      brollPlanStale: false,
    }).kind, "empty");
    assert.deepEqual(studioBrollReadiness({
      visualSlots: [baseSlot(1, true, "candidate-1")],
      brollPlanStale: true,
    }).kind, "stale");
    const needsPicks = studioBrollReadiness({
      visualSlots: [
        baseSlot(1, true, "candidate-1"),
        baseSlot(2, false),
        baseSlot(5, true),
      ],
      brollPlanStale: false,
    });
    assert.equal(needsPicks.kind, "needs_picks");
    assert.deepEqual(needsPicks.missingLineNumbers, [2, 5]);
    assert.match(needsPicks.message, /lines 2, 5/i);
    const ready = studioBrollReadiness({
      visualSlots: [
        baseSlot(1, true, "candidate-1"),
        baseSlot(2, true, "candidate-2"),
      ],
      brollPlanStale: false,
    });
    assert.equal(ready.kind, "ready");
    assert.equal(ready.tone, "ready");
    assert.match(ready.message, /2 confirmed B-roll picks/i);
  });

  it("keeps clean-cut previews when only B-roll runtime is reset", async () => {
    const { resetBrollVariantRuntimeState } = await import("../components/studio/studio-utils");
    const clean = {
      variant: {
        id: "clean",
        title: "Clean Cut",
        script: "Stewie: Test.",
        enableBroll: false,
      },
      preview: { kind: "error" as const, message: "kept" },
      render: { kind: "rendered" as const, at: 1 },
    };
    const directed = {
      variant: {
        id: "directed",
        title: "Directed B-roll Cut",
        script: "Stewie: Test.",
        enableBroll: true,
      },
      preview: { kind: "error" as const, message: "reset" },
      render: { kind: "rendered" as const, at: 1 },
    };

    assert.deepEqual(resetBrollVariantRuntimeState(clean), clean);
    assert.equal(resetBrollVariantRuntimeState(directed).preview.kind, "idle");
    assert.equal(resetBrollVariantRuntimeState(directed).render.kind, "idle");
  });

  it("keeps rendered MP4 state when Send to Remix reports an error", async () => {
    const {
      clearVariantRemixErrorState,
      patchVariantScript,
      resetVariantRuntimeState,
      setVariantRemixErrorState,
    } = await import("../components/studio/studio-utils");
    const renderedCard: VariantCard = {
      variant: {
        id: "clean",
        title: "Clean Cut",
        script: "Stewie: Test.",
        enableBroll: false,
      },
      preview: { kind: "idle" },
      render: { kind: "rendered", at: 1, durationMs: 1000 },
    };

    const withError = setVariantRemixErrorState(renderedCard, "Worker upload failed.");
    assert.equal(withError.render.kind, "rendered");
    assert.equal(withError.remixError, "Worker upload failed.");
    assert.equal(clearVariantRemixErrorState(withError).remixError, undefined);
    assert.equal(resetVariantRuntimeState(withError).render.kind, "idle");
    assert.equal(resetVariantRuntimeState(withError).remixError, undefined);

    const patched = patchVariantScript(withError, "Stewie: Updated script.");
    assert.equal(patched.variant.script, "Stewie: Updated script.");
    assert.equal(patched.preview.kind, "idle");
    assert.equal(patched.render.kind, "idle");
    assert.equal(patched.remixError, undefined);
  });

  it("does not allow duplicate Studio render starts while a render is queued or running", async () => {
    const {
      canGenerateStudioPreview,
      canRequestStudioPreview,
      canRequestStudioRender,
      canStartStudioRender,
      studioPreviewDisabledReason,
      studioRenderDisabledReason,
      studioScriptEditDisabledReason,
    } = await import("../components/studio/studio-utils");
    const baseCard: VariantCard = {
      variant: {
        id: "directed",
        title: "Directed B-roll Cut",
        script: "Stewie: Test.",
        enableBroll: true,
      },
      preview: {
          kind: "ready" as const,
          props: {
            fps: 30,
            segments: [],
            background: null,
            companyId: "interviewcoder",
          companyAssetFolder: "interviewcoder",
        },
        response: {
          fps: 30,
          companyId: "interviewcoder",
          companyAssetFolder: "interviewcoder",
          background: null,
          segments: [],
          qualityReport: {
            brollSkipped: [],
            ttsNormalizations: [],
            captionWarnings: [],
          },
        },
      },
      render: { kind: "idle" as const },
    };

    assert.equal(canStartStudioRender(baseCard), true);
    assert.equal(studioRenderDisabledReason(baseCard), null);
    assert.equal(canRequestStudioRender(baseCard, null), true);
    assert.equal(canRequestStudioRender(baseCard, "directed"), false);
    assert.equal(canRequestStudioRender(undefined, null), false);
    assert.equal(canStartStudioRender({ ...baseCard, render: { kind: "queued" as const } }), false);
    assert.match(
      studioRenderDisabledReason({ ...baseCard, render: { kind: "queued" as const } }) ?? "",
      /queued/i,
    );
    assert.equal(canStartStudioRender({
      ...baseCard,
      render: { kind: "rendering" as const, progress: 0.2, stage: "rendering" },
    }), false);
    assert.equal(canStartStudioRender({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }), false);
    assert.equal(canRequestStudioRender({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }, null), false);
    assert.match(
      studioRenderDisabledReason({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }) ?? "",
      /already rendered/i,
    );
    assert.equal(canStartStudioRender({ ...baseCard, preview: { kind: "idle" as const } }), false);
    assert.match(
      studioRenderDisabledReason({ ...baseCard, preview: { kind: "idle" as const } }) ?? "",
      /Generate a preview first/i,
    );
    assert.match(
      studioRenderDisabledReason({
        ...baseCard,
        preview: { kind: "error" as const, message: "Bad media" },
      }) ?? "",
      /failed preview/i,
    );

    assert.equal(canGenerateStudioPreview(baseCard), true);
    assert.equal(studioPreviewDisabledReason(baseCard), null);
    assert.equal(studioScriptEditDisabledReason(baseCard), null);
    assert.equal(canRequestStudioPreview(baseCard, null), true);
    assert.equal(canRequestStudioPreview(baseCard, "directed"), false);
    assert.equal(canRequestStudioPreview(undefined, null), false);
    assert.equal(canGenerateStudioPreview({ ...baseCard, preview: { kind: "loading" as const, progress: 0.1, stage: "queued" } }), false);
    assert.match(
      studioScriptEditDisabledReason({
        ...baseCard,
        preview: { kind: "loading" as const, progress: 0.1, stage: "queued" },
      }) ?? "",
      /preview generation/i,
    );
    assert.equal(canRequestStudioPreview({
      ...baseCard,
      preview: { kind: "loading" as const, progress: 0.1, stage: "queued" },
    }, null), false);
    assert.equal(canGenerateStudioPreview({ ...baseCard, render: { kind: "queued" as const } }), false);
    assert.equal(canGenerateStudioPreview({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }), false);
    assert.match(
      studioScriptEditDisabledReason({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }) ?? "",
      /already rendered/i,
    );
    assert.equal(canRequestStudioPreview({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }, null), false);
    assert.match(
      studioPreviewDisabledReason({ ...baseCard, render: { kind: "rendered" as const, at: 1 } }) ?? "",
      /already rendered/i,
    );
    assert.equal(canGenerateStudioPreview({
      ...baseCard,
      variant: { ...baseCard.variant, script: "   " },
    }), false);
    assert.match(
      studioPreviewDisabledReason({
        ...baseCard,
        variant: { ...baseCard.variant, script: "   " },
      }) ?? "",
      /Add script text/i,
    );
  });

  it("uses fast reusable renders for Studio MP4 downloads", async () => {
    const { variantToRenderMetadata } = await import("../components/studio/studio-utils");
    const metadata = variantToRenderMetadata({
      id: "directed",
      title: "Directed B-roll Cut",
      script: "Stewie: Test.",
      enableBroll: true,
    });

    assert.equal(metadata.analysisMode, "fast");
    assert.equal(metadata.reuseExistingRender, true);
  });

  it("turns unseekable audio render failures into Studio recovery guidance", async () => {
    const { studioRenderErrorMessage } = await import("../components/studio/studio-utils");
    const message = studioRenderErrorMessage(
      "Render media preflight failed: audio · line 2 · audio asset cannot be decoded or has no seekable duration.",
    );

    assert.match(message, /voice audio on line 2 is not seekable/i);
    assert.match(message, /Regenerate the preview/i);
    assert.match(message, /Create MP4 again/i);
  });
});
