import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { csvObjects, parseCsv } from "@/lib/csv";

describe("CSV parser", () => {
  it("parses quoted commas, escaped quotes, and CRLF rows", () => {
    assert.deepEqual(parseCsv('name,caption\r\n"phone, 1","say ""hello"""\r\n'), [
      ["name", "caption"],
      ["phone, 1", 'say "hello"'],
    ]);
  });

  it("maps rows to header-keyed objects", () => {
    assert.deepEqual(csvObjects("companyId,platform,handle\ndapital,tiktok,@one\n"), [
      { companyId: "dapital", platform: "tiktok", handle: "@one" },
    ]);
  });
});
