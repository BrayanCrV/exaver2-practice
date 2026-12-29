#!/usr/bin/env python3
"""
Unify all 181 EXAVER 2 Paper One, Part 5 challenges from Google Drive into:
  - public/data/index.json            (lightweight manifest for home screen)
  - public/data/initial-history.json  (seeded from control-reserva-exaver2.md)
  - public/data/challenges/reto-NNN.json (normalized per-challenge payloads)

Supports BOTH formats with zero content alteration:
  - Retos 1..67 (.json)
  - Retos 68..181 (.md)
"""
import json
import os
import re
import sys
from pathlib import Path

RAW_DIR = Path("/tmp/exaver_normalized")
OUT_DIR = Path("/home/antigravity/exaver2-app/public/data")
CHALLENGES_DIR = OUT_DIR / "challenges"

LETTERS = ["A", "B", "C"]


def parse_json_challenge(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    cid = int(raw["id"])
    questions = []
    for q in raw["questions"]:
        key = q["key"].strip().upper()
        opts = [str(o).strip() for o in q["options"]]
        exps = [str(e).strip() for e in q["explanations"]]
        assert len(opts) == 3, f"JSON reto {cid} Q{q['number']}: expected 3 options, got {len(opts)}"
        assert len(exps) == 3, f"JSON reto {cid} Q{q['number']}: expected 3 explanations, got {len(exps)}"
        assert key in LETTERS, f"JSON reto {cid} Q{q['number']}: invalid key {key}"
        questions.append({
            "number": int(q["number"]),
            "options": opts,
            "key": key,
            "focus": str(q.get("focus", "")).strip(),
            "phrase_es": str(q.get("phrase_es", "")).strip(),
            "explanations": exps,
            "sentences": None,
        })

    questions.sort(key=lambda x: x["number"])
    paragraphs = [str(p).strip() for p in raw["paragraphs"]]
    translations = [str(t).strip() for t in raw["translations"]]
    completed = [str(c).strip() for c in raw["completed_paragraphs"]]
    sources = []
    for s in raw.get("sources", []) or []:
        if isinstance(s, dict):
            sources.append({
                "title": str(s.get("title", "")).strip(),
                "url": str(s.get("url", "")).strip(),
            })

    return {
        "id": cid,
        "format": "json",
        "title": str(raw["title"]).strip(),
        "wordCount": int(raw.get("word_count") or sum(len(p.split()) for p in completed)),
        "paragraphs": paragraphs,
        "translations": translations,
        "completed_paragraphs": completed,
        "questions": questions,
        "sources": sources,
    }


def extract_section(text: str, heading_pattern: str) -> str:
    m = re.search(rf"^##\s+{heading_pattern}\s*$", text, flags=re.MULTILINE | re.IGNORECASE)
    if not m:
        raise ValueError(f"Missing section matching: {heading_pattern}")
    start = m.end()
    next_m = re.search(r"^##\s+", text[start:], flags=re.MULTILINE)
    return text[start:start + next_m.start()].strip() if next_m else text[start:].strip()


def clean_bullet_body(body: str):
    """
    Extract optional full sentence enclosed in guillemets «...» and the remaining explanation.
    """
    body = body.strip()
    m = re.match(r"^«(.+?)»\s*(.*)$", body, flags=re.DOTALL)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    # Also handle quoted sentences using straight/curly quotes if any edge case exists
    return None, body


def parse_md_challenge(path: Path) -> dict:
    text = path.read_text(encoding="utf-8").replace("\r\n", "\n")

    # Header: # Reto 70 · EXAVER 2 B1 · Seeing a city change from above
    h1_m = re.search(r"^#\s+Reto\s+(\d+)\s*·\s*[^·\n]+·\s*(.+?)\s*$", text, flags=re.MULTILINE)
    if not h1_m:
        # Fallback header pattern
        h1_m = re.search(r"^#\s+Reto\s+(\d+)\b.*?[·—–:-]\s*(.+?)\s*$", text, flags=re.MULTILINE)
    if not h1_m:
        raise ValueError(f"Could not parse H1 title in {path.name}")
    cid = int(h1_m.group(1))
    title = h1_m.group(2).strip()

    # Section 1: Artículo con huecos
    sec_article = extract_section(text, r"Artículo con huecos")
    lines = sec_article.splitlines()
    table_lines = []
    article_lines = []
    in_table = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("|") and re.search(r"N[º°o]?\s*\|\s*A\s*\|\s*B\s*\|\s*C", stripped, re.IGNORECASE):
            in_table = True
            table_lines.append(stripped)
            continue
        if in_table:
            if stripped.startswith("|"):
                table_lines.append(stripped)
            elif stripped == "":
                continue
            else:
                in_table = False
                article_lines.append(line)
        else:
            article_lines.append(line)

    article_text = "\n".join(article_lines).strip()
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n+", article_text) if p.strip()]

    # Parse table Nº | A | B | C
    options_by_num = {}
    for tl in table_lines:
        if re.match(r"^\|\s*[-:]+\s*\|", tl):
            continue
        cells = [c.strip() for c in tl.strip().strip("|").split("|")]
        if len(cells) != 4:
            continue
        if re.match(r"^\d+$", cells[0]):
            qnum = int(cells[0])
            options_by_num[qnum] = [cells[1], cells[2], cells[3]]

    assert sorted(options_by_num.keys()) == list(range(23, 31)), (
        f"MD reto {cid}: table numbers mismatch {sorted(options_by_num.keys())}"
    )

    # Section 2: Clave y explicación de las tres opciones
    sec_keys = extract_section(text, r"Clave y explicación de las tres opciones")
    q_blocks = re.split(r"(?=^###\s+\d+\s*[·—–:-])", sec_keys, flags=re.MULTILINE)
    questions = []
    for block in q_blocks:
        block = block.strip()
        if not block.startswith("###"):
            continue
        head_m = re.match(r"^###\s+(\d+)\s*[·—–:-]\s*([ABC])\s*[—–:-]\s*(.+?)\s*$", block.splitlines()[0])
        if not head_m:
            raise ValueError(f"MD reto {cid}: bad question heading: {block.splitlines()[0]}")
        qnum = int(head_m.group(1))
        key_letter = head_m.group(2).upper()
        key_word = head_m.group(3).strip()

        rest = "\n".join(block.splitlines()[1:]).strip()
        # Separate bullets from Patrón/Fragmento header
        bullet_start = re.search(r"^-\s+\*\*[ABC]\s*[—–-]", rest, flags=re.MULTILINE)
        meta_part = rest[:bullet_start.start()].strip() if bullet_start else rest
        bullets_part = rest[bullet_start.start():].strip() if bullet_start else ""

        focus = ""
        phrase_es = ""
        # Format A (reto 70): "Patrón: ... Fragmento: ..."
        m_inline = re.search(
            r"Patr[oó]n(?:\s+gramatical)?\s*[:.]\s*(.+?)\s+Fragmento(?:\s+y\s+traducci[oó]n)?\s*[:.]\s*(.+)$",
            meta_part,
            flags=re.IGNORECASE | re.DOTALL,
        )
        if m_inline:
            focus = m_inline.group(1).strip().rstrip(".")
            phrase_es = m_inline.group(2).strip().rstrip(".")
        else:
            # Format B (reto 183): separate lines
            m_pat = re.search(r"Patr[oó]n(?:\s+gramatical)?\s*[:.]\s*(.+)", meta_part, flags=re.IGNORECASE)
            m_frag = re.search(r"Fragmento(?:\s+y\s+traducci[oó]n)?\s*[:.]\s*(.+)", meta_part, flags=re.IGNORECASE)
            if m_pat:
                focus = m_pat.group(1).strip().rstrip(".")
            if m_frag:
                phrase_es = m_frag.group(1).strip().rstrip(".")

        # Parse the 3 bullets
        bullet_matches = list(
            re.finditer(
                r"^-\s+\*\*([ABC])\s*[—–-]\s*(.+?)\.?\*\*\s*(.+?)(?=^-\s+\*\*[ABC]\s*[—–-]|\Z)",
                bullets_part,
                flags=re.MULTILINE | re.DOTALL,
            )
        )
        if len(bullet_matches) != 3:
            raise ValueError(f"MD reto {cid} Q{qnum}: expected 3 bullets, got {len(bullet_matches)}")

        opts = options_by_num[qnum]
        exps = [None, None, None]
        sentences = [None, None, None]
        for bm in bullet_matches:
            letter = bm.group(1).upper()
            idx = LETTERS.index(letter)
            body = re.sub(r"\s+", " ", bm.group(3)).strip()
            sent, exp = clean_bullet_body(body)
            sentences[idx] = sent
            exps[idx] = exp

        assert all(exps), f"MD reto {cid} Q{qnum}: empty explanation"
        # Soft check that key_word matches table option
        key_idx = LETTERS.index(key_letter)
        if opts[key_idx].strip().lower() != key_word.strip().lower():
            # Keep warning in stderr but trust table option text if punctuation differs
            print(f"WARN MD reto {cid} Q{qnum}: key word '{key_word}' vs table '{opts[key_idx]}'", file=sys.stderr)

        questions.append({
            "number": qnum,
            "options": opts,
            "key": key_letter,
            "focus": focus,
            "phrase_es": phrase_es,
            "explanations": exps,
            "sentences": sentences if any(sentences) else None,
        })

    questions.sort(key=lambda x: x["number"])
    assert [q["number"] for q in questions] == list(range(23, 31)), f"MD reto {cid}: missing questions"

    # Section 3: Artículo resuelto y traducción por párrafos
    sec_resolved = extract_section(text, r"Artículo resuelto y traducción por párrafos")
    res_blocks = [b.strip() for b in re.split(r"\n\s*\n+", sec_resolved) if b.strip()]
    # Filter out any markdown notes/headers accidentally inside
    res_blocks = [b for b in res_blocks if not b.startswith("###") and not b.startswith("---")]
    if len(res_blocks) != len(paragraphs) * 2:
        raise ValueError(
            f"MD reto {cid}: expected {len(paragraphs)*2} EN/ES blocks, got {len(res_blocks)}"
        )
    completed = [res_blocks[i] for i in range(0, len(res_blocks), 2)]
    translations = [res_blocks[i] for i in range(1, len(res_blocks), 2)]

    # Optional Section: Fuentes consultadas
    sources = []
    try:
        sec_sources = extract_section(text, r"Fuentes consultadas")
        for sm in re.finditer(r"\[([^\]]+)\]\((https?://[^)]+)\)", sec_sources):
            sources.append({"title": sm.group(1).strip(), "url": sm.group(2).strip()})
    except ValueError:
        pass

    return {
        "id": cid,
        "format": "md",
        "title": title,
        "wordCount": sum(len(p.split()) for p in completed),
        "paragraphs": paragraphs,
        "translations": translations,
        "completed_paragraphs": completed,
        "questions": questions,
        "sources": sources,
    }


def parse_control_history(path: Path, challenges_by_id: dict) -> dict:
    text = path.read_text(encoding="utf-8")
    m = re.search(
        r"<!-- Recuperación persistente y versiones actuales:\s*(\[.*\])\s*-->",
        text,
        flags=re.DOTALL,
    )
    if not m:
        raise ValueError("Missing persistent recovery JSON comment in control-reserva-exaver2.md")
    arr = json.loads(m.group(1))

    records = {}
    for entry in arr:
        if entry.get("estado") != "corregido":
            continue
        cid = int(entry["reto"])
        res = entry.get("resultado") or {}
        score = int(res["aciertos"])
        total = int(res.get("total", 8))

        resp = res.get("respuestas")
        answers = None
        if isinstance(resp, list) and len(resp) == total:
            answers = {str(23 + i): str(resp[i]).strip().upper() for i in range(total)}
        elif score == total and cid in challenges_by_id:
            sorted_qs = sorted(challenges_by_id[cid]["questions"], key=lambda q: int(q["number"]))
            answers = {str(q["number"]): q["key"].strip().upper() for q in sorted_qs}

        fecha = res.get("fecha_local")
        completed_at = f"{fecha}T12:00:00Z" if fecha else None

        rec = {
            "id": cid,
            "status": "completed",
            "score": score,
            "total": total,
            "errorsCount": total - score,
            "answers": answers,
            "completedAt": completed_at,
            "updatedAt": 1,
            "attempts": 1,
            "fromInitialHistory": True,
        }

        alt_list = res.get("alternativas_validas")
        if isinstance(alt_list, list) and alt_list:
            rec["acceptedAlternatives"] = {
                str(a["hueco"]): str(a["elegida"]).strip().upper()
                for a in alt_list
                if "hueco" in a and "elegida" in a
            }

        records[str(cid)] = rec

    # First uncompleted challenge in 1..181
    next_pending = next((i for i in range(1, 182) if str(i) not in records), 1)
    return {
        "nextPending": next_pending,
        "records": records,
    }


def main():
    CHALLENGES_DIR.mkdir(parents=True, exist_ok=True)
    # Preserve any existing enriched distractor `usage` fields before regenerating
    saved_usage = {}
    for old_file in CHALLENGES_DIR.glob("reto-*.json"):
        try:
            old_data = json.loads(old_file.read_text(encoding="utf-8"))
            old_cid = int(old_data["id"])
            for q in old_data.get("questions", []):
                if "usage" in q:
                    saved_usage[(old_cid, int(q["number"]))] = q["usage"]
        except Exception:
            pass
        old_file.unlink()

    files = sorted(RAW_DIR.iterdir())
    challenges = []
    errors = []

    for f in files:
        if f.name == "control-reserva-exaver2.md" or f.name == "guia_maestra_speaking_exaver_b1_b2.md":
            continue
        m = re.match(r"reserva-exaver2-reto-(\d+)\.(json|md)$", f.name)
        if not m:
            continue
        try:
            if m.group(2) == "json":
                item = parse_json_challenge(f)
            else:
                item = parse_md_challenge(f)

            # Structural assertions
            assert len(item["paragraphs"]) >= 1, f"Reto {item['id']}: no paragraphs"
            assert len(item["translations"]) == len(item["paragraphs"]), f"Reto {item['id']}: translations mismatch"
            assert len(item["completed_paragraphs"]) == len(item["paragraphs"]), f"Reto {item['id']}: completed mismatch"
            joined = "\n".join(item["paragraphs"])
            for g in range(23, 31):
                assert f"[{g}]" in joined, f"Reto {item['id']}: missing [{g}] in article"

            for q in item["questions"]:
                key_pair = (int(item["id"]), int(q["number"]))
                if key_pair in saved_usage:
                    q["usage"] = saved_usage[key_pair]

            challenges.append(item)
            out_file = CHALLENGES_DIR / f"reto-{item['id']:03d}.json"
            out_file.write_text(json.dumps(item, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        except Exception as e:
            errors.append((f.name, str(e)))

    challenges.sort(key=lambda x: x["id"])
    challenges_by_id = {c["id"]: c for c in challenges}
    index_data = {
        "total": len(challenges),
        "generatedFrom": "Exaver (Google Drive, normalized 1-181)",
        "items": [
            {
                "id": c["id"],
                "title": c["title"],
                "format": c["format"],
                "wordCount": c["wordCount"],
                "file": f"reto-{c['id']:03d}.json",
            }
            for c in challenges
        ],
    }
    (OUT_DIR / "index.json").write_text(json.dumps(index_data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (OUT_DIR / "challenges.json").write_text(json.dumps(challenges, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    history = parse_control_history(RAW_DIR / "control-reserva-exaver2.md", challenges_by_id)
    (OUT_DIR / "initial-history.json").write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"Unified challenges: {len(challenges)}")
    print(f"JSON count: {sum(1 for c in challenges if c['format'] == 'json')}")
    print(f"MD count:   {sum(1 for c in challenges if c['format'] == 'md')}")
    ids = [c["id"] for c in challenges]
    expected = list(range(1, 182))
    missing = sorted(set(expected) - set(ids))
    print(f"Missing IDs: {missing}")
    print(f"Total questions: {sum(len(c['questions']) for c in challenges)}")
    print(f"Total explanations: {sum(len(q['explanations']) for c in challenges for q in c['questions'])}")
    print(f"Total translated paragraphs: {sum(len(c['translations']) for c in challenges)}")
    print(f"Initial history completed: {sum(1 for r in history['records'].values() if r['status'] == 'completed')}, nextPending: {history['nextPending']}")
    if errors:
        print(f"ERRORS ({len(errors)}):")
        for name, msg in errors:
            print(f"  - {name}: {msg}")
        sys.exit(1)
    assert len(challenges) == 181, f"Expected 181 challenges, got {len(challenges)}"
    assert ids == expected, f"Expected exact 1..181, got {min(ids)}..{max(ids)}"
    print("ALL 181 CHALLENGES VERIFIED SUCCESSFULLY!")


if __name__ == "__main__":
    main()
