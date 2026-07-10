import assert from "node:assert/strict";
import test from "node:test";

import { excludePausedBrandHardAds, isPausedBrandText } from "@/lib/activeHardAds";

test("paused brand ads stay out of Remix and Settings without deleting active ads", () => {
  const ads = [
    { id: "1", brand: "Kled", label: "Kled CTA" },
    { id: "2", brand: "Levels.fyi", label: "Salary CTA" },
    { id: "3", brand: "", label: "Luel launch" },
    { id: "4", brand: "InterviewCoder", label: "Interview CTA" },
    { id: "5", brand: "Dapital", label: "Trade CTA" },
    { id: "6", brand: "", label: "Generic CTA" },
  ];
  assert.deepEqual(excludePausedBrandHardAds(ads).map((ad) => ad.id), ["4", "5", "6"]);
  assert.equal(isPausedBrandText("levels.fyi Peter", "black hoodie"), true);
  assert.equal(isPausedBrandText("Dapital Peter", "black outfit"), false);
});
