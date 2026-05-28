from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


PROJECTX_ROOT = Path(os.getenv("PROJECTX_ROOT_DIR", Path(__file__).resolve().parents[2] / "projectX"))
if str(PROJECTX_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECTX_ROOT))

from app.fish_audio import FishAudioError, synthesize_preview  # type: ignore  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--text", required=True)
    parser.add_argument("--voice-id", required=True)
    parser.add_argument("--output-name", required=True)
    parser.add_argument("--speed", type=float, default=1.0)
    args = parser.parse_args()
    try:
        target = synthesize_preview(
            text=args.text,
            voice_id=args.voice_id,
            output_name=args.output_name,
            speed=args.speed,
            temperature=0.2,
        )
    except FishAudioError as exc:
        sys.stderr.write(str(exc))
        return 1
    sys.stdout.write(json.dumps({"path": str(target)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
