import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  buildAudioMixGraph,
  buildCompositionContractBindingAudit,
  buildExclusiveGenerateRequest,
  buildVariantId,
  exclusiveContractDigest,
  isTrustedCachedCompositionAudit,
  publishReadyBatchExitCode,
  parseExclusiveRenderConcurrency,
  quarantineUnreadyRender,
  readExclusiveContractAuthoritySidecar,
  readSseUntilDone,
  requireExclusiveCachedAuthorityArtifacts,
  readXlsxScripts,
  requireExclusiveDeterministicRenderQa,
  requestExclusiveContractPreflight,
  requireExclusiveContractAuthority,
  rewriteGeneratedAssetUrls,
  slugifyAngle,
  type CachedCompositionAudit,
  type CliRenderProps,
  type CompositionSelection,
} from "../scripts/cli-render-batch";
import {
  createExclusiveVisualContractAuthority,
  type ExclusiveVisualContract,
} from "../lib/exclusiveVisualContract";
import { prepareTtsText } from "../lib/ttsText";

const BASE_URL = "http://127.0.0.1:3000";

const QUALITY_CONTRACT = {
  version: "golden-v1" as const,
  companyId: "dapital",
  referenceId: "gold-001",
  scriptSha256: "a".repeat(64),
  approved: true,
  errors: [],
  lines: [],
};

const CACHE_SCRIPT = "Peter: hello\nStewie: world";

function cacheContract(script = CACHE_SCRIPT): ExclusiveVisualContract {
  return {
    version: "golden-v1",
    companyId: "dapital",
    referenceId: "gold-cache",
    scriptSha256: createHash("sha256").update(script).digest("hex"),
    approved: true,
    errors: [],
    lines: [
      {
        lineNumber: 1,
        spokenText: "hello",
        expectation: "semantic",
        slot: "hook_graphic",
        visualIntent: "approved hook",
        assetIds: ["gallery-hook"],
        allowAiConcept: false,
      },
      {
        lineNumber: 2,
        spokenText: "world",
        expectation: "semantic",
        slot: "concept_visual",
        visualIntent: "single AI concept",
        assetIds: [],
        allowAiConcept: true,
      },
    ],
  };
}

function cacheProps(): CliRenderProps {
  const props = makeProps();
  if (props.segments[0]) {
    props.segments[0].broll = null;
    props.segments[0].brolls = [{
      url: "/generated/broll/gallery-hook.mp4",
      startFrame: 0,
      endFrame: 60,
      source: "manual",
      mediaType: "video",
      libraryClipId: "gallery-hook",
    }];
  }
  if (props.segments[1]) {
    props.segments[1].broll = {
      url: "/generated/broll/ai-concept.png",
      startFrame: 0,
      endFrame: 60,
      source: "generated",
      mediaType: "image",
    };
    props.segments[1].brolls = undefined;
  }
  return props;
}

function makeProps(): CliRenderProps {
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: {
      id: "bg-1",
      path: "/generated/backgrounds/bg.mp4",
      startSec: 0,
      clips: [
        { id: "clip-1", path: "/generated/backgrounds/clip-1.mp4", startSec: 0, durationSec: 4 },
        { id: "clip-2", path: "/assets/backgrounds/local.mp4", startSec: 4, durationSec: 4 },
      ],
    },
    segments: [
      {
        id: "seg-0",
        lineNumber: 1,
        text: "hello",
        speaker: "peter",
        audioUrl: "/generated/audio/seg-0.mp3",
        audioPlaybackRate: 1.15,
        durationInFrames: 90,
        broll: {
          url: "/generated/broll/one.jpg",
          startFrame: 0,
          endFrame: 30,
          source: "local",
          mediaType: "image",
        },
        brolls: [
          {
            url: "https://example.com/external.jpg",
            startFrame: 0,
            endFrame: 30,
            source: "web",
            mediaType: "image",
          },
          {
            url: "/generated/broll/two.mp4",
            startFrame: 30,
            endFrame: 60,
            source: "local",
            mediaType: "video",
          },
        ],
        words: [],
        captionGroups: [],
      },
      {
        id: "seg-1",
        lineNumber: 2,
        text: "world",
        speaker: "stewie",
        audioUrl: "/generated/audio/seg-1.mp3",
        durationInFrames: 150,
        broll: null,
        words: [],
        captionGroups: [],
      },
    ],
    musicBed: {
      enabled: true,
      assetPath: "assets/music/bed.mp3",
      volume: 0.2,
      ducking: { voiceActiveVolume: 0.09 },
    },
    sfxEvents: [
      { assetPath: "assets/sfx/pop.mp3", frame: 45, volume: 0.4 },
      { assetPath: "", frame: 90 },
    ],
  } as unknown as CliRenderProps;
}

describe("rewriteGeneratedAssetUrls", () => {
  it("rewrites every /generated/ URL to an absolute server URL and mutes the render", () => {
    const props = makeProps();
    const rewritten = rewriteGeneratedAssetUrls(props, `${BASE_URL}/`);

    assert.equal(rewritten.assetBaseUrl, BASE_URL);
    assert.equal(rewritten.disableAudio, true);
    assert.equal(rewritten.disableSfx, true);
    assert.equal(rewritten.background?.path, `${BASE_URL}/generated/backgrounds/bg.mp4`);
    assert.equal(
      rewritten.background?.clips?.[0]?.path,
      `${BASE_URL}/generated/backgrounds/clip-1.mp4`,
    );
    assert.equal(rewritten.background?.clips?.[1]?.path, "/assets/backgrounds/local.mp4");
    assert.equal(rewritten.segments[0]?.audioUrl, `${BASE_URL}/generated/audio/seg-0.mp3`);
    assert.equal(rewritten.segments[0]?.broll?.url, `${BASE_URL}/generated/broll/one.jpg`);
    assert.equal(rewritten.segments[0]?.brolls?.[0]?.url, "https://example.com/external.jpg");
    assert.equal(rewritten.segments[0]?.brolls?.[1]?.url, `${BASE_URL}/generated/broll/two.mp4`);
    assert.equal(rewritten.segments[1]?.broll, null);
  });

  it("does not mutate the source props", () => {
    const props = makeProps();
    rewriteGeneratedAssetUrls(props, BASE_URL);

    assert.equal(props.assetBaseUrl, undefined);
    assert.equal(props.disableAudio, undefined);
    assert.equal(props.background?.path, "/generated/backgrounds/bg.mp4");
    assert.equal(props.segments[0]?.audioUrl, "/generated/audio/seg-0.mp3");
    assert.equal(props.segments[0]?.broll?.url, "/generated/broll/one.jpg");
  });
});

describe("buildAudioMixGraph", () => {
  it("builds the narration + music bed + sfx graph used by the CLI pipeline", () => {
    const graph = buildAudioMixGraph(makeProps(), {
      narrationPaths: ["/tmp/narr-0.mp3", null],
      musicPath: "/pub/assets/music/bed.mp3",
      sfxPaths: ["/pub/assets/sfx/pop.mp3", null],
    });

    assert.deepEqual(graph.inputArgs, [
      "-i",
      "/tmp/narr-0.mp3",
      "-stream_loop",
      "-1",
      "-i",
      "/pub/assets/music/bed.mp3",
      "-i",
      "/pub/assets/sfx/pop.mp3",
    ]);
    assert.equal(graph.totalDurationSec, 8);

    const filters = graph.filterComplex.split(";");
    // 90 frames @30fps with playback rate 1.15 -> atempo, padded/trimmed to 3s.
    assert.equal(
      filters[0],
      "[0:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,atempo=1.1500,volume=8.0dB,apad,atrim=0:3.000,asetpts=N/SR/TB[s0]",
    );
    // Missing narration renders silence for the segment's 5s.
    assert.equal(filters[1], "anullsrc=r=48000:cl=mono,atrim=0:5.000,asetpts=N/SR/TB[s1]");
    // Music bed loops at the ducked volume and trims to the narration total.
    assert.equal(
      filters[2],
      "[1:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,volume=0.090,atrim=0:8.000[mus]",
    );
    // Sfx at frame 45 @30fps -> adelay 1500ms.
    assert.equal(
      filters[3],
      "[2:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,volume=0.400,adelay=1500[x0]",
    );
    assert.equal(filters[4], "[s0][s1]concat=n=2:v=0:a=1,atrim=0:8.000[narr]");
    assert.equal(
      filters[5],
      "[narr][mus][x0]amix=inputs=3:duration=first:dropout_transition=0:normalize=0[outa]",
    );
  });

  it("passes narration through unmixed when there is no music or sfx", () => {
    const props = makeProps();
    delete props.musicBed;
    delete props.sfxEvents;
    if (props.segments[0]) {
      props.segments[0].audioPlaybackRate = 1;
    }

    const graph = buildAudioMixGraph(props, {
      narrationPaths: ["/tmp/narr-0.mp3", "/tmp/narr-1.mp3"],
      musicPath: null,
      sfxPaths: [],
    });

    assert.ok(!graph.filterComplex.includes("atempo"));
    assert.ok(!graph.filterComplex.includes("amix"));
    assert.ok(graph.filterComplex.endsWith("[narr]anull[outa]"));
  });
});

describe("variant naming", () => {
  it("mirrors the dapital xlsx batch slug and variant id format", () => {
    assert.equal(slugifyAngle("Fear & Greed!!", "script-2"), "fear-greed");
    assert.equal(slugifyAngle("???", "script-7"), "script-7");
    assert.equal(buildVariantId(2, "Fear & Greed!!"), "xlsx-002-fear-greed");
    assert.equal(buildVariantId(41, ""), "xlsx-041-script-41");
  });
});

describe("single-VPS Exclusive capacity", () => {
  it("defaults to one render lane and accepts server-owned overrides up to four", () => {
    assert.equal(parseExclusiveRenderConcurrency(undefined), 1);
    assert.equal(parseExclusiveRenderConcurrency("1"), 1);
    assert.equal(parseExclusiveRenderConcurrency("3"), 3);
    assert.equal(parseExclusiveRenderConcurrency("4"), 4);
    for (const value of ["0", "5", "8", "1.5", "not-a-number", " 1 "]) {
      assert.throws(
        () => parseExclusiveRenderConcurrency(value),
        /concurrency must be an integer from 1 to 4/i,
      );
    }
  });
});

describe("exclusive generate request", () => {
  it("carries a validated workbook quality contract into the generate POST body", () => {
    const request = buildExclusiveGenerateRequest({
      companyId: "dapital",
      variantId: "reserved-001",
      item: {
        number: 1,
        angle: "gold shape",
        script: "Stewie: Wait, my source vanished from the screen?",
        qualityContract: QUALITY_CONTRACT,
      },
      scriptMode: "soft_ad_short",
      authoritativeContractDigest: "b".repeat(64),
      preflightOnly: true,
    });

    assert.equal(request.companyId, "dapital");
    assert.equal(request.variantId, "reserved-001");
    assert.equal(request.qualityContract, QUALITY_CONTRACT);
    assert.equal(request.scriptMode, "soft_ad_short");
    assert.equal(request.authoritativeContractDigest, "b".repeat(64));
    assert.equal(request.preflightOnly, true);
  });

  it("does not invent a contract for legacy XLSX rows", () => {
    const request = buildExclusiveGenerateRequest({
      companyId: "dapital",
      variantId: "xlsx-001-legacy",
      item: { number: 1, angle: "legacy", script: "Peter: Legacy workbook row." },
      scriptMode: "soft_ad_short",
    });

    assert.equal("qualityContract" in request, false);
  });

  it("replaces a legacy one-AI workbook contract with the server's multi-AI authority", () => {
    const script = [
      "Peter: I point at the first screen.",
      "Stewie: I compare the notes beside it.",
      "Peter: I move the second screen beside the notebook.",
      "Stewie: I open the timeline next to the keyboard.",
      "Peter: I stare at the final screen while the room goes quiet.",
    ].join("\n");
    const legacy = cacheContract(script);
    const lines = script.split("\n").map((raw, index) => ({
      lineNumber: index + 1,
      spokenText: raw.replace(/^(?:Peter|Stewie):\s*/, ""),
      expectation: "semantic" as const,
      slot: index === 0 ? "hook_graphic" as const : "concept_visual" as const,
      visualIntent: `scene ${index + 1}`,
      assetIds: index % 2 === 0 ? [`gallery-${index + 1}`] : [],
      allowAiConcept: index % 2 === 1,
    }));
    const serverContract: ExclusiveVisualContract = {
      version: "golden-v1",
      companyId: "dapital",
      referenceId: "server-current-inventory",
      scriptSha256: createHash("sha256").update(script).digest("hex"),
      approved: true,
      errors: [],
      lines,
    };
    const authority = requireExclusiveContractAuthority(
      createExclusiveVisualContractAuthority(serverContract),
      "dapital",
      script,
    );

    assert.notEqual(exclusiveContractDigest(legacy), authority.digest);
    assert.equal(authority.contract.lines.filter((line) => line.allowAiConcept).length, 2);
    assert.equal(authority.contract.referenceId, "server-current-inventory");
  });

  it("fails closed when an inventory-change envelope has a stale digest", () => {
    const contract = cacheContract();
    const authority = createExclusiveVisualContractAuthority(contract);
    assert.throws(
      () => requireExclusiveContractAuthority(
        { ...authority, digest: "0".repeat(64) },
        "dapital",
        CACHE_SCRIPT,
      ),
      /valid authoritative visual contract/i,
    );
  });

  it("gets the server authority with one no-spend JSON preflight", async () => {
    let requests = 0;
    let received: Record<string, unknown> = {};
    const authority = createExclusiveVisualContractAuthority(cacheContract());
    const server = createServer((request, response) => {
      requests += 1;
      let raw = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => { raw += chunk; });
      request.on("end", () => {
        received = JSON.parse(raw) as Record<string, unknown>;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: true, authoritativeQualityContract: authority }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const result = await requestExclusiveContractPreflight({
        url: `http://127.0.0.1:${address.port}/api/generate`,
        request: { companyId: "dapital", variantId: "one", script: CACHE_SCRIPT },
        companyId: "dapital",
        script: CACHE_SCRIPT,
      });
      assert.equal(requests, 1);
      assert.equal(received.preflightOnly, true);
      assert.equal(result.digest, authority.digest);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("requires the persisted authority sidecar to match the no-spend preflight digest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "exclusive-authority-sidecar-"));
    const sidecarPath = path.join(dir, "render.quality-contract.json");
    const propsPath = path.join(dir, "render.json");
    const authority = createExclusiveVisualContractAuthority(cacheContract());
    try {
      await writeFile(sidecarPath, JSON.stringify(authority), "utf8");
      await writeFile(
        propsPath,
        JSON.stringify({ authoritativeQualityContract: authority }),
        "utf8",
      );
      const persisted = await readExclusiveContractAuthoritySidecar({
        filePath: sidecarPath,
        companyId: "dapital",
        script: CACHE_SCRIPT,
        expectedDigest: authority.digest,
      });
      assert.equal(persisted.digest, authority.digest);
      await requireExclusiveCachedAuthorityArtifacts({
        sidecarPath,
        propsPath,
        companyId: "dapital",
        script: CACHE_SCRIPT,
        expectedDigest: authority.digest,
      });

      const changed = createExclusiveVisualContractAuthority({
        ...authority.contract,
        referenceId: "inventory-changed-after-preflight",
      });
      await writeFile(sidecarPath, JSON.stringify(changed), "utf8");
      await assert.rejects(
        readExclusiveContractAuthoritySidecar({
          filePath: sidecarPath,
          companyId: "dapital",
          script: CACHE_SCRIPT,
          expectedDigest: authority.digest,
        }),
        /sidecar does not match preflight/i,
      );

      await writeFile(sidecarPath, JSON.stringify(authority), "utf8");
      await writeFile(
        propsPath,
        JSON.stringify({ authoritativeQualityContract: changed }),
        "utf8",
      );
      await assert.rejects(
        requireExclusiveCachedAuthorityArtifacts({
          sidecarPath,
          propsPath,
          companyId: "dapital",
          script: CACHE_SCRIPT,
          expectedDigest: authority.digest,
        }),
        /cached props authority does not match preflight/i,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("cached Exclusive composition trust", () => {
  function trustedFixture(): {
    audit: CachedCompositionAudit;
    selection: CompositionSelection;
  } {
    const qualityContract = cacheContract();
    const selection = { companyId: "dapital", script: CACHE_SCRIPT, qualityContract };
    const contractBinding = buildCompositionContractBindingAudit(cacheProps(), selection);
    assert.ok(contractBinding?.bindingValid, contractBinding?.issues.join("; "));
    return {
      selection,
      audit: {
        mixDecision: { ok: true, generatedConceptCount: 1, galleryCount: 1 },
        contractBinding,
      },
    };
  }

  it("requires publish-ready plus the exact current contract and per-line render binding", () => {
    const { audit, selection } = trustedFixture();
    assert.equal(isTrustedCachedCompositionAudit(audit, selection, true), true);
    assert.equal(isTrustedCachedCompositionAudit(audit, selection, false), false);
    assert.equal(isTrustedCachedCompositionAudit(null, selection, true), false);

    const changedContract = {
      ...selection.qualityContract!,
      referenceId: "another-selection",
    };
    assert.notEqual(exclusiveContractDigest(changedContract), exclusiveContractDigest(selection.qualityContract!));
    assert.equal(isTrustedCachedCompositionAudit(
      audit,
      { ...selection, qualityContract: changedContract },
      true,
    ), false);

    const wrongBinding = structuredClone(audit);
    assert.ok(wrongBinding.contractBinding?.lines[0]);
    wrongBinding.contractBinding.lines[0].actualAssetIds = ["not-authorized"];
    assert.equal(isTrustedCachedCompositionAudit(wrongBinding, selection, true), false);
  });

  it("does not invent a global AI or gallery minimum beyond the signed line binding", () => {
    const { audit, selection } = trustedFixture();
    audit.mixDecision = { ok: true, generatedConceptCount: 0, galleryCount: 0 };
    assert.equal(isTrustedCachedCompositionAudit(audit, selection, true), true);
  });

  it("invalidates legacy composition sidecars even when their global mix looked healthy", () => {
    const selection = { companyId: "dapital", script: CACHE_SCRIPT, qualityContract: cacheContract() };
    assert.equal(isTrustedCachedCompositionAudit({
      mixDecision: { ok: true, generatedConceptCount: 1, galleryCount: 1 },
    }, selection, true), false);
  });

  it("accepts a rendered line whose text is the caption-normalized form of its reserved line", () => {
    const script = "Peter: Ready for the Q&A round\nStewie: world";
    const contract = cacheContract(script);
    contract.lines[0].spokenText = "Ready for the Q&A round";
    const props = cacheProps();
    assert.ok(props.segments[0]);
    // Renders persist the caption-normalized text ("&" -> "and"), never the
    // raw writer line; the audit must accept that deterministic image.
    props.segments[0].text = prepareTtsText("Ready for the Q&A round").captionText;
    assert.notEqual(props.segments[0].text, "Ready for the Q&A round");
    const binding = buildCompositionContractBindingAudit(props, {
      companyId: "dapital",
      script,
      qualityContract: contract,
    });
    assert.equal(binding?.bindingValid, true, binding?.issues.join("; "));
  });

  it("still rejects a rendered line whose text is neither the raw nor normalized reserved line", () => {
    const props = cacheProps();
    assert.ok(props.segments[0]);
    props.segments[0].text = "a different spoken line entirely";
    const binding = buildCompositionContractBindingAudit(props, {
      companyId: "dapital",
      script: CACHE_SCRIPT,
      qualityContract: cacheContract(),
    });
    assert.equal(binding?.bindingValid, false);
    assert.match(binding?.issues.join(" ") ?? "", /line 1/i);
  });

  it("speed mode accepts a library clip on an ai-concept line; normal mode still rejects it", () => {
    const libraryCovered = (): CliRenderProps => {
      const props = cacheProps();
      assert.ok(props.segments[1]);
      props.segments[1].broll = null;
      props.segments[1].brolls = [{
        url: "/generated/broll/fallback-lib.mp4",
        startFrame: 0,
        endFrame: 60,
        source: "manual",
        mediaType: "video",
        libraryClipId: "cluely-lib-clip",
      }];
      return props;
    };
    const selection = {
      companyId: "dapital",
      script: CACHE_SCRIPT,
      qualityContract: cacheContract(),
      speedMode: true,
    };

    const normal = buildCompositionContractBindingAudit(libraryCovered(), selection);
    assert.equal(normal?.bindingValid, true, normal?.issues.join("; "));

    // A filter-starved ai-concept line may also stay EMPTY in speed mode.
    const emptyLine = cacheProps();
    assert.ok(emptyLine.segments[1]);
    emptyLine.segments[1].broll = null;
    emptyLine.segments[1].brolls = [];
    const emptyRelaxed = buildCompositionContractBindingAudit(emptyLine, selection);
    assert.equal(emptyRelaxed?.bindingValid, true, emptyRelaxed?.issues.join("; "));

    // The publish trust check must use the CLI's explicit mode, not only the
    // ambient server environment. Manual --skip-final-gate runs otherwise
    // quarantine their own valid speed-mode cache on the next invocation.
    const trustedLibrary = {
      mixDecision: { ok: true, generatedConceptCount: 0, galleryCount: 2 },
      contractBinding: normal!,
    };
    assert.equal(isTrustedCachedCompositionAudit(trustedLibrary, selection, true), true);
    const trustedEmpty = {
      mixDecision: { ok: true, generatedConceptCount: 0, galleryCount: 1 },
      contractBinding: emptyRelaxed!,
    };
    assert.equal(isTrustedCachedCompositionAudit(trustedEmpty, selection, true), true);
  });

  it("rejects a rendered line which does not use the asset reserved for that line", () => {
    const props = cacheProps();
    assert.ok(props.segments[0]?.brolls?.[0]);
    props.segments[0].brolls[0].libraryClipId = "wrong-gallery";
    const binding = buildCompositionContractBindingAudit(props, {
      companyId: "dapital",
      script: CACHE_SCRIPT,
      qualityContract: cacheContract(),
    });
    assert.equal(binding?.bindingValid, false);
    assert.match(binding?.issues.join(" ") ?? "", /line 1/i);

    const spanningProps = cacheProps();
    spanningProps.spanningBrolls = [{
      url: "/generated/broll/unbound-span.mp4",
      startFrame: 0,
      endFrame: 120,
      source: "manual",
      mediaType: "video",
    }];
    const spanningBinding = buildCompositionContractBindingAudit(spanningProps, {
      companyId: "dapital",
      script: CACHE_SCRIPT,
      qualityContract: cacheContract(),
    });
    assert.equal(spanningBinding?.bindingValid, false);
    assert.match(spanningBinding?.issues.join(" ") ?? "", /cross-line/i);
  });
});

describe("exclusive deterministic render QA gate", () => {
  it("fails closed for Dapital blocked context and Cluely deterministic asset errors", () => {
    const dapital = makeProps();
    assert.ok(dapital.segments[0]?.brolls?.[0]);
    dapital.segments[0].brolls[0].title = "Elon Musk SpaceX trillionaire context";
    assert.throws(
      () => requireExclusiveDeterministicRenderQa(dapital),
      /blocked Elon\/SpaceX\/trillionaire context/i,
    );

    const cluely = makeProps();
    cluely.companyId = "cluely";
    cluely.companyAssetFolder = "cluely";
    cluely.qualityReport = {
      brollSkipped: [],
      ttsNormalizations: [],
      captionWarnings: [],
      brollAssetQa: {
        status: "fail",
        score: 0,
        checkedSlots: 1,
        attachedAssets: [],
        issues: [{
          severity: "error",
          lineNumber: 1,
          slotType: "hook_graphic",
          message: "forged Cluely asset",
        }],
      },
    };
    assert.throws(
      () => requireExclusiveDeterministicRenderQa(cluely),
      /Asset QA failed before render: forged Cluely asset/i,
    );
  });
});

describe("fail-closed generation and quarantine", () => {
  it("returns success only when every reserved item is publish-ready", () => {
    assert.equal(publishReadyBatchExitCode([
      { number: 1, variantId: "one", status: "done", qaStatus: "pass", publishReady: true },
      { number: 2, variantId: "two", status: "cached", qaStatus: "pass", publishReady: true },
    ], 2), 0);
    assert.equal(publishReadyBatchExitCode([
      { number: 1, variantId: "one", status: "done", qaStatus: "repair", publishReady: false },
    ], 1), 1);
    assert.equal(publishReadyBatchExitCode([
      { number: 1, variantId: "one", status: "done", qaStatus: "unscored", publishReady: false },
    ], 1), 1);
    assert.equal(publishReadyBatchExitCode([], 1), 1);
  });

  it("does not retry an ambiguous SSE request by issuing another POST", async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end("event: progress\ndata: {\"stage\":\"accepted\"}\n\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      await assert.rejects(
        readSseUntilDone(`http://127.0.0.1:${address.port}/api/generate`, { variantId: "one" }),
        /ended before a done event/,
      );
      assert.equal(requests, 1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("moves an unready MP4 and both sidecars to non-inventory filenames", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "cli-render-quarantine-"));
    try {
      const finalPath = path.join(root, "dapital-canary.mp4");
      const compositionPath = `${finalPath}.composition.json`;
      const gatePath = finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json");
      await Promise.all([
        writeFile(finalPath, "video"),
        writeFile(compositionPath, "{}"),
        writeFile(gatePath, "{}"),
      ]);
      const quarantinePath = await quarantineUnreadyRender(finalPath, "gate repair", 1234);
      assert.equal(quarantinePath, `${finalPath}.quarantined-gate-repair-1234`);
      assert.equal(existsSync(finalPath), false);
      assert.equal(existsSync(compositionPath), false);
      assert.equal(existsSync(gatePath), false);
      assert.equal(quarantinePath?.endsWith(".mp4"), false);
      assert.equal(existsSync(quarantinePath!), true);
      assert.equal(existsSync(`${quarantinePath}.composition.json`), true);
      assert.equal(existsSync(`${quarantinePath}.twelvelabs-qa.json`), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Builds an uncompressed (stored) zip in memory; the reader ignores CRCs.
function storedZip(files: Array<[string, string]>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuffer = Buffer.from(name, "utf8");
    const dataBuffer = Buffer.from(content, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(dataBuffer.length, 18);
    local.writeUInt32LE(dataBuffer.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    localParts.push(local, nameBuffer, dataBuffer);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuffer.length, 20);
    central.writeUInt32LE(dataBuffer.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += 30 + nameBuffer.length + dataBuffer.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

function makeWorkbook(): Buffer {
  const sharedStrings = `<?xml version="1.0"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
<si><t>Number</t></si>
<si><t>Why Now</t></si>
<si><t>Script one text</t></si>
<si><r><t>Script </t></r><r><t>two text</t></r></si>
</sst>`;
  const sheet = `<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c></row>
<row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>1</v></c><c r="F2" t="s"><v>2</v></c></row>
<row r="3"><c r="A3"><v>2</v></c><c r="B3" t="inlineStr"><is><t>Fear &amp; Greed</t></is></c><c r="F3" t="s"><v>3</v></c></row>
<row r="4"><c r="A4"><v>3</v></c><c r="B4" t="s"><v>1</v></c></row>
</sheetData></worksheet>`;
  return storedZip([
    ["xl/sharedStrings.xml", sharedStrings],
    ["xl/worksheets/sheet1.xml", sheet],
  ]);
}

describe("readXlsxScripts", () => {
  it("reads number/angle/script columns, skips the header and script-less rows", () => {
    const rows = readXlsxScripts(makeWorkbook(), { start: 1, limit: 10 });

    assert.deepEqual(rows, [
      { number: 1, angle: "Why Now", script: "Script one text" },
      { number: 2, angle: "Fear & Greed", script: "Script two text" },
    ]);
  });

  it("applies --start and --limit like the python batch driver", () => {
    assert.deepEqual(
      readXlsxScripts(makeWorkbook(), { start: 2, limit: 10 }).map((row) => row.number),
      [2],
    );
    assert.deepEqual(
      readXlsxScripts(makeWorkbook(), { start: 1, limit: 1 }).map((row) => row.number),
      [1],
    );
  });
});
