# EXAVER 2 · Paper One, Part 5 (Práctica Mobile-First)

Aplicación web mobile-first para practicar los **181 retos numerados del 1 al 181** de EXAVER 2 (Paper One, Part 5: 8 huecos 23–30 con opciones A, B y C), normalizados desde la carpeta `Exaver` de Google Drive.

## Qué incluye

- **181 retos unificados y normalizados (1–181):** (`67` desde `.json` retos `1–67` y `114` desde `.md` retos `68–181`; los antiguos retos 1 y 2 que no tenían archivo se eliminaron y toda la colección se recorrió de `3–183` a `1–181`).
  - 1,448 preguntas (23–30)
  - 4,344 explicaciones (una por cada opción A/B/C)
  - 724 párrafos traducidos al español
  - Oraciones completas `«...»` con cada opción insertada en los retos `.md` (`68–181`)
- **Constancia inicial conservada** desde `control-reserva-exaver2.md`: retos **2–16** ya completados con sus puntajes exactos, fechas reales y respuestas guardadas (empezando en el reto **1** y continuando en el **17**). En la pestaña **Pendientes** aparece un acceso directo entre el reto 1 y el 17 hacia los retos 2–16 ya completados.
- **Práctica sin spoilers**: inserción automática en vivo al tocar A/B/C, contador `X de 8 respondidas`, botón `Copiar respuestas` en texto plano y `Calificar respuestas`.
- **Feedback detallado**: anillo de puntuación `/8` y `%`, tira 23–30 interactiva, aciertos plegados y errores abiertos por defecto con todas las explicaciones, más artículo resuelto con traducción párrafo a párrafo (`EN + ES` / `Inglés` / `Español`).
- **Progreso y sincronización**: `localStorage` (`v2`, offline-first) + exportar/importar respaldo JSON + botón para restablecer a la constancia inicial (retos 2–16) + soporte integrado para **Google Sign-In + Cloud Firestore** (activable al definir las variables `VITE_FIREBASE_*` o `window.__FIREBASE_CONFIG__`).

## Opciones de despliegue gratuito (sin tarjeta)

### 1. GitHub Pages (activa)
Publicada desde la rama `gh-pages`: https://brayancrv.github.io/exaver2-practice/

### 2. Google Cloud: Antigravity Apps (`.cloud.run`)
El proyecto incluye `Dockerfile` (nginx en puerto `8080`) y `firestore.rules`.
1. Abre una **nueva conversación en modo Remote** dentro del proyecto **EXAVER 2 Practice** y conecta **Google Cloud: Antigravity Apps** con tu cuenta personal (Google AI Pro o Ultra).
2. Pide desplegar `BrayanCrV/exaver2-practice` en Cloud Run con Firebase Auth (Google Sign-In) y Cloud Firestore.

### 3. Firebase Hosting (Plan Spark gratuito, sin tarjeta)
```bash
npm install -g firebase-tools
firebase login
firebase init # selecciona Hosting (carpeta: dist) y Firestore (reglas: firestore.rules)
npm run build
firebase deploy
```
Para activar Google Sign-In y Cloud Firestore en el frontend, define en `.env.local`:
```env
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_STORAGE_BUCKET=...
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
```

## Desarrollo local

```bash
npm install
npm run dev      # desarrollo
npm run build    # build de producción en dist/
```
