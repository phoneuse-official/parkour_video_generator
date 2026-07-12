import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildAudioMixGraph,
  buildVariantId,
  isTrustedCachedCompositionAudit,
  readXlsxScripts,
  rewriteGeneratedAssetUrls,
  slugifyAngle,
  type CliRenderProps,
} from "../scripts/cli-render-batch";

const BASE_URL = "http://127.0.0.1:3000";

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
      "[0:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,atempo=1.1500,apad,atrim=0:3.000,asetpts=N/SR/TB[s0]",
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

describe("cached Exclusive composition trust", () => {
  it("requires the new AI concept and approved gallery audit before skipping a cached render", () => {
    assert.equal(isTrustedCachedCompositionAudit(null), false);
    assert.equal(isTrustedCachedCompositionAudit({ mixDecision: { ok: true, galleryCount: 1 } }), false);
    assert.equal(isTrustedCachedCompositionAudit({
      mixDecision: { ok: true, generatedConceptCount: 1, galleryCount: 1 },
    }), true);
    assert.equal(isTrustedCachedCompositionAudit({
      mixDecision: { ok: false, generatedConceptCount: 1, galleryCount: 1 },
    }), false);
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
