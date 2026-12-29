# Guía de enriquecimiento de distractores (`usage`) — Fase 2 (Gemini Helium)

Esta guía define el flujo exacto para completar el campo `"usage"` en los **179 retos restantes** (`1`, `3–67`, `69–181`). Los retos piloto **2** (JSON) y **68** (MD) ya están completos y validados como referencia de calidad y formato.

---

## 1. Esquema JSON exacto

Dentro de cada objeto `question` (huecos `23–30`) en `public/data/challenges/reto-NNN.json`, el campo `"usage"` es una lista de longitud **3** alineada 1 a 1 con `options` (`[A, B, C]`):

- **Opción correcta (`letter === q.key`):** SIEMPRE `null`.
- **Opción incorrecta (distractor):**
  - `null` cuando es una forma inválida en inglés o una incompatibilidad gramatical pura sin construcción propia útil que enseñar (ej.: `to` en *prevent ships to hitting*, `have transporting` tras `could`).
  - Objeto con **exactamente** estas 3 llaves no vacías:
    ```json
    {
      "pattern": "protect + objeto + against + sustantivo / -ing",
      "example_en": "Heavy walls protect the harbour against strong waves.",
      "example_es": "Los muros gruesos protegen el puerto contra las olas fuertes."
    }
    ```

### Reglas de calidad y validación
- **NO modifiques ningún campo existente** (`title`, `paragraphs`, `translations`, `completed_paragraphs`, `options`, `key`, `focus`, `phrase_es`, `explanations`, `sentences`, `sources`). `apply_usage_batch.py` garantiza que solo se escribe `question["usage"]`.
- `pattern`: fórmula breve en español/inglés con estructura real y natural (sin `**` ni `##`).
- `example_en`: oración natural de nivel B1/B2 donde el distractor **sí es correcto**; debe terminar en `.`, `?`, `!`, `»` o `"`.
- `example_es`: traducción fiel y natural al español; debe terminar en `.`, `?`, `!`, `»` o `"`.
- No uses comillas/markdown innecesarios ni inventes usos forzados: si un distractor es solo agramatical (como *hasn't mean* → bueno, *hasn't* sí tiene uso con participio; en cambio *have transporting* o *apart of* → `null`), pon `null` o enseña el uso legítimo real de la palabra/forma.
- Referencias ya cargadas: revisa `public/data/challenges/reto-002.json` y `public/data/challenges/reto-068.json`.

---

## 2. Ciclo de trabajo por lotes (recomendado: 12–15 retos por lote)

Desde `/home/antigravity/exaver2-app`:

1. **Exportar contexto compacto de un lote pendiente** (~12 KB por 15 retos):
   ```bash
   python3 scripts/export_batch_prompts.py 1 15 --pending-only
   ```
   *(Omite párrafos y traducciones completas para ahorrar tokens.)*

2. **Generar el archivo de lote** en `/tmp/usage_batch_<inicio>_<fin>.json` con esta estructura:
   ```json
   {
     "1": {
       "23": [null, {"pattern": "...", "example_en": "...", "example_es": "..."}, null],
       "24": [...],
       "25": [...],
       "26": [...],
       "27": [...],
       "28": [...],
       "29": [...],
       "30": [...]
     }
   }
   ```

3. **Validar y aplicar el lote (actualiza `reto-NNN.json` y reconstruye `challenges.json`):**
   ```bash
   python3 scripts/apply_usage_batch.py /tmp/usage_batch_<inicio>_<fin>.json
   ```
   Si algún reto tiene un error de esquema (longitud ≠ 3, clave correcta ≠ `null`, llave faltante, falta de puntuación final o markdown `**`/`##`), el script aborta sin escribir ningún archivo.

4. **Repetir** hasta cubrir `1–181` (sugerencia: `1–15`, `16–30`, `31–45`, `46–60`, `61–75`, `76–90`, `91–105`, `106–120`, `121–135`, `136–150`, `151–165`, `166–181`).

5. **Validación final obligatoria:**
   ```bash
   python3 scripts/validate_usage.py --strict-all
   ```
   Debe imprimir `Enriched challenges: 181/181` y `VALIDATION PASSED!`.

---

## 3. Compilación y despliegue en GitHub Pages

```bash
npm run build
git add public/data/challenges public/data/challenges.json
git commit -m "feat: enrich all 181 challenges with distractor usage examples"
git push origin main
```

Publicar `dist/` en `gh-pages` (con `.nojekyll`):
```bash
rm -rf /tmp/gh-pages-deploy
cp -r dist /tmp/gh-pages-deploy
touch /tmp/gh-pages-deploy/.nojekyll
git -C /tmp/gh-pages-deploy init -b gh-pages
git -C /tmp/gh-pages-deploy config user.name "BrayanCrV"
git -C /tmp/gh-pages-deploy config user.email "86946794+BrayanCrV@users.noreply.github.com"
git -C /tmp/gh-pages-deploy add -A
git -C /tmp/gh-pages-deploy commit -m "deploy: all 181 challenges with distractor usage examples"
git -C /tmp/gh-pages-deploy remote add origin https://github.com/BrayanCrV/exaver2-practice.git
git -C /tmp/gh-pages-deploy push -f origin gh-pages
```

> **Importante:** No ejecutes `gh auth setup-git` (rompe el helper de credenciales en Remote Agents). Si `git push` fallara por credenciales, ejecuta solo `gh auth status` para reparar `~/.gitconfig` y vuelve a intentar `git push`.
> Comprueba después con `gh api repos/BrayanCrV/exaver2-practice/pages/builds --jq '.[0]'` que el último despliegue quedó en `"status": "built"`.
