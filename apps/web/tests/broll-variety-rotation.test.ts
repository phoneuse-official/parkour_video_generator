import assert from "node:assert/strict";
import { test } from "node:test";
import { rotateNearTopCandidates } from "@/lib/dapitalBrollLibrary";

type Candidate = { id: string; score: number };

const scoreOf = (candidate: Candidate) => candidate.score;

function make(scores: Record<string, number>): Candidate[] {
  return Object.entries(scores)
    .map(([id, score]) => ({ id, score }))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}

test("no seed keeps the deterministic order", () => {
  const candidates = make({ a: 100, b: 95, c: 90 });
  assert.deepEqual(rotateNearTopCandidates(candidates, scoreOf, undefined), candidates);
});

test("rotation only permutes quality-equivalent leaders", () => {
  const candidates = make({ a: 100, b: 96, c: 92, d: 60 });
  for (const seed of ["s1", "s2", "s3", "s4", "s5"]) {
    const rotated = rotateNearTopCandidates(candidates, scoreOf, seed);
    assert.deepEqual(
      rotated.map((c) => c.id).sort(),
      ["a", "b", "c", "d"],
      "rotation must not drop or duplicate candidates",
    );
    assert.equal(rotated[3].id, "d", "clearly weaker candidates stay behind the pool");
    assert.ok(rotated[0].score >= 88, "leader always comes from the near-top pool");
  }
});

test("different seeds spread picks across the pool", () => {
  const candidates = make({ a: 100, b: 98, c: 95, d: 93 });
  const firstPicks = new Set(
    Array.from({ length: 24 }, (_, i) =>
      rotateNearTopCandidates(candidates, scoreOf, `video-${i}`)[0].id,
    ),
  );
  assert.ok(firstPicks.size >= 3, `expected 3+ distinct leaders across seeds, got ${[...firstPicks].join(",")}`);
});

test("a dominant leader is never displaced", () => {
  const candidates = make({ a: 100, b: 80, c: 70 });
  for (const seed of ["x", "y", "z"]) {
    assert.equal(rotateNearTopCandidates(candidates, scoreOf, seed)[0].id, "a");
  }
});

test("same seed gives a stable order", () => {
  const candidates = make({ a: 100, b: 97, c: 94 });
  assert.deepEqual(
    rotateNearTopCandidates(candidates, scoreOf, "stable"),
    rotateNearTopCandidates(candidates, scoreOf, "stable"),
  );
});
