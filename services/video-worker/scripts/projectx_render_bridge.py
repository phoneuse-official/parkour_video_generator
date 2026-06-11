from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


PROJECTX_ROOT = Path(os.getenv("PROJECTX_ROOT_DIR", Path(__file__).resolve().parents[2] / "projectX"))
if str(PROJECTX_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECTX_ROOT))

from app.render_pipeline import render_mvp_video  # type: ignore  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-json", required=True)
    args = parser.parse_args()
    payload = json.loads(Path(args.input_json).read_text(encoding="utf-8"))
    result = render_mvp_video(
        payload["plan"],
        background_index=int(payload.get("backgroundIndex", 0)),
        assets=list(payload.get("assets") or []),
        ad_brief=payload.get("adBrief") or None,
        scene_media_overrides=list(payload.get("sceneMedia") or []),
        tts_settings=dict(payload.get("ttsSettings") or {}),
        subtitle_template_id=str(payload.get("subtitleTemplateId") or "signal-yellow"),
        subtitle_position=str(payload.get("subtitlePosition") or "center"),
        reference_audio_mode=str(payload.get("referenceAudioMode") or "original"),
        character_id=str(payload.get("characterId") or "peter"),
        sound_effects_enabled=bool(payload.get("soundEffectsEnabled", True)),
    )
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
