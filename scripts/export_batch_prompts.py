#!/usr/bin/env python3
"""
Export compact prompt context for a range of challenges so bulk enrichment batches
use minimal tokens while preserving exact options, keys, focus, and explanations.

Usage:
  python3 scripts/export_batch_prompts.py <start_id> <end_id> [--pending-only]
"""
import argparse
import json
from pathlib import Path

CHALLENGES_DIR = Path("/home/antigravity/exaver2-app/public/data/challenges")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("start_id", type=int)
    parser.add_argument("end_id", type=int)
    parser.add_argument("--pending-only", action="store_true")
    args = parser.parse_args()

    out = []
    for cid in range(args.start_id, args.end_id + 1):
        fpath = CHALLENGES_DIR / f"reto-{cid:03d}.json"
        if not fpath.exists():
            continue
        data = json.loads(fpath.read_text(encoding="utf-8"))
        if args.pending_only and all("usage" in q for q in data.get("questions", [])):
            continue
        out.append({
            "id": data["id"],
            "title": data["title"],
            "format": data["format"],
            "questions": [
                {
                    "number": q["number"],
                    "key": q["key"],
                    "options": q["options"],
                    "focus": q.get("focus", ""),
                    "explanations": q["explanations"],
                }
                for q in data["questions"]
            ],
        })

    print(json.dumps(out, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
