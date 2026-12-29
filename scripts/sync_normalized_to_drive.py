#!/usr/bin/env python3
"""
Sync all 181 normalized challenge files (old 3..183 -> new 1..181) and
control-reserva-exaver2.md to the Google Drive Exaver folder using immutable fileIds.

Leaves guia_maestra_speaking_exaver_b1_b2.md untouched.
Uses a JSON checkpoint for idempotency and exponential backoff on Drive rate limits.
"""
import concurrent.futures
import json
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

FOLDER_ID = "1nYUKEz75GDQ-dwODapr7NnMypk-nwnBA"
CONTROL_FILE_ID = "1pVeePsRhM0zTf31eCPFU9fd07nY9s2lF"
SKIP_FILE_IDS = {"1o6XvUYRKo097r1knMHzQ5uvh3f7P_v0E"}  # guia_maestra_speaking_exaver_b1_b2.md

NORM_DIR = Path("/tmp/exaver_normalized")
ORIG_LS_PATH = Path("/tmp/exaver_ls.json")
CHECKPOINT_PATH = Path("/tmp/exaver_drive_sync_checkpoint.json")

lock = threading.Lock()


def load_checkpoint() -> dict:
    if CHECKPOINT_PATH.exists():
        try:
            return json.loads(CHECKPOINT_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_checkpoint(cp: dict):
    with lock:
        tmp = CHECKPOINT_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(cp, indent=2), encoding="utf-8")
        tmp.replace(CHECKPOINT_PATH)


def run_gdrive_with_retry(cmd: list, label: str, max_attempts: int = 12):
    for attempt in range(max_attempts):
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode == 0:
            return True
        err = (r.stderr + r.stdout).replace("\n", " ").strip()
        is_rate_limit = any(
            tok in err for tok in ("RATE_LIMIT_EXCEEDED", "Quota exceeded", "rateLimitExceeded", "userRateLimitExceeded", "429")
        )
        is_perm_err = any(
            tok in err for tok in ("insufficientFilePermissions", "401", "Unauthorized", "Login Required")
        )
        if is_perm_err and not is_rate_limit:
            raise RuntimeError(f"Permission/auth error on {label}: {err[:300]}")
        if is_rate_limit or "403" in err or "500" in err or "503" in err or "backendError" in err:
            wait = min(15.0, 1.4 * (1.4 ** attempt))
            if attempt >= 4:
                print(f"  [retry {attempt+1}/{max_attempts}] {label} waiting {wait:.1f}s ({err[:100]})", flush=True)
            time.sleep(wait)
            continue
        raise RuntimeError(f"Unexpected error on {label}: {err[:300]}")
    raise RuntimeError(f"Exceeded max attempts on {label}")


def list_live_folder() -> list:
    for attempt in range(8):
        r = subprocess.run(
            ["gdrive", "readonly", "ls", FOLDER_ID, "--json"],
            capture_output=True,
            text=True,
        )
        if r.returncode == 0:
            data = json.loads(r.stdout)
            return data if isinstance(data, list) else data.get("files", data.get("items", []))
        err = (r.stderr + r.stdout).replace("\n", " ")
        if "RATE_LIMIT_EXCEEDED" in err or "403" in err or "429" in err:
            time.sleep(min(15.0, 1.5 * (1.4 ** attempt)))
            continue
        raise RuntimeError(f"Failed to list Drive folder: {err[:250]}")
    raise RuntimeError("Exceeded max attempts listing Drive folder")


def sync_one(item: dict, cp: dict):
    fid = item["id"]
    new_name = item["new_name"]
    local_path = str(NORM_DIR / new_name)
    mime = item["mime"]

    with lock:
        state = cp.setdefault(fid, {"updated": False, "renamed": False})
        already_updated = state["updated"]
        already_renamed = state["renamed"]

    if not already_updated:
        run_gdrive_with_retry(
            ["gdrive", "mutate", "update", fid, local_path, "--mime-type", mime],
            f"update {item['old_name']} -> {new_name}",
        )
        with lock:
            cp[fid]["updated"] = True
        save_checkpoint(cp)

    if not already_renamed:
        if item["live_name"] == new_name:
            with lock:
                cp[fid]["renamed"] = True
            save_checkpoint(cp)
        else:
            run_gdrive_with_retry(
                ["gdrive", "mutate", "rename", fid, new_name],
                f"rename {item['live_name']} -> {new_name}",
            )
            with lock:
                cp[fid]["renamed"] = True
            save_checkpoint(cp)


def main():
    orig_data = json.loads(ORIG_LS_PATH.read_text(encoding="utf-8"))
    orig_files = orig_data if isinstance(orig_data, list) else orig_data.get("files", orig_data.get("items", []))

    live_files = list_live_folder()
    live_by_id = {f["id"]: f["name"] for f in live_files}
    print(f"Live Drive items: {len(live_files)}", flush=True)

    tasks = []
    for f in orig_files:
        fid = f["id"]
        if fid in SKIP_FILE_IDS or fid == CONTROL_FILE_ID:
            continue
        m = re.match(r"^reserva-exaver2-reto-(\d+)\.(json|md)$", f["name"])
        if not m:
            continue
        old_id = int(m.group(1))
        ext = m.group(2)
        new_id = old_id - 2
        new_name = f"reserva-exaver2-reto-{new_id:03d}.{ext}"
        mime = "application/json" if ext == "json" else "text/markdown"
        if fid not in live_by_id:
            raise RuntimeError(f"Expected fileId {fid} ({f['name']}) missing from live Drive folder!")
        if not (NORM_DIR / new_name).exists():
            raise FileNotFoundError(f"Normalized file missing: {NORM_DIR / new_name}")
        tasks.append({
            "id": fid,
            "old_id": old_id,
            "new_id": new_id,
            "old_name": f["name"],
            "live_name": live_by_id[fid],
            "new_name": new_name,
            "mime": mime,
        })

    tasks.sort(key=lambda x: x["old_id"])
    assert len(tasks) == 181, f"Expected 181 challenge files, got {len(tasks)}"
    assert tasks[0]["old_id"] == 3 and tasks[-1]["old_id"] == 183

    cp = load_checkpoint()
    done_count = 0
    start_t = time.time()

    # Process in ascending pairs so renames never collide
    for i in range(0, len(tasks), 2):
        pair = tasks[i : i + 2]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            futures = [ex.submit(sync_one, item, cp) for item in pair]
            for fut in concurrent.futures.as_completed(futures):
                fut.result()
                done_count += 1
        if done_count % 20 == 0 or done_count == len(tasks):
            elapsed = time.time() - start_t
            print(f"Progress: {done_count}/{len(tasks)} synced ({elapsed:.1f}s elapsed)", flush=True)

    # Finally update control-reserva-exaver2.md
    ctrl_key = CONTROL_FILE_ID
    if not cp.get(ctrl_key, {}).get("updated"):
        print("Updating control-reserva-exaver2.md...", flush=True)
        run_gdrive_with_retry(
            [
                "gdrive",
                "mutate",
                "update",
                CONTROL_FILE_ID,
                str(NORM_DIR / "control-reserva-exaver2.md"),
                "--mime-type",
                "text/markdown",
            ],
            "update control-reserva-exaver2.md",
        )
        cp[ctrl_key] = {"updated": True, "renamed": True}
        save_checkpoint(cp)

    print("ALL 181 CHALLENGES + CONTROL FILE SYNCED TO GOOGLE DRIVE!", flush=True)

    # Verify live Drive state
    final_files = list_live_folder()
    names = sorted(f["name"] for f in final_files)
    others = [n for n in names if not re.match(r"^reserva-exaver2-reto-\d+\.(json|md)$", n)]
    challenge_entries = []
    for n in names:
        m = re.match(r"^reserva-exaver2-reto-(\d+)\.(json|md)$", n)
        if m:
            challenge_entries.append((int(m.group(1)), m.group(2), n))
    challenge_entries.sort()

    ids = [x[0] for x in challenge_entries]
    json_ids = [x[0] for x in challenge_entries if x[1] == "json"]
    md_ids = [x[0] for x in challenge_entries if x[1] == "md"]

    print(f"VERIFICATION — Total items in Drive: {len(final_files)}")
    print(f"VERIFICATION — Non-challenge items: {others}")
    print(f"VERIFICATION — Challenge count: {len(ids)} (min={min(ids)}, max={max(ids)})")
    print(f"VERIFICATION — JSON: {len(json_ids)} ({min(json_ids)}..{max(json_ids)}) | MD: {len(md_ids)} ({min(md_ids)}..{max(md_ids)})")

    assert len(final_files) == 183, f"Expected 183 total items, got {len(final_files)}"
    assert others == ["control-reserva-exaver2.md", "guia_maestra_speaking_exaver_b1_b2.md"], f"Unexpected others: {others}"
    assert ids == list(range(1, 182)), f"IDs mismatch! Missing={set(range(1,182))-set(ids)} Extra={set(ids)-set(range(1,182))}"
    assert json_ids == list(range(1, 68)) and md_ids == list(range(68, 182))
    print("GOOGLE DRIVE VERIFICATION PASSED 100%!")


if __name__ == "__main__":
    main()
