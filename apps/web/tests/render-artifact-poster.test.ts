import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { artifactPosterPath } from "@/lib/renderArtifactPoster";

const webRoot = path.resolve(import.meta.dirname, "..");
const poster = readFileSync(path.join(webRoot, "lib/renderArtifactPoster.ts"), "utf8");

describe("Artifact poster paths", () => {
  it("folds an artifact id into one safe .jpg filename", () => {
    const remix = artifactPosterPath("remix-version:a6d42b99");
    assert.equal(path.basename(remix), "remix-version_a6d42b99.jpg");
    const exclusive = artifactPosterPath("exclusive:cluely:xlsx-120-g60");
    assert.equal(path.basename(exclusive), "exclusive_cluely_xlsx-120-g60.jpg");
    // No id may escape the covers directory.
    assert.equal(path.basename(artifactPosterPath("../../etc/passwd")), ".._.._etc_passwd.jpg");
  });

  it("keeps the candidate file a .jpg so ffmpeg can infer the format", () => {
    // ffmpeg picks its output format from the extension: a bare ".candidate"
    // suffix made every poster write fail with no usable error at the call site.
    const match = /const candidatePath = ([^;]+);/.exec(poster);
    assert.ok(match, "candidate path assignment not found");
    assert.match(match[1], /\.candidate\.jpg/);
    assert.doesNotMatch(match[1], /`\$\{posterPath\}\.candidate`/);
  });
});
