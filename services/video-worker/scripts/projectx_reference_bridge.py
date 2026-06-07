from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


PROJECTX_ROOT = Path(os.getenv("PROJECTX_ROOT_DIR", Path(__file__).resolve().parents[2] / "projectX"))
if str(PROJECTX_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECTX_ROOT))

from app.reference_video import (  # type: ignore  # noqa: E402
    _build_soft_ad_tail,
    build_reference_assets,
    build_reference_scenes,
    detect_subtitle_top_ratio,
    extract_reference_transcript,
    run_reference_pipeline,
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--product-name", default="")
    parser.add_argument("--product-summary", default="")
    parser.add_argument("--product-url", default="")
    parser.add_argument("--target-audience", default="")
    parser.add_argument("--cta-text", default="")
    parser.add_argument("--style-id", default="educational")
    parser.add_argument("--precise-selected-video", default="")
    parser.add_argument("--precise-case-plan", default="")
    parser.add_argument("--precise-negative-profile", default="")
    parser.add_argument("--precise-report", default="")
    parser.add_argument("--precise-run-dir", default="")
    parser.add_argument("--reference-patterns-json", default="[]")
    args = parser.parse_args()
    try:
        reference_patterns = json.loads(args.reference_patterns_json or "[]")
        if not isinstance(reference_patterns, list):
            reference_patterns = []
    except json.JSONDecodeError:
        reference_patterns = []

    ad_brief = {
        "productName": args.product_name,
        "productSummary": args.product_summary,
        "productUrl": args.product_url,
        "targetAudience": args.target_audience,
        "ctaText": args.cta_text,
        "assetIds": [],
        "referencePatterns": reference_patterns,
    }
    source_path = Path(args.source)
    precise_selected = Path(args.precise_selected_video) if args.precise_selected_video else None
    precise_plan = Path(args.precise_case_plan) if args.precise_case_plan else None
    if precise_selected and precise_plan and precise_selected.exists() and precise_plan.exists():
        transcript_payload, transcript_path = extract_reference_transcript(source_path)
        scenes = build_reference_scenes(transcript_payload)
        scenes, bridge = _build_soft_ad_tail(scenes, ad_brief, args.style_id)
        crop_end_ratio = detect_subtitle_top_ratio(source_path)
        precise_extraction = {
            "selectedVideoPath": str(precise_selected),
            "casePlanPath": str(precise_plan),
            "negativeProfilePath": args.precise_negative_profile,
            "reportPath": args.precise_report,
            "runDir": args.precise_run_dir,
        }
        asset_brief = dict(ad_brief)
        asset_brief["productUrl"] = ""
        imported_assets, scene_decisions = build_reference_assets(
            source_path,
            scenes,
            crop_end_ratio=crop_end_ratio,
            precise_extraction=precise_extraction,
            ad_brief=asset_brief,
        )
        full_text = " ".join(str(scene.get("line") or "").strip() for scene in scenes).strip()
        payload = {
            "plan": {
                "hooks": [str(scene.get("line") or "").strip() for scene in scenes[:3]],
                "scenes": scenes,
                "bridge": bridge,
                "notes": [
                    "Reference mode maps the stable proven precise extractor back into editable scene assets.",
                    "Step 4 starts from clips extracted from the original video, not generic searched visuals.",
                ],
                "reference": {
                    "enabled": True,
                    "source": {
                        "type": "local-path",
                        "sourceUrl": str(source_path),
                        "cropEndRatio": crop_end_ratio,
                        "preciseExtraction": precise_extraction,
                    },
                    "transcriptPath": str(transcript_path),
                },
            },
            "raw": full_text,
            "importedAssets": imported_assets,
            "sceneDecisions": scene_decisions,
            "referenceSource": {
                "type": "local-path",
                "sourceUrl": str(source_path),
                "cropEndRatio": crop_end_ratio,
                "preciseExtraction": precise_extraction,
            },
            "transcriptPath": str(transcript_path),
            "transcript": transcript_payload,
        }
    else:
        payload = run_reference_pipeline(
            source_url=args.source,
            project_mode="ad",
            ad_brief=ad_brief,
            style_id=args.style_id,
            allow_local_path=True,
        )
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
