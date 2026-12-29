#!/usr/bin/env python3
"""
Safely apply a batch of distractor `usage` annotations into public/data/challenges/reto-NNN.json
without altering any existing question fields, then rebuild public/data/challenges.json.

Usage:
  python3 scripts/apply_usage_batch.py <batch_json_path>

Batch JSON format:
{
  "2": {
    "23": [null, {"pattern": "...", "example_en": "...", "example_es": "..."}, null],
    ...
    "30": [...]
  }
}
"""
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from rebuild_master_bundle import rebuild_master_bundle
from validate_usage import CHALLENGES_DIR, validate_usage_array


def main():
    if len(sys.argv) != 2:
        print("Usage: python3 scripts/apply_usage_batch.py <batch_json_path>", file=sys.stderr)
        sys.exit(1)

    batch_path = Path(sys.argv[1])
    if not batch_path.exists():
        print(f"ERROR: batch file not found: {batch_path}", file=sys.stderr)
        sys.exit(1)

    batch = json.loads(batch_path.read_text(encoding="utf-8"))
    if not isinstance(batch, dict) or not batch:
        print("ERROR: batch JSON must be a non-empty object keyed by challenge ID", file=sys.stderr)
        sys.exit(1)

    # Phase 1: Validate everything before writing any file
    staged_updates = []
    errors = []

    for cid_str, q_map in batch.items():
        if not str(cid_str).isdigit():
            errors.append(f"Invalid challenge ID key: {cid_str!r}")
            continue
        cid = int(cid_str)
        if not (1 <= cid <= 181):
            errors.append(f"Challenge ID out of range (1..181): {cid}")
            continue

        fpath = CHALLENGES_DIR / f"reto-{cid:03d}.json"
        if not fpath.exists():
            errors.append(f"Missing challenge file: {fpath}")
            continue

        if not isinstance(q_map, dict):
            errors.append(f"Reto {cid}: value must be an object keyed by question number 23..30")
            continue

        data = json.loads(fpath.read_text(encoding="utf-8"))
        q_by_num = {int(q["number"]): q for q in data["questions"]}

        expected_qs = {str(n) for n in range(23, 31)}
        if set(str(k) for k in q_map.keys()) != expected_qs:
            errors.append(
                f"Reto {cid}: batch must include all 8 questions 23..30 (got {sorted(q_map.keys())})"
            )
            continue

        for qnum_str, usage in q_map.items():
            qnum = int(qnum_str)
            q = q_by_num[qnum]
            errs, _, _ = validate_usage_array(cid, qnum, str(q["key"]).strip().upper(), usage)
            errors.extend(errs)

        staged_updates.append((cid, fpath, data, q_map))

    if errors:
        print(f"ABORTED — {len(errors)} validation error(s):", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        sys.exit(1)

    # Phase 2: Apply updates atomically per file (only modifying q["usage"])
    for cid, fpath, data, q_map in staged_updates:
        for q in data["questions"]:
            q["usage"] = q_map[str(q["number"])]
        fpath.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Phase 3: Rebuild challenges.json
    total = rebuild_master_bundle()
    print(f"Applied usage batch to {len(staged_updates)} challenge(s) and rebuilt challenges.json ({total} total).")

    # Print updated validation summary
    import subprocess
    subprocess.run([sys.executable, str(SCRIPT_DIR / "validate_usage.py")], check=True)


if __name__ == "__main__":
    main()
