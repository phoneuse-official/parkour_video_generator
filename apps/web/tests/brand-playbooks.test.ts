import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMPANY_CONFIGS } from "../config/brand";
import {
  formatActiveScriptModeForPrompt,
  formatPlaybookBrollRulesForPrompt,
  formatPlaybookScriptRulesForPrompt,
  getBrandPlaybook,
  getBrollRules,
  getScriptRules,
} from "../lib/brandPlaybooks";

describe("brand playbook loader", () => {
  it("loads the machine playbooks with required territory coverage", () => {
    for (const brandId of ["interviewcoder", "cluely", "levelsfyi", "dapital"] as const) {
      const playbook = getBrandPlaybook(brandId);

      assert.ok(playbook, `expected ${brandId} playbook`);
      assert.equal(playbook.brand_id, brandId);
      assert.ok(playbook.hook_territories.length >= 20);
      assert.ok(playbook.cta_library.comment_keywords.length > 0);
      assert.equal(playbook.broll_defaults.density, "strong_anchor_first");
      assert.equal(playbook.acquisition_rules.discovery_scope, "all_web");
      assert.equal(playbook.source_policy.generated_visual_can_satisfy_proof, false);
      assert.equal(playbook.visual_quality_rules.meme_rules.max_slots_default, 3);
      assert.equal(playbook.visual_quality_rules.cta_visual_rules.prefer_branded_card, true);
      assert.ok(playbook.visual_quality_rules.recommended_slot_distribution.hook_graphic);
      assert.ok(playbook.script_rules.script_modes.tool_or_resource);
      assert.ok(playbook.visual_quality_rules.mode_slot_distribution.tool_or_resource.proof_source);
      assert.deepEqual(playbook.visual_quality_rules.broll_reuse_rules.allowed_reasons, [
        "same_mechanism_new_step",
        "before_after_comparison",
        "source_reinforcement",
      ]);
    }
  });

  it("returns null for brands without machine playbooks", () => {
    assert.equal(getBrandPlaybook("luel"), null);
    assert.equal(getScriptRules("kled"), null);
    assert.equal(getBrollRules("luel"), null);
  });

  it("formats script rules for prompt injection", () => {
    const context = formatPlaybookScriptRulesForPrompt(COMPANY_CONFIGS.interviewcoder);

    assert.match(context, /BRAND PLAYBOOK SCRIPT RULES: interviewcoder/);
    assert.match(context, /Default product placement: 65-80%/);
    assert.match(context, /Supported script modes:/);
    assert.match(context, /tool_or_resource:/);
    assert.match(context, /Approved hook territories:/);
    assert.match(context, /github_interview_repo/);
    assert.match(context, /CTA library:/);
    assert.match(context, /DSA: DSA checklist/);
    assert.match(context, /Wrong-brand checks:/);
  });

  it("formats the active script mode for prompt injection", () => {
    const context = formatActiveScriptModeForPrompt(
      COMPANY_CONFIGS.interviewcoder,
      "technical_explainer",
    );

    assert.match(context, /ACTIVE SCRIPT MODE: technical_explainer/);
    assert.match(context, /Product placement must land at 75-90%/);
    assert.match(context, /mechanism hook/i);
    assert.match(context, /checklist-style CTA/i);
  });

  it("formats B-roll rules for prompt injection", () => {
    const context = formatPlaybookBrollRulesForPrompt(COMPANY_CONFIGS.dapital);

    assert.match(context, /BRAND PLAYBOOK B-ROLL RULES: dapital/);
    assert.match(context, /Density: strong_anchor_first/);
    assert.match(context, /Source-enhanced AI hook graphic: true/);
    assert.match(context, /Generated visuals must have no readable text: true/);
    assert.match(context, /generated visuals can satisfy factual proof: false/i);
    assert.match(context, /Acquisition scope: all_web; default auto use: true/);
    assert.match(context, /Video B-roll preferred types:/);
    assert.match(context, /proof_source:/);
    assert.match(context, /Recommended slot distribution:/);
    assert.match(context, /Mode-specific slot distribution:/);
    assert.match(context, /B-roll reuse requires reuseReason=true/);
    assert.match(context, /banned meme families:/);
  });
});
