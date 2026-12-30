# EXAVER 2 · Paper One, Part 5 (Práctica Mobile-First)

Aplicación web mobile-first para practicar los **181 retos numerados del 1 al 181** de EXAVER 2 (Paper One, Part 5: 8 huecos 23–30 con opciones A, B y C).

## Qué incluye

- **181 retos unificados y normalizados (1–181):**
  - 1,448 preguntas (23–30)
  - 4,344 explicaciones (una por cada opción A/B/C)
  - Cajones desplegables de ejemplos de uso (`usage`) en los 181 retos
  - 724 párrafos traducidos al español
- **Cero datos precargados:** tanto en modo **Local** como en cualquier cuenta nueva, el progreso comienza limpio en **0 de 181**.
- **Práctica sin spoilers:** inserción automática en vivo al tocar A/B/C, contador `X de 8 respondidas`, botón `Copiar respuestas` en texto plano y `Calificar respuestas`.
- **Feedback detallado:** anillo de puntuación `/8` y `%`, tira 23–30 interactiva, aciertos plegados y errores abiertos por defecto con todas las explicaciones, más artículo resuelto con traducción párrafo a párrafo (`EN + ES` / `Inglés` / `Español`).
- **Cuentas seguras y sincronización en la nube:**
  - **Firebase Authentication** con **Correo y contraseña** (registro, inicio de sesión y recuperación por correo con `sendPasswordResetEmail`) y **Google Sign-In**.
  - **Cloud Firestore** optimizado a **1 solo documento por usuario** (`users/{uid}` con `{ schemaVersion: 3, updatedAt, progress }`) y reglas estrictas en `firestore.rules` (solo propietario autenticado).
  - **Aislamiento estricto de sesiones** entre invitado local y cada cuenta autenticada. Si tienes progreso local al iniciar sesión, la app te pregunta si deseas combinarlo o mantenerlo separado.
- **Exportar e Importar respaldos JSON:** disponible en modo Local y con sesión iniciada, con validación estricta (límite de 512 KB, prevención de prototype pollution, claves permitidas, IDs 1–181, puntajes 0–8 y respuestas 23–30 en `A`/`B`/`C`).

## Despliegue

### Frontend (GitHub Pages)
Publicada desde la rama `gh-pages`: https://brayancrv.github.io/exaver2-practice/

### Backend (Firebase / Google Cloud Starter Tier)
- `firebase-applet-config.json`: configuración pública del Web App de Firebase y `firestoreDatabaseId`.
- `firebase-blueprint.json`: definición del modelo de datos `users/{uid}` (`schemaVersion: 3`).
- `firestore.rules`: reglas de seguridad estrictas por propietario (`request.auth.uid == userId`).

## Desarrollo local

```bash
npm install
npm run dev      # desarrollo
npm run build    # build de producción en dist/
```
