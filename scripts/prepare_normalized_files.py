#!/usr/bin/env python3
"""
Normalize all 181 existing EXAVER 2 challenges (old 3..183 -> new 1..181)
and rewrite control-reserva-exaver2.md without missing old retos 1 and 2.

Outputs to /tmp/exaver_normalized:
  - reserva-exaver2-reto-001.json .. reserva-exaver2-reto-067.json (67 JSON)
  - reserva-exaver2-reto-068.md   .. reserva-exaver2-reto-181.md   (114 MD)
  - control-reserva-exaver2.md
"""
import json
import re
import shutil
import sys
from pathlib import Path

RAW_DIR = Path("/tmp/exaver_raw")
OUT_DIR = Path("/tmp/exaver_normalized")


def shift_presentation_html(html: str, old_id: int, new_id: int) -> str:
    html = re.sub(rf"\bexaver-mc{old_id}\b", f"exaver-mc{new_id}", html)
    html = re.sub(rf"\breto {old_id} EXAVER 2\b", f"reto {new_id} EXAVER 2", html)
    return html


def normalize_json_files(keys_by_new_id: dict) -> int:
    count = 0
    for old_id in range(3, 70):
        new_id = old_id - 2
        src = RAW_DIR / f"reserva-exaver2-reto-{old_id:03d}.json"
        if not src.exists():
            raise FileNotFoundError(f"Missing raw JSON: {src}")
        data = json.loads(src.read_text(encoding="utf-8"))
        assert int(data["id"]) == old_id, f"ID mismatch in {src.name}: {data.get('id')}"
        data["id"] = new_id

        # Remove dangling note referencing deleted old reto 1 in new reto 2 (old 4) Q25
        if new_id == 2:
            replaced = False
            for q in data.get("questions", []):
                if q.get("number") == 25:
                    for i, exp in enumerate(q.get("explanations", [])):
                        target = "Succeed in + ing encaja con in directing. Repaso diferido del reto 1."
                        if target in exp:
                            q["explanations"][i] = exp.replace(
                                target,
                                "Succeed in + ing encaja con in directing.",
                            )
                            replaced = True
            if not replaced:
                print("WARN: expected reto 1 reference not found in new reto 2 Q25", file=sys.stderr)

        if "presentation_html" in data and isinstance(data["presentation_html"], str):
            data["presentation_html"] = shift_presentation_html(data["presentation_html"], old_id, new_id)

        sorted_qs = sorted(data["questions"], key=lambda x: int(x["number"]))
        keys_by_new_id[new_id] = [q["key"].strip().upper() for q in sorted_qs]

        dst = OUT_DIR / f"reserva-exaver2-reto-{new_id:03d}.json"
        dst.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        count += 1
    return count


def normalize_md_files() -> int:
    count = 0
    for old_id in range(70, 184):
        new_id = old_id - 2
        src = RAW_DIR / f"reserva-exaver2-reto-{old_id:03d}.md"
        if not src.exists():
            raise FileNotFoundError(f"Missing raw MD: {src}")
        text = src.read_text(encoding="utf-8")

        h1_pat = rf"^(#\s+Reto\s+){old_id}(\s*·)"
        text, n_h1 = re.subn(h1_pat, rf"\g<1>{new_id}\g<2>", text, count=1, flags=re.MULTILINE)
        if n_h1 != 1:
            raise ValueError(f"Could not update H1 heading in {src.name} (matches={n_h1})")

        text = shift_presentation_html(text, old_id, new_id)

        # Shift cross-reference in old reto 98 (new reto 96)
        if old_id == 98:
            if "desde el reto 10." in text:
                text = text.replace("desde el reto 10.", "desde el reto 8.")
            else:
                print("WARN: expected 'desde el reto 10.' not found in reto-098.md", file=sys.stderr)

        dst = OUT_DIR / f"reserva-exaver2-reto-{new_id:03d}.md"
        dst.write_text(text, encoding="utf-8")
        count += 1
    return count


def normalize_control_md(keys_by_new_id: dict) -> list:
    src = RAW_DIR / "control-reserva-exaver2.md"
    raw = src.read_text(encoding="utf-8")
    m = re.search(
        r"<!-- Recuperación persistente y versiones actuales:\s*(\[.*\])\s*-->",
        raw,
        flags=re.DOTALL,
    )
    if not m:
        raise ValueError("Could not locate persistent recovery JSON comment in control-reserva-exaver2.md")
    arr = json.loads(m.group(1))
    assert len(arr) == 181, f"Expected 181 entries in recovery JSON, got {len(arr)}"

    new_entries = []
    for entry in arr:
        old_id = int(entry["reto"])
        new_id = old_id - 2
        ext = "json" if new_id <= 67 else "md"
        e = dict(entry)
        e["reto"] = new_id
        e["archivo"] = f"reserva-exaver2-reto-{new_id:03d}.{ext}"

        if new_id == 1:
            # Old reto 3 was delivered with no answers: reset cleanly to pending
            e["estado"] = "pendiente"
            e.pop("resultado", None)
        elif new_id == 2:
            # Old reto 4 was 8/8 without a respuestas array: populate directly from reto-002.json keys
            res = dict(e.get("resultado") or {})
            res["aciertos"] = 8
            res["total"] = 8
            if "respuestas" not in res or not res["respuestas"]:
                res["respuestas"] = keys_by_new_id[2]
            res["errores"] = []
            e["resultado"] = res
            e["estado"] = "corregido"

        new_entries.append(e)

    new_entries.sort(key=lambda x: x["reto"])
    assert [e["reto"] for e in new_entries] == list(range(1, 182))

    # Build concise status summaries from actual entries
    by_id = {e["reto"]: e for e in new_entries}
    status_parts = ["Reto 1 pendiente"]
    for cid in range(2, 17):
        res = by_id[cid]["resultado"]
        status_parts.append(f"reto {cid} corregido: **{res['aciertos']}/{res['total']}**")
    status_summary = "; ".join(status_parts) + "; los retos 17–181 siguen pendientes."

    # Build Markdown table 1..181
    table_rows = ["| Reto | Estado | Archivo para recuperar |", "|---|---|---|"]
    for e in new_entries:
        cid = e["reto"]
        if e["estado"] == "corregido":
            res = e["resultado"]
            state_txt = f"Corregido: {res['aciertos']}/{res['total']}"
        else:
            state_txt = "Guardado, pendiente"
        table_rows.append(f"| {cid} | {state_txt} | {e['archivo']} |")

    # Transform original prose section cleanly (lines 193..307)
    prose_start = raw.find("# Reserva EXAVER 2: protocolo de entrega")
    comment_start = raw.find("<!-- Recuperación persistente y versiones actuales:")
    prose = raw[prose_start:comment_start].strip()

    # Replace specific paragraphs referencing deleted old 1 & 2 and shift remaining numbers by -2
    prose = prose.replace(
        "El siguiente pendiente es el reto 19. Retos 1 y 2 ya corregidos (5/8 y 6/8); retos 4–11 corregidos (8/8, 5/8, 4/8, 6/8, 6/8, 7/8, 6/8 y 7/8). Retos 12–18 corregidos (7/8, 8/8, 8/8, 6/8, 7/8, 5/8 y 7/8). Reto 3 mostrado, sin respuestas.",
        "El siguiente pendiente es el reto 1 (y después continúa en el reto 17). Retos 2–9 corregidos (8/8, 5/8, 4/8, 6/8, 6/8, 7/8, 6/8 y 7/8). Retos 10–16 corregidos (7/8, 8/8, 8/8, 6/8, 7/8, 5/8 y 7/8). Reto 1 pendiente.",
    )
    prose = prose.replace(
        "en JSON hasta el 69 y en Markdown desde el 70",
        "en JSON hasta el 67 y en Markdown desde el 68",
    )
    # Remove line referencing missing old retos 1 and 2
    prose = re.sub(r"\n?Historial reciente: reto 1 errores[^\n]*\n", "\n", prose)

    # Shift "reto N" inside result summaries (old 18..4 -> new 16..2)
    def shift_result_line(line: str) -> str:
        def repl(match):
            prefix, num_s = match.group(1), match.group(2)
            num = int(num_s)
            if 3 <= num <= 183:
                return f"{prefix}{num - 2}"
            return match.group(0)

        return re.sub(r"(\breto\s+)(\d+)\b", repl, line, flags=re.IGNORECASE)

    out_lines = []
    in_quality_section = False
    for line in prose.splitlines():
        if line.startswith("## Revisión de calidad"):
            in_quality_section = True
            out_lines.append(line)
            continue
        if line.startswith("## Punto de recuperación histórico"):
            in_quality_section = False
            out_lines.append("## Punto de recuperación histórico (retos 46–67)")
            continue
        if line.startswith("## Punto de recuperación vigente"):
            in_quality_section = False
            out_lines.append(line)
            continue

        if in_quality_section:
            line = re.sub(r"del 17 al 126", "del 15 al 124", line)
            line = re.sub(
                r"^(-\s+Reto\s+)(\d+)(\.)",
                lambda mm: f"{mm.group(1)}{int(mm.group(2)) - 2}{mm.group(3)}",
                line,
            )
            out_lines.append(line)
        elif re.match(r"^(Último resultado confirmado:|Resultado anterior:|En el reto 4 \(8/8\))", line):
            out_lines.append(shift_result_line(line))
        elif "retos48–69" in line or "del3al69" in line or "es70" in line or "siendo3" in line:
            line = (
                line.replace("retos48–69", "retos 46–67")
                .replace("del3al69", "del 1 al 67")
                .replace("es70", "es 68")
                .replace("siendo3", "siendo 1")
            )
            out_lines.append(line)
        elif "Último reto guardado y registrado: 183." in line:
            out_lines.append(
                "Último reto guardado y registrado: 181. Próximo para crear: 182. Los retos 68–181 están en Markdown. Consultar el encabezado vigente para el próximo ejercicio que se entrega."
            )
        else:
            out_lines.append(line)

    prose_clean = "\n".join(out_lines).strip()
    comment_json = json.dumps(new_entries, ensure_ascii=False, separators=(",", ":"))

    header = "\n".join([
        "# Reserva EXAVER 2 — control sin soluciones",
        "",
        "**181 retos guardados, del 1 al 181. 1448 preguntas, 4344 explicaciones de opciones y 724 párrafos traducidos.**",
        "",
        f"Próximo reto por entregar: **1** (después continúa en el **17**). {status_summary} Este índice no contiene textos, opciones ni claves.",
        "",
        "Cada reto incluye fuentes consultadas, artículo original, 8 huecos 23–30, tres opciones A/B/C, clave, razones de todas las opciones, traducción por párrafos y versión rellenable preparada. Son prácticas originales, no exámenes oficiales.",
        "",
        "\n".join(table_rows),
        "",
        prose_clean,
        "",
        f"<!-- Recuperación persistente y versiones actuales: {comment_json} -->",
        "",
    ])

    dst = OUT_DIR / "control-reserva-exaver2.md"
    dst.write_text(header, encoding="utf-8")
    return new_entries


def main():
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    keys_by_new_id = {}
    n_json = normalize_json_files(keys_by_new_id)
    n_md = normalize_md_files()
    entries = normalize_control_md(keys_by_new_id)

    all_files = sorted(p.name for p in OUT_DIR.iterdir())
    assert len(all_files) == 182, f"Expected 182 files (181 challenges + control), got {len(all_files)}"
    assert n_json == 67 and n_md == 114
    completed = [e for e in entries if e["estado"] == "corregido"]
    assert [e["reto"] for e in completed] == list(range(2, 17))

    print(f"Normalized {n_json} JSON (001..067), {n_md} MD (068..181), total={n_json+n_md}")
    print(f"Control entries: {len(entries)} | Completed with constancia: {len(completed)} (retos 2..16)")
    print(f"Reto 1 estado: {entries[0]['estado']}")
    print(f"Reto 2 resultado: {entries[1]['resultado']}")
    print(f"Reto 12 resultado: {entries[11]['resultado']}")
    print("Output directory ready:", OUT_DIR)


if __name__ == "__main__":
    main()
