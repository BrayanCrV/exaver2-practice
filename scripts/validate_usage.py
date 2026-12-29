#!/usr/bin/env python3
"""
Validate challenge JSON files and optional distractor `usage` entries.

Usage:
  python3 scripts/validate_usage.py
  python3 scripts/validate_usage.py --only 2,68
  python3 scripts/validate_usage.py --strict-all
"""
import argparse
import json
import sys
from pathlib import Path

CHALLENGES_DIR = Path("/home/antigravity/exaver2-app/public/data/challenges")
LETTERS = ["A", "B", "C"]
EXPECTED_USAGE_KEYS = {"pattern", "example_en", "example_es"}
END_PUNCT = (".", "?", "!", "»", '"')


def validate_usage_array(cid: int, qnum: int, key_letter: str, usage) -> tuple[list[str], int, int]:
    errors = []
    populated = 0
    null_distractors = 0

    if not isinstance(usage, list) or len(usage) != 3:
        return [f"Reto {cid} Q{qnum}: 'usage' must be a list of length 3"], 0, 0

    key_idx = LETTERS.index(key_letter)
    if usage[key_idx] is not None:
        errors.append(f"Reto {cid} Q{qnum}: usage[{key_idx}] (correct key {key_letter}) MUST be null")

    for idx, entry in enumerate(usage):
        if idx == key_idx:
            continue
        if entry is None:
            null_distractors += 1
            continue
        if not isinstance(entry, dict):
            errors.append(f"Reto {cid} Q{qnum} opt {LETTERS[idx]}: usage entry must be dict or null")
            continue
        keys = set(entry.keys())
        if keys != EXPECTED_USAGE_KEYS:
            errors.append(
                f"Reto {cid} Q{qnum} opt {LETTERS[idx]}: expected keys {sorted(EXPECTED_USAGE_KEYS)}, got {sorted(keys)}"
            )
            continue
        for k in ("pattern", "example_en", "example_es"):
            val = entry[k]
            if not isinstance(val, str) or not val.strip():
                errors.append(f"Reto {cid} Q{qnum} opt {LETTERS[idx]}.{k}: must be non-empty string")
                continue
            if "**" in val or "##" in val:
                errors.append(f"Reto {cid} Q{qnum} opt {LETTERS[idx]}.{k}: contains markdown markers")
            if k in ("example_en", "example_es") and not val.strip().endswith(END_PUNCT):
                errors.append(
                    f"Reto {cid} Q{qnum} opt {LETTERS[idx]}.{k}: must end with sentence punctuation {END_PUNCT} (got {val.strip()[-15:]!r})"
                )
        populated += 1

    return errors, populated, null_distractors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--strict-all", action="store_true", help="Fail unless all 181 challenges have usage on all 8 questions")
    parser.add_argument("--only", type=str, default="", help="Comma-separated challenge IDs to validate")
    args = parser.parse_args()

    only_ids = None
    if args.only.strip():
        only_ids = {int(x.strip()) for x in args.only.split(",") if x.strip()}

    files = sorted(CHALLENGES_DIR.glob("reto-*.json"))
    all_errors = []
    enriched_ids = []
    pending_ids = []
    total_populated = 0
    total_null_distractors = 0
    checked_count = 0

    for f in files:
        data = json.loads(f.read_text(encoding="utf-8"))
        cid = int(data["id"])
        if only_ids is not None and cid not in only_ids:
            continue
        checked_count += 1

        qs = data.get("questions", [])
        nums = sorted(int(q["number"]) for q in qs)
        if nums != list(range(23, 31)):
            all_errors.append(f"Reto {cid}: expected questions 23..30, got {nums}")
            continue

        q_with_usage = 0
        for q in qs:
            qnum = int(q["number"])
            opts = q.get("options", [])
            exps = q.get("explanations", [])
            key = str(q.get("key", "")).strip().upper()
            if len(opts) != 3:
                all_errors.append(f"Reto {cid} Q{qnum}: expected 3 options, got {len(opts)}")
            if len(exps) != 3:
                all_errors.append(f"Reto {cid} Q{qnum}: expected 3 explanations, got {len(exps)}")
            if key not in LETTERS:
                all_errors.append(f"Reto {cid} Q{qnum}: invalid key {key!r}")
                continue
            if "usage" in q:
                q_with_usage += 1
                errs, pop, nd = validate_usage_array(cid, qnum, key, q["usage"])
                all_errors.extend(errs)
                total_populated += pop
                total_null_distractors += nd

        if q_with_usage == 8:
            enriched_ids.append(cid)
        elif q_with_usage == 0:
            pending_ids.append(cid)
        else:
            all_errors.append(f"Reto {cid}: partial usage enrichment ({q_with_usage}/8 questions)")
            pending_ids.append(cid)

    if only_ids is not None and checked_count != len(only_ids):
        all_errors.append(f"Requested {len(only_ids)} IDs via --only, found {checked_count}")

    total_scope = len(only_ids) if only_ids is not None else 181
    print(f"Enriched challenges: {len(enriched_ids)}/{total_scope}")
    print(f"Populated distractor usages: {total_populated} (null distractors: {total_null_distractors})")
    sample_pending = pending_ids[:25]
    suffix = " ..." if len(pending_ids) > 25 else ""
    print(f"Pending challenge IDs ({len(pending_ids)}): {sample_pending}{suffix}")

    if args.strict_all and len(enriched_ids) != 181:
        all_errors.append(f"--strict-all failed: only {len(enriched_ids)}/181 challenges fully enriched")

    if all_errors:
        print(f"VALIDATION ERRORS ({len(all_errors)}):")
        for e in all_errors[:40]:
            print(f"  - {e}")
        sys.exit(1)

    print("VALIDATION PASSED!")


if __name__ == "__main__":
    main()
