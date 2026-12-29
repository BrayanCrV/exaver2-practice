#!/usr/bin/env python3
"""
Rebuild public/data/challenges.json from public/data/challenges/reto-001.json..reto-181.json.
"""
import json
import sys
from pathlib import Path

OUT_DIR = Path("/home/antigravity/exaver2-app/public/data")
CHALLENGES_DIR = OUT_DIR / "challenges"


def rebuild_master_bundle(challenges_dir: Path = CHALLENGES_DIR, out_file: Path = OUT_DIR / "challenges.json") -> int:
    files = sorted(challenges_dir.glob("reto-*.json"))
    challenges = [json.loads(f.read_text(encoding="utf-8")) for f in files]
    challenges.sort(key=lambda x: int(x["id"]))

    ids = [int(c["id"]) for c in challenges]
    expected = list(range(1, 182))
    if len(challenges) != 181 or ids != expected:
        missing = sorted(set(expected) - set(ids))
        extra = sorted(set(ids) - set(expected))
        raise ValueError(f"Expected exact 181 challenges (1..181), got {len(challenges)} (missing={missing}, extra={extra})")

    out_file.write_text(
        json.dumps(challenges, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return len(challenges)


def main():
    count = rebuild_master_bundle()
    size_kb = (OUT_DIR / "challenges.json").stat().st_size / 1024
    print(f"Rebuilt challenges.json: {count} challenges ({size_kb:.1f} KB)")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)
