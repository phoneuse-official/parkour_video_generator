import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  candidateTranslationCacheKey,
  translateCandidateSummaries,
  type CandidateTranslationInput,
} from "@/lib/discovery/candidateTranslation";

const input: CandidateTranslationInput = {
  candidateId: "candidate-1",
  companyId: "interviewcoder",
  hook: "Candidates keep making the same interview mistake",
  sourcePain: "Strong applicants lose offers during live interviews.",
  reason: "The topic directly matches interview preparation.",
  sourceText: "A public post about avoidable live interview mistakes.",
};

test("candidate translations cache by content instead of repeatedly calling the model", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "candidate-translations-"));
  const cachePath = path.join(dir, "cache.json");
  let calls = 0;
  const translateBatch = async (entries: CandidateTranslationInput[]) => {
    calls += 1;
    return entries.map((entry) => ({
      candidateId: entry.candidateId,
      hook: "候选人总在面试中犯同一个错误",
      sourcePain: "优秀候选人会在现场面试中丢掉机会。",
      reason: "这个话题与面试准备直接相关。",
      sourceSummary: "一条讨论现场面试常见错误的公开帖子。",
    }));
  };

  const first = await translateCandidateSummaries([input], { cachePath, translateBatch });
  const second = await translateCandidateSummaries([input], { cachePath, translateBatch });
  assert.equal(first[0]?.hook, "候选人总在面试中犯同一个错误");
  assert.deepEqual(second, first);
  assert.equal(calls, 1);

  await fs.rm(dir, { recursive: true, force: true });
});

test("candidate translation cache key changes when displayed content changes", () => {
  assert.notEqual(
    candidateTranslationCacheKey(input),
    candidateTranslationCacheKey({ ...input, hook: `${input.hook}.` }),
  );
});
