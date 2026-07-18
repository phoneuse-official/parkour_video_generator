import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import sharp from "sharp";

import { composeBrandLockedAvatar } from "@/lib/brandLockedAvatar";
import {
  listCompanyCharacterReferences,
  selectCompanyCharacterReference,
  type CompanyCharacterReference,
} from "@/lib/companyCharacterAssets";

describe("company character references", () => {
  it("uses the existing Dapital pipeline character instead of a generic Peter", async () => {
    const references = await listCompanyCharacterReferences("dapital");
    assert.ok(references.some((reference) => reference.id === "peter_dapital"));
    assert.ok(references.every((reference) => reference.companyId === "dapital"));
    assert.ok(references.every((reference) => !reference.id.includes("clean")));
    assert.match(
      references[0]?.clothingContract ?? "",
      /approved Dapital identity and outfit reference.*re-posing.*coherent full scene.*never change the brand treatment/i,
    );
  });

  it("fails closed when a branded Stewie has not been created for the company", async () => {
    const references = await listCompanyCharacterReferences("dapital");
    assert.throws(() => selectCompanyCharacterReference(references, {
      preferredKind: "stewie",
      selectionKey: "dapital-account-1",
    }), /No branded stewie character asset exists/i);
  });

  it("composites the real approved Dapital cutout without redrawing its clothing", async () => {
    const references = await listCompanyCharacterReferences("dapital");
    const reference = references.find((item) => item.id === "peter_dapital");
    assert.ok(reference);
    const background = await sharp({
      create: { width: 1024, height: 1024, channels: 3, background: { r: 4, g: 7, b: 12 } },
    }).png().toBuffer();
    const result = await composeBrandLockedAvatar({
      background,
      foreground: await readFile(reference.assetPath),
      characterKind: reference.kind,
      characterLabel: reference.label,
    });
    const metadata = await sharp(result.bytes).metadata();
    assert.equal(metadata.width, 1024);
    assert.equal(metadata.height, 1024);
    assert.ok(result.placement.width > 500);
  });

  it("selects an exact workflow Peter or Stewie reference when available", () => {
    const references: CompanyCharacterReference[] = [{
      id: "dapital_stewie_v1",
      companyId: "dapital",
      kind: "stewie",
      label: "Dapital Stewie",
      assetPath: "/safe/dapital-stewie.png",
      description: "Approved Dapital Stewie",
      source: "workflow-upload",
      brandName: "Dapital",
      clothingContract: "Preserve all pixels.",
    }];
    assert.equal(selectCompanyCharacterReference(references, {
      preferredId: "dapital_stewie_v1",
      preferredKind: "stewie",
      selectionKey: "account-2",
    }).kind, "stewie");
  });
});
