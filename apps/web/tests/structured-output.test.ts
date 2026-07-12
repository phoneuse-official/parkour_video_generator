import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseStructuredJsonText } from "../lib/structuredOutput";

describe("structured output JSON parsing", () => {
  it("accepts a plain JSON document", () => {
    assert.deepEqual(parseStructuredJsonText('{"ok":true}'), { ok: true });
  });

  it("accepts one exact json fence from an OpenAI-compatible gateway", () => {
    assert.deepEqual(
      parseStructuredJsonText('```json\n{"scripts":[]}\n```'),
      { scripts: [] },
    );
  });

  it("rejects prose, unlabeled fences, and trailing content", () => {
    assert.throws(() => parseStructuredJsonText('Here is JSON:\n{"ok":true}'));
    assert.throws(() => parseStructuredJsonText('```\n{"ok":true}\n```'));
    assert.throws(() => parseStructuredJsonText('```json\n{"ok":true}\n```\nextra'));
    assert.throws(() => parseStructuredJsonText('```javascript\n{"ok":true}\n```'));
    assert.throws(() => parseStructuredJsonText('```json\n{"ok":true\n```'));
    assert.throws(() => parseStructuredJsonText('```json\n{"ok":true}\n```\n```json\n{}\n```'));
  });
});
