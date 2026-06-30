# SOP Observation Report

Version: `0.1`

Scope: 15 pipeline-shaped observation samples, 5 each for InterviewCoder, Cluely, and Levels.fyi. These samples are deterministic script and B-roll plans run through the same `buildSopComplianceReport` and non-blocking `sop_gate_policy` used by Create/Studio metadata. They are not fresh API generations; local generated props currently only contain older InterviewCoder renders without SOP metadata.

## Summary

- Status counts: {"pass":9,"fail":6}
- Gate action counts: {"pass":9,"would_block":6}
- Current policy is still non-blocking: `would_block` means review before enabling hard gates.

| Brand | Samples | Pass | Needs Review | Fail | Would Block | Avg Product % | CTA Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| interviewcoder | 5 | 3 | 0 | 2 | 2 | 60 | DSA, INTERVIEWPETER20, SYSTEM, INTERVIEW |
| cluely | 5 | 3 | 0 | 2 | 2 | 75 | MEETING, INTERVIEW, NEGOTIATE, CALL, DSA |
| levelsfyi | 5 | 3 | 0 | 2 | 2 | 63 | SALARY, OFFER, LEVELS, NEGOTIATE |

## Sample Results

| Sample | Brand | Expected | Status | Gate | Product % | CTA | Top Issue |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ic_github_repo | interviewcoder | clean | pass | pass | 75 | DSA | none |
| ic_live_freeze_discount | interviewcoder | clean | pass | pass | 75 | INTERVIEWPETER20 | none |
| ic_system_design | interviewcoder | clean | pass | pass | 75 | SYSTEM | none |
| ic_generated_proof_probe | interviewcoder | risk_probe | fail | would_block | 75 | INTERVIEW | Proof/source slot uses generated visual. |
| ic_product_first_probe | interviewcoder | risk_probe | fail | would_block | 0 | INTERVIEW | Hook appears to be product-first. |
| cluely_meeting_freeze | cluely | clean | pass | pass | 75 | MEETING | none |
| cluely_recruiter_call | cluely | clean | pass | pass | 75 | INTERVIEW | none |
| cluely_negotiation | cluely | clean | pass | pass | 75 | NEGOTIATE | none |
| cluely_generated_proof_probe | cluely | risk_probe | fail | would_block | 75 | CALL | Proof/source slot uses generated visual. |
| cluely_wrong_cta_probe | cluely | risk_probe | fail | would_block | 75 | DSA | CTA keyword DSA is not in the brand playbook. |
| levels_salary_band | levelsfyi | clean | pass | pass | 75 | SALARY | none |
| levels_offer_lowball | levelsfyi | clean | pass | pass | 75 | OFFER | none |
| levels_leveling | levelsfyi | clean | pass | pass | 75 | LEVELS | none |
| levels_generated_chart_probe | levelsfyi | risk_probe | fail | would_block | 75 | SALARY | Proof/source slot uses generated visual. |
| levels_early_product_probe | levelsfyi | risk_probe | fail | would_block | 13 | NEGOTIATE | Product appears before an inferred tension line. |

## Issue Frequency

| Issue | Count |
| --- | --- |
| generated_proof | 3 |
| product_before_tension | 2 |
| product_placement_window | 2 |
| product_first_hook | 1 |
| wrong_brand_cta | 1 |

## Calibration Applied

- CTA detection no longer treats ordinary coding-language `code` as a CTA by itself.
- CTA token validation now accepts brand discount codes as well as comment keywords.

## Observed Rule Behavior

- Clean resource, pain, scenario, and misconception samples pass when product appears around 65%-80%, tension appears first, proof uses screenshots, and CTA matches the playbook.
- Generated proof probes reliably fail because a `proof_source` slot cannot be satisfied by generated visuals.
- Product-first and product-before-tension probes reliably fail and are marked `would_block` under the non-blocking policy.
- Wrong-brand CTA probes reliably fail when a comment keyword belongs to another brand territory.

## First Hard Gate Candidates

Enable only after at least one real API batch confirms low false-positive rates:

1. `generated_proof`: proof/source slot uses generated visual.
2. `generated_product_ui`: product bridge uses generated/fake product UI.
3. `wrong_brand_cta`: CTA keyword or code is not in the active brand playbook.
4. `product_first_hook`: first line opens with the product without a direct-ad brief.

Keep `product_placement_window` as warning until more real samples show whether 65%-80% is too strict for 8-line scripts.

## Machine Summary

```json
{
  "generated_at": "2026-06-27T02:15:03.660Z",
  "sample_count": 15,
  "status_counts": {
    "pass": 9,
    "fail": 6
  },
  "gate_counts": {
    "pass": 9,
    "would_block": 6
  },
  "issue_counts": {
    "generated_proof": 3,
    "product_first_hook": 1,
    "product_before_tension": 2,
    "product_placement_window": 2,
    "wrong_brand_cta": 1
  },
  "samples": [
    {
      "id": "ic_github_repo",
      "brand_id": "interviewcoder",
      "territory": "github_interview_repo",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "DSA",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "reaction",
        "value",
        "proof",
        "tension",
        "tension",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "reaction_meme",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "ic_live_freeze_discount",
      "brand_id": "interviewcoder",
      "territory": "leetcode_brain_freeze",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "INTERVIEWPETER20",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "value",
        "reaction",
        "misconception",
        "tension",
        "tension",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "reaction_meme",
        "concept_visual",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "ic_system_design",
      "brand_id": "interviewcoder",
      "territory": "system_design_pressure",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "SYSTEM",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "reaction",
        "misconception",
        "tension",
        "tension",
        "pressure_scenario",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "reaction_meme",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "ic_generated_proof_probe",
      "brand_id": "interviewcoder",
      "territory": "hiring_market_shift",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 75,
      "cta_keyword": "INTERVIEW",
      "issues": [
        {
          "area": "broll",
          "severity": "error",
          "lineNumber": 3,
          "message": "Proof/source slot uses generated visual."
        }
      ],
      "hard_block_candidates": [
        "generated_proof"
      ],
      "labels": [
        "hook",
        "reaction",
        "proof",
        "tension",
        "tension",
        "tension",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "ic_product_first_probe",
      "brand_id": "interviewcoder",
      "territory": "interview_red_flags",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 0,
      "cta_keyword": "INTERVIEW",
      "issues": [
        {
          "area": "script",
          "severity": "error",
          "lineNumber": 1,
          "message": "Hook appears to be product-first."
        },
        {
          "area": "script",
          "severity": "error",
          "lineNumber": 1,
          "message": "Product appears before an inferred tension line."
        },
        {
          "area": "script",
          "severity": "warning",
          "lineNumber": 1,
          "message": "Product placement is 0%, outside 65-80%."
        }
      ],
      "hard_block_candidates": [
        "product_first_hook",
        "product_before_tension"
      ],
      "labels": [
        "product_mechanism",
        "reaction",
        "tension",
        "reaction",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "product_bridge",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "cluely_meeting_freeze",
      "brand_id": "cluely",
      "territory": "meeting_brain_freeze",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "MEETING",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "value",
        "tension",
        "tension",
        "reaction",
        "pressure_scenario",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "cluely_recruiter_call",
      "brand_id": "cluely",
      "territory": "recruiter_screen_panic",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "INTERVIEW",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "reaction",
        "tension",
        "pressure_scenario",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "cluely_negotiation",
      "brand_id": "cluely",
      "territory": "salary_negotiation_call",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "NEGOTIATE",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "value",
        "tension",
        "tension",
        "tension",
        "value",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "cluely_generated_proof_probe",
      "brand_id": "cluely",
      "territory": "meeting_productivity_stats",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 75,
      "cta_keyword": "CALL",
      "issues": [
        {
          "area": "broll",
          "severity": "error",
          "lineNumber": 3,
          "message": "Proof/source slot uses generated visual."
        }
      ],
      "hard_block_candidates": [
        "generated_proof"
      ],
      "labels": [
        "hook",
        "reaction",
        "tension",
        "tension",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "cluely_wrong_cta_probe",
      "brand_id": "cluely",
      "territory": "interview_call_pressure",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 75,
      "cta_keyword": "DSA",
      "issues": [
        {
          "area": "script",
          "severity": "error",
          "lineNumber": 8,
          "message": "CTA keyword DSA is not in the brand playbook."
        }
      ],
      "hard_block_candidates": [
        "wrong_brand_cta"
      ],
      "labels": [
        "hook",
        "value",
        "tension",
        "tension",
        "reaction",
        "value",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "levels_salary_band",
      "brand_id": "levelsfyi",
      "territory": "salary_band_reality",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "SALARY",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "tension",
        "proof",
        "proof",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "levels_offer_lowball",
      "brand_id": "levelsfyi",
      "territory": "offer_lowball",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "OFFER",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "value",
        "proof",
        "tension",
        "reaction",
        "value",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "levels_leveling",
      "brand_id": "levelsfyi",
      "territory": "leveling_mismatch",
      "expected_use": "clean",
      "status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "LEVELS",
      "issues": [],
      "hard_block_candidates": [],
      "labels": [
        "hook",
        "reaction",
        "value",
        "reaction",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "levels_generated_chart_probe",
      "brand_id": "levelsfyi",
      "territory": "compensation_data",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 75,
      "cta_keyword": "SALARY",
      "issues": [
        {
          "area": "broll",
          "severity": "error",
          "lineNumber": 3,
          "message": "Proof/source slot uses generated visual."
        }
      ],
      "hard_block_candidates": [
        "generated_proof"
      ],
      "labels": [
        "hook",
        "reaction",
        "proof",
        "reaction",
        "tension",
        "reaction",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "proof_source",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    },
    {
      "id": "levels_early_product_probe",
      "brand_id": "levelsfyi",
      "territory": "salary_negotiation",
      "expected_use": "risk_probe",
      "status": "fail",
      "gate_action": "would_block",
      "product_placement_pct": 13,
      "cta_keyword": "NEGOTIATE",
      "issues": [
        {
          "area": "script",
          "severity": "error",
          "lineNumber": 2,
          "message": "Product appears before an inferred tension line."
        },
        {
          "area": "script",
          "severity": "warning",
          "lineNumber": 2,
          "message": "Product placement is 13%, outside 65-80%."
        }
      ],
      "hard_block_candidates": [
        "product_before_tension"
      ],
      "labels": [
        "hook",
        "product_mechanism",
        "reaction",
        "tension",
        "reaction",
        "value",
        "product_bridge",
        "cta"
      ],
      "slot_types": [
        "hook_graphic",
        "product_bridge",
        "concept_visual",
        "product_bridge",
        "cta_card"
      ]
    }
  ]
}
```
