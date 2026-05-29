"""
Standalone script: run faster_whisper word-level transcription on an audio file.
Called via subprocess with the asr venv Python.
Prints JSON list of {word, start, end} to stdout.
"""
import json
import sys
from pathlib import Path

def main() -> None:
    if len(sys.argv) < 2:
        print("[]")
        return
    audio_path = Path(sys.argv[1])
    if not audio_path.exists():
        print("[]")
        return
    try:
        from faster_whisper import WhisperModel
        model = WhisperModel("small.en", device="cpu", compute_type="int8")
        segments, _ = model.transcribe(
            str(audio_path),
            beam_size=1,
            language="en",
            word_timestamps=True,
            condition_on_previous_text=False,
        )
        words = []
        for segment in segments:
            for word in (segment.words or []):
                words.append({
                    "word": word.word.strip(),
                    "start": round(word.start, 3),
                    "end": round(word.end, 3),
                })
        print(json.dumps(words))
    except Exception as exc:
        sys.stderr.write(f"ASR failed: {exc}\n")
        print("[]")

if __name__ == "__main__":
    main()
