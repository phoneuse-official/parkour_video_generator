# SOP Real Batch Report

Run: `dapital-demo-20260627142802`

## Scope

- Base URL: `http://127.0.0.1:3000`
- Generate endpoint: `POST /api/generate`
- B-roll enabled: `true`
- Requested samples: 1
- Successful real generations: 1
- Failed generations: 0
- Total observed elapsed time: 93s

## Summary

- SOP status counts: {"pass":1}
- Gate action counts: {"pass":1}
- Current SOP gate policy remains non-blocking; `would_block` is observation metadata.

| Brand | Runs | OK | Pass | Needs Review | Fail | Would Block |
| --- | --- | --- | --- | --- | --- | --- |
| interviewcoder | 0 | 0 | 0 | 0 | 0 | 0 |
| cluely | 0 | 0 | 0 | 0 | 0 | 0 |
| levelsfyi | 0 | 0 | 0 | 0 | 0 | 0 |
| dapital | 1 | 1 | 1 | 0 | 0 | 0 |

## Sample Results

| Sample | Brand | OK | SOP | Gate | B-roll Dist | Asset QA | Elapsed | Last Stage | Product % | CTA | Issues/Error |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dapital_english_twitter_late | dapital | yes | pass | pass | 84 good | 92 needs_review | 93s | broll | 75 | ALPHA | none |

## Fixture Comparison

Fixture summary was available and is stored alongside this report for comparison in `brand_playbooks/observation/sop-observation-summary.json`.

## Hard Gate Recommendation

Keep hard gates disabled until at least one full 5-per-brand real batch has low false positives. If the next full run matches fixtures, start with `generated_proof` and `wrong_brand_cta` only.

## Machine Summary

```json
{
  "run_id": "dapital-demo-20260627142802",
  "base_url": "http://127.0.0.1:3000",
  "enable_broll": true,
  "status_counts": {
    "pass": 1
  },
  "gate_counts": {
    "pass": 1
  },
  "results": [
    {
      "id": "dapital_english_twitter_late",
      "brand_id": "dapital",
      "territory": "english_twitter_late",
      "variant_id": "dapital-sop-dapital-demo-20260627142802-dapital-1",
      "ok": true,
      "response_path": "brand_playbooks/observation/real-batch/dapital-demo-20260627142802/dapital-dapital_english_twitter_late.response.json",
      "props_path": "brand_playbooks/observation/real-batch/dapital-demo-20260627142802/dapital-dapital_english_twitter_late.props.json",
      "sop_status": "pass",
      "gate_action": "pass",
      "product_placement_pct": 75,
      "cta_keyword": "ALPHA",
      "issue_count": 0,
      "issues": [],
      "broll_slot_distribution": {
        "hook_graphic": 1,
        "concept_visual": 4,
        "proof_source": 1,
        "product_bridge": 1,
        "cta_card": 1
      },
      "broll_distribution_score": 84,
      "broll_distribution_grade": "good",
      "broll_distribution_weaknesses": [
        "B-roll concept_visual is high: 4/8 (50%), target 0-2 slots.",
        "B-roll soft_ad_short concept_diagram is high: 4/8 (50%), target 0-2 slots."
      ],
      "broll_asset_qa_status": "needs_review",
      "broll_asset_qa_score": 92,
      "broll_asset_qa_issues": [
        {
          "severity": "warning",
          "lineNumber": 3,
          "slotType": "proof_source",
          "message": "proof_source slot has no attached B-roll asset."
        }
      ],
      "elapsed_ms": 93345,
      "stage_timings_ms": {
        "planning": 36,
        "broll-director": 44,
        "audio": 46516,
        "broll": 43713
      },
      "last_progress": {
        "stage": "broll",
        "progress": 0.80625,
        "elapsed_ms": 93314
      },
      "timeout_stage": null
    }
  ]
}
```
