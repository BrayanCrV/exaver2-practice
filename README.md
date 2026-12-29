# EXAVER 2 · Paper One, Part 5 (Práctica Mobile-First)

Aplicación web mobile-first para practicar los **181 retos (3 al 183)** de EXAVER 2 (Paper One, Part 5: 8 huecos 23–30 con opciones A, B y C) generada en modo **solo lectura** desde la carpeta `Exaver` de Google Drive.

## Qué incluye

- **181 retos unificados** (`67` desde `.json` retos 3–69 y `114` desde `.md` retos 70–183)
  - 1,448 preguntas (23–30)
  - 4,344 explicaciones (una por cada opción A/B/C)
  - 724 párrafos traducidos al español
  - Oraciones completas `«...»` con cada opción insertada en los retos `.md` (70–183)
- **Historial inicial** cargado desde `control-reserva-exaver2.md`: retos **4–18** completados con sus puntajes exactos, reto **3** como entregado sin respuestas y reto **19** marcado como siguiente pendiente.
- **Práctica sin spoilers**: inserción automática en vivo al tocar A/B/C, contador `X de 8 respondidas`, botón `Copiar respuestas` en texto plano y `Calificar respuestas`.
- **Feedback detallado**: anillo de puntuación `/8` y `%`, tira 23–30 interactiva, aciertos plegados y errores abiertos por defecto con todas las explicaciones, más artículo resuelto con traducción párrafo a párrafo (`EN + ES` / `Inglés` / `Español`).
- **Progreso y sincronización**: `localStorage` offline-first + respaldo/importación JSON + soporte integrado para **Google Sign-In + Cloud Firestore** (activable al definir las variables `VITE_FIREBASE_*` o `window.__FIREBASE_CONFIG__`).

## Opciones de despliegue gratuito (sin tarjeta)

### 1. Google Cloud: Antigravity Apps (`.cloud.run`)
El proyecto incluye `Dockerfile` (nginx en puerto `8080`) y `firestore.rules`.
1. Abre el panel **Apps** en Antigravity (o ejecuta en un chat de Remote Agents) y conecta **Google Cloud: Antigravity Apps** con tu cuenta personal (requiere Google AI Pro/Ultra y elegibilidad en Starter Tier sin historial previo de facturación pagada).
2. Si tu cuenta es elegible para **Starter Tier** (hasta 10 apps gratuitas sin tarjeta), pide desplegar `/home/antigravity/exaver2-app` en Cloud Run con Firebase Auth (Google Sign-In) y Cloud Firestore.
3. Si pide tarjeta o facturación, **no la actives** y usa Firebase Hosting o GitHub Pages abajo.

### 2. Firebase Hosting (Plan Spark gratuito, sin tarjeta)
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

### 3. GitHub Pages (gratis)
El workflow `.github/workflows/deploy-pages.yml` ya está listo.
*(Nota: en cuentas gratuitas de GitHub, GitHub Pages publica el repositorio de forma **pública**.)*
```bash
git remote add origin https://github.com/<tu-usuario>/<tu-repo>.git
git push -u origin main
```
Después activa **Settings → Pages → Source: GitHub Actions**.

## Desarrollo local

```bash
npm install
npm run dev      # desarrollo
npm run build    # build de producción en dist/
```
