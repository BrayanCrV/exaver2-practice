import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';

const GUEST_STORAGE_KEY = 'exaver2_guest_progress_v3';
const GUEST_DRAFT_PREFIX = 'exaver2_guest_draft_v3_';
const USER_STORAGE_PREFIX = 'exaver2_user_progress_v3_';
const USER_DRAFT_PREFIX = 'exaver2_user_draft_v3_';

const MAX_BACKUP_BYTES = 512 * 1024; // 512 KB
const MAX_CHALLENGE_ID = 181;
const MIN_CHALLENGE_ID = 1;
const TOTAL_GAPS = 8;
const MAX_EPOCH_MS = 9999999999999;

const ALLOWED_ROOT_KEYS = new Set(['schemaVersion', 'version', 'exportedAt', 'progress']);
const ALLOWED_RECORD_KEYS = new Set([
  'id',
  'status',
  'score',
  'total',
  'errorsCount',
  'answers',
  'acceptedAlternatives',
  'completedAt',
  'updatedAt',
  'attempts',
  'fromInitialHistory',
]);
const ALLOWED_GAP_KEYS = new Set(['23', '24', '25', '26', '27', '28', '29', '30']);
const ALLOWED_LETTERS = new Set(['A', 'B', 'C']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

/**
 * Progress document shape in Firestore (`users/{uid}`):
 * {
 *   schemaVersion: 3,
 *   updatedAt: number, // epoch ms
 *   progress: {
 *     [challengeId: "1".."181"]: {
 *       id: number,
 *       status: 'completed',
 *       score: number,        // 0..8
 *       total: 8,
 *       errorsCount: number,  // 8 - score
 *       answers: { "23": "A", ... },
 *       acceptedAlternatives?: { [gapNumber: string]: "A"|"B"|"C" },
 *       completedAt: string | null,
 *       updatedAt: number,    // epoch ms
 *       attempts: number,
 *       fromInitialHistory: false
 *     }
 *   }
 * }
 */

let firebaseCtx = null;
let currentUser = null;
let lastSignedInUid = null;
let progressMap = {};
let syncStatus = 'local'; // 'local' | 'syncing' | 'synced' | 'error'
let syncError = null;
let pendingGuestMerge = null; // { count, guestProgress } | null
let authReadyResolve = null;
const listeners = new Set();

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedOwnKeys(obj, allowedSet) {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k) || !allowedSet.has(k)) {
      return { ok: false, key: k };
    }
  }
  return { ok: true, keys };
}

function cleanupLegacyStorage() {
  try {
    const exactRemove = [
      'exaver2_progress_v1',
      'exaver2_progress_v2',
      'exaver2_history_seeded_v1',
      'exaver2_history_seeded_v2',
    ];
    for (const k of exactRemove) {
      localStorage.removeItem(k);
    }
    const prefixRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('exaver2_draft_')) {
        prefixRemove.push(k);
      }
    }
    for (const k of prefixRemove) {
      localStorage.removeItem(k);
    }
  } catch {}
}

function getActiveStorageKey(uid = currentUser?.uid || null) {
  return uid ? `${USER_STORAGE_PREFIX}${uid}` : GUEST_STORAGE_KEY;
}

function getActiveDraftPrefix(uid = currentUser?.uid || null) {
  return uid ? `${USER_DRAFT_PREFIX}${uid}_` : GUEST_DRAFT_PREFIX;
}

function clearStorageByPrefix(prefix) {
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {}
}

function clearUserLocalCache(uid) {
  if (!uid) return;
  try {
    localStorage.removeItem(`${USER_STORAGE_PREFIX}${uid}`);
    clearStorageByPrefix(`${USER_DRAFT_PREFIX}${uid}_`);
  } catch {}
}

function clearGuestStorage() {
  try {
    localStorage.removeItem(GUEST_STORAGE_KEY);
    clearStorageByPrefix(GUEST_DRAFT_PREFIX);
  } catch {}
}

function readProgressForKey(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw, (k, v) => {
      if (FORBIDDEN_KEYS.has(k)) throw new Error('Clave prohibida en almacenamiento local.');
      return v;
    });
    if (!isPlainObject(parsed)) return {};
    const sanitized = {};
    for (const [idStr, rec] of Object.entries(parsed)) {
      const clean = sanitizeRecord(idStr, rec, { strict: false });
      if (clean) sanitized[idStr] = clean;
    }
    return sanitized;
  } catch {
    return {};
  }
}

function writeActiveProgress(map) {
  try {
    localStorage.setItem(getActiveStorageKey(), JSON.stringify(map));
  } catch (e) {
    console.warn('Could not write localStorage:', e);
  }
}

function notify() {
  const snapshot = {
    user: currentUser,
    progress: progressMap,
    firebaseReady: Boolean(firebaseCtx),
    firebaseConfigured: isFirebaseConfigured,
    syncStatus,
    syncError,
    pendingGuestMerge: pendingGuestMerge
      ? { count: pendingGuestMerge.count }
      : null,
  };
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch (e) {
      console.error('Storage listener error:', e);
    }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getUser() {
  return currentUser;
}

export function getProgressMap() {
  return progressMap;
}

export function getRecord(id) {
  return progressMap[String(id)] || null;
}

export function getSyncState() {
  return {
    firebaseReady: Boolean(firebaseCtx),
    firebaseConfigured: isFirebaseConfigured,
    syncStatus,
    syncError,
    pendingGuestMerge: pendingGuestMerge ? { count: pendingGuestMerge.count } : null,
  };
}

export function saveDraftAnswers(challengeId, answers) {
  try {
    const clean = {};
    if (isPlainObject(answers)) {
      for (const [k, v] of Object.entries(answers)) {
        if (ALLOWED_GAP_KEYS.has(k) && ALLOWED_LETTERS.has(v)) {
          clean[k] = v;
        }
      }
    }
    localStorage.setItem(`${getActiveDraftPrefix()}${challengeId}`, JSON.stringify(clean));
  } catch {}
}

export function loadDraftAnswers(challengeId) {
  try {
    const raw = localStorage.getItem(`${getActiveDraftPrefix()}${challengeId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return {};
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (ALLOWED_GAP_KEYS.has(k) && ALLOWED_LETTERS.has(v)) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function clearDraftAnswers(challengeId) {
  try {
    localStorage.removeItem(`${getActiveDraftPrefix()}${challengeId}`);
  } catch {}
}

function sanitizeLetterMap(obj, { strict, fieldName, idStr }) {
  if (!isPlainObject(obj)) {
    if (strict) throw new Error(`Reto ${idStr}: "${fieldName}" debe ser un objeto válido.`);
    return null;
  }
  const clean = {};
  for (const [gapKey, val] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(gapKey) || !ALLOWED_GAP_KEYS.has(gapKey)) {
      if (strict) {
        throw new Error(`Reto ${idStr}: clave de hueco inválida "${gapKey}" en "${fieldName}".`);
      }
      continue;
    }
    if (typeof val !== 'string' || !ALLOWED_LETTERS.has(val)) {
      if (strict) {
        throw new Error(`Reto ${idStr}: respuesta inválida en hueco ${gapKey} (solo A, B o C).`);
      }
      continue;
    }
    clean[gapKey] = val;
  }
  return clean;
}

function sanitizeRecord(idStr, rec, { strict = true } = {}) {
  if (!/^[1-9]\d{0,2}$/.test(idStr)) {
    if (strict) throw new Error(`ID de reto inválido: "${idStr}".`);
    return null;
  }
  const idNum = Number(idStr);
  if (!Number.isInteger(idNum) || idNum < MIN_CHALLENGE_ID || idNum > MAX_CHALLENGE_ID) {
    if (strict) throw new Error(`ID de reto fuera de rango (1–181): ${idStr}.`);
    return null;
  }
  if (!isPlainObject(rec)) {
    if (strict) throw new Error(`Reto ${idStr}: el registro debe ser un objeto.`);
    return null;
  }
  const keyCheck = hasOnlyAllowedOwnKeys(rec, ALLOWED_RECORD_KEYS);
  if (!keyCheck.ok) {
    if (strict) throw new Error(`Reto ${idStr}: clave no permitida "${keyCheck.key}".`);
    return null;
  }
  if (!Number.isInteger(rec.id) || rec.id !== idNum) {
    if (strict) throw new Error(`Reto ${idStr}: el campo "id" no coincide con la clave.`);
    return null;
  }
  if (rec.status !== 'completed') {
    if (strict) throw new Error(`Reto ${idStr}: "status" debe ser "completed".`);
    return null;
  }
  if (rec.total !== undefined && rec.total !== TOTAL_GAPS) {
    if (strict) throw new Error(`Reto ${idStr}: "total" debe ser 8.`);
    return null;
  }
  if (!Number.isInteger(rec.score) || rec.score < 0 || rec.score > TOTAL_GAPS) {
    if (strict) throw new Error(`Reto ${idStr}: "score" debe ser un entero entre 0 y 8.`);
    return null;
  }
  const expectedErrors = TOTAL_GAPS - rec.score;
  if (rec.errorsCount !== undefined) {
    if (!Number.isInteger(rec.errorsCount) || rec.errorsCount !== expectedErrors) {
      if (strict) throw new Error(`Reto ${idStr}: "errorsCount" no coincide con 8 - score.`);
      return null;
    }
  }

  const answers = sanitizeLetterMap(rec.answers, { strict, fieldName: 'answers', idStr });
  if (!answers) return null;

  let acceptedAlternatives;
  if (rec.acceptedAlternatives !== undefined && rec.acceptedAlternatives !== null) {
    const cleanAlt = sanitizeLetterMap(rec.acceptedAlternatives, {
      strict,
      fieldName: 'acceptedAlternatives',
      idStr,
    });
    if (cleanAlt && Object.keys(cleanAlt).length > 0) {
      acceptedAlternatives = cleanAlt;
    } else if (strict && !cleanAlt) {
      throw new Error(`Reto ${idStr}: "acceptedAlternatives" es inválido.`);
    }
  }

  let completedAt = null;
  if (rec.completedAt !== undefined && rec.completedAt !== null) {
    if (typeof rec.completedAt !== 'string' || rec.completedAt.length > 40) {
      if (strict) throw new Error(`Reto ${idStr}: "completedAt" es inválido.`);
      return null;
    }
    const parsedTime = Date.parse(rec.completedAt);
    if (Number.isNaN(parsedTime)) {
      if (strict) throw new Error(`Reto ${idStr}: "completedAt" no es una fecha ISO válida.`);
      return null;
    }
    completedAt = rec.completedAt;
  }

  let updatedAt;
  if (rec.updatedAt === undefined) {
    if (strict) throw new Error(`Reto ${idStr}: falta el campo "updatedAt".`);
    updatedAt = completedAt ? Date.parse(completedAt) : Date.now();
  } else {
    if (!Number.isInteger(rec.updatedAt) || rec.updatedAt < 0 || rec.updatedAt > MAX_EPOCH_MS) {
      if (strict) throw new Error(`Reto ${idStr}: "updatedAt" debe ser un entero en milisegundos.`);
      return null;
    }
    updatedAt = rec.updatedAt <= 1 ? (completedAt ? Date.parse(completedAt) : Date.now()) : rec.updatedAt;
  }

  let attempts = 1;
  if (rec.attempts !== undefined) {
    if (!Number.isInteger(rec.attempts) || rec.attempts < 1 || rec.attempts > 10000) {
      if (strict) throw new Error(`Reto ${idStr}: "attempts" debe ser un entero entre 1 y 10000.`);
      return null;
    }
    attempts = rec.attempts;
  }

  const clean = {
    id: idNum,
    status: 'completed',
    score: rec.score,
    total: TOTAL_GAPS,
    errorsCount: expectedErrors,
    answers,
    completedAt,
    updatedAt,
    attempts,
    fromInitialHistory: false,
  };
  if (acceptedAlternatives) {
    clean.acceptedAlternatives = acceptedAlternatives;
  }
  return clean;
}

/**
 * Strictly validates and sanitizes an imported backup JSON string.
 * Prevents prototype pollution, enforces max size, whitelisted keys,
 * challenge ID range (1..181), score range (0..8), and gap answers (23..30 => A/B/C).
 */
export function validateAndSanitizeBackup(rawText) {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('El archivo de respaldo está vacío.');
  }
  const byteLength = new TextEncoder().encode(rawText).length;
  if (byteLength > MAX_BACKUP_BYTES) {
    throw new Error('El archivo excede el tamaño máximo permitido (512 KB).');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Clave no permitida detectada: "${key}".`);
      }
      return value;
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Clave no permitida')) {
      throw err;
    }
    throw new Error('El archivo no es un JSON válido.');
  }

  if (!isPlainObject(parsed)) {
    throw new Error('El archivo de respaldo debe contener un objeto JSON.');
  }

  const rootCheck = hasOnlyAllowedOwnKeys(parsed, ALLOWED_ROOT_KEYS);
  if (!rootCheck.ok) {
    throw new Error(`Clave raíz no permitida: "${rootCheck.key}".`);
  }

  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 2 && parsed.schemaVersion !== 3) {
    throw new Error('Versión de respaldo no compatible.');
  }
  if (parsed.version !== undefined && parsed.version !== 2 && parsed.version !== 3) {
    throw new Error('Versión de respaldo no compatible.');
  }
  if (parsed.exportedAt !== undefined) {
    if (typeof parsed.exportedAt !== 'string' || parsed.exportedAt.length > 40 || Number.isNaN(Date.parse(parsed.exportedAt))) {
      throw new Error('La fecha "exportedAt" del respaldo es inválida.');
    }
  }

  const incoming = parsed.progress;
  if (!isPlainObject(incoming)) {
    throw new Error('El respaldo debe incluir un objeto "progress".');
  }

  const entryKeys = Object.keys(incoming);
  if (entryKeys.length === 0) {
    throw new Error('El respaldo no contiene retos completados para importar.');
  }
  if (entryKeys.length > MAX_CHALLENGE_ID) {
    throw new Error('El respaldo supera el máximo de 181 retos.');
  }

  const sanitized = {};
  for (const idStr of entryKeys) {
    sanitized[idStr] = sanitizeRecord(idStr, incoming[idStr], { strict: true });
  }
  return sanitized;
}

function pickNewer(a, b) {
  if (!a) return b;
  if (!b) return a;
  return (b.updatedAt || 0) >= (a.updatedAt || 0) ? b : a;
}

function handleFirestoreError(error, operationType, path) {
  const u = firebaseCtx?.auth?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId || null,
          email: p.email || null,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}

export function mapAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Correo o contraseña incorrectos. Verifica tus datos e inténtalo de nuevo.';
    case 'auth/email-already-in-use':
      return 'Este correo ya está registrado. Inicia sesión o recupera tu contraseña.';
    case 'auth/weak-password':
      return 'La contraseña es muy débil. Usa al menos 6 caracteres (mejor si combinas letras y números).';
    case 'auth/invalid-email':
      return 'El formato del correo electrónico no es válido.';
    case 'auth/missing-password':
      return 'Ingresa tu contraseña.';
    case 'auth/too-many-requests':
      return 'Demasiados intentos seguidos. Espera unos minutos antes de volver a intentar.';
    case 'auth/network-request-failed':
      return 'Error de red. Revisa tu conexión a internet e inténtalo de nuevo.';
    case 'auth/popup-blocked':
      return 'El navegador bloqueó la ventana de Google. Permite ventanas emergentes o abre la app en tu navegador.';
    case 'auth/popup-closed-by-user':
      return 'Cerraste la ventana de Google antes de completar el inicio de sesión.';
    case 'auth/cancelled-popup-request':
      return 'Se canceló el inicio de sesión anterior. Inténtalo de nuevo.';
    case 'auth/unauthorized-domain':
      return 'Este dominio aún no está autorizado en Firebase Authentication.';
    case 'auth/operation-not-allowed':
      return 'Este método de acceso no está habilitado en Firebase Authentication.';
    case 'auth/user-disabled':
      return 'Esta cuenta ha sido deshabilitada.';
    case 'auth/account-exists-with-different-credential':
      return 'Ya existe una cuenta con ese correo usando otro método de acceso (prueba correo y contraseña o Google).';
    case 'auth/requires-recent-login':
      return 'Por seguridad, vuelve a iniciar sesión para realizar esta acción.';
    default:
      if (error instanceof Error && error.message && !error.message.includes('Firebase:')) {
        return error.message;
      }
      return 'No se pudo completar la operación de cuenta. Inténtalo de nuevo.';
  }
}

async function fetchUserDoc(uid) {
  const { db, fsMod } = firebaseCtx;
  const path = `users/${uid}`;
  const docRef = fsMod.doc(db, 'users', uid);
  const snap = await fsMod.getDoc(docRef);
  if (!snap.exists()) {
    return {};
  }
  const data = snap.data();
  if (!isPlainObject(data) || !isPlainObject(data.progress)) {
    return {};
  }
  const remoteMap = {};
  for (const [idStr, rec] of Object.entries(data.progress)) {
    const clean = sanitizeRecord(idStr, rec, { strict: false });
    if (clean) remoteMap[idStr] = clean;
  }
  return remoteMap;
}

async function writeUserDoc(uid, map, updatedAt = Date.now()) {
  const { db, fsMod } = firebaseCtx;
  const path = `users/${uid}`;
  const payload = {
    schemaVersion: 3,
    updatedAt,
    progress: map,
  };
  try {
    await fsMod.setDoc(fsMod.doc(db, 'users', uid), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    throw err;
  }
}

export async function initStorage() {
  cleanupLegacyStorage();
  progressMap = readProgressForKey(GUEST_STORAGE_KEY);
  syncStatus = 'local';
  syncError = null;
  pendingGuestMerge = null;

  if (isFirebaseConfigured) {
    try {
      const [{ initializeApp }, authMod, fsMod] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
        import('firebase/firestore'),
      ]);
      const app = initializeApp(firebaseConfig);
      const auth = authMod.getAuth(app);
      const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
      const db = fsMod.getFirestore(app, dbId);
      const provider = new authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      firebaseCtx = { auth, db, provider, authMod, fsMod };

      await new Promise((resolve) => {
        authReadyResolve = resolve;
        authMod.onAuthStateChanged(auth, async (user) => {
          const prevUid = lastSignedInUid;

          if (!user) {
            if (prevUid) {
              clearUserLocalCache(prevUid);
            }
            lastSignedInUid = null;
            currentUser = null;
            pendingGuestMerge = null;
            syncStatus = 'local';
            syncError = null;
            progressMap = readProgressForKey(GUEST_STORAGE_KEY);
            notify();
            if (authReadyResolve) {
              authReadyResolve();
              authReadyResolve = null;
            }
            return;
          }

          // Snapshot guest progress before changing scope so we can ask instead of overwriting
          const guestSnapshot = !prevUid ? readProgressForKey(GUEST_STORAGE_KEY) : {};
          const guestCount = Object.keys(guestSnapshot).length;

          // Clear previous user's cache if switching directly between accounts
          if (prevUid && prevUid !== user.uid) {
            clearUserLocalCache(prevUid);
          }

          // Immediately isolate state: clear in-memory progress before loading this UID
          progressMap = {};
          lastSignedInUid = user.uid;
          currentUser = {
            uid: user.uid,
            displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'Estudiante'),
            email: user.email || '',
            photoURL: user.photoURL || '',
          };
          syncStatus = 'syncing';
          syncError = null;
          pendingGuestMerge = null;
          notify();

          try {
            // Single Firestore read: users/{uid}
            const remoteMap = await fetchUserDoc(user.uid);
            // Abort if auth changed while reading
            if (currentUser?.uid !== user.uid) return;
            progressMap = remoteMap;
            writeActiveProgress(progressMap);
            syncStatus = 'synced';
            syncError = null;

            if (guestCount > 0) {
              pendingGuestMerge = { count: guestCount, guestProgress: guestSnapshot };
            }
          } catch (err) {
            const info = handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
            if (currentUser?.uid !== user.uid) return;
            // Fallback to this user's own isolated local cache only (never guest!)
            progressMap = readProgressForKey(`${USER_STORAGE_PREFIX}${user.uid}`);
            syncStatus = 'error';
            syncError = info.error.includes('Missing or insufficient permissions')
              ? 'No tienes permisos para leer tu documento en Firestore.'
              : 'No se pudo sincronizar con Cloud Firestore. Mostrando caché local de tu cuenta.';
          }

          notify();
          if (authReadyResolve) {
            authReadyResolve();
            authReadyResolve = null;
          }
        });
        setTimeout(() => {
          if (authReadyResolve) {
            authReadyResolve();
            authReadyResolve = null;
          }
        }, 4000);
      });
    } catch (e) {
      console.warn('Firebase init failed, using localStorage fallback:', e);
      firebaseCtx = null;
      syncStatus = 'local';
    }
  }

  notify();
  return progressMap;
}

function requireFirebase() {
  if (!firebaseCtx) {
    throw new Error('Firebase no está disponible en este momento.');
  }
  return firebaseCtx;
}

export function normalizeLocalhostForAuth() {
  if (typeof window === 'undefined') return null;
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return standaloneUrl;
  }
  return null;
}

export async function signInWithGoogle() {
  if (normalizeLocalhostForAuth()) return;
  const { auth, provider, authMod } = requireFirebase();
  await authMod.signInWithPopup(auth, provider);
}

export async function signInWithEmail(email, password) {
  const { auth, authMod } = requireFirebase();
  await authMod.signInWithEmailAndPassword(auth, email.trim(), password);
}

export async function signUpWithEmail(email, password, displayName = '') {
  const { auth, authMod } = requireFirebase();
  const cred = await authMod.createUserWithEmailAndPassword(auth, email.trim(), password);
  const cleanName = displayName.trim().slice(0, 60);
  if (cleanName && cred.user) {
    try {
      await authMod.updateProfile(cred.user, { displayName: cleanName });
      if (currentUser?.uid === cred.user.uid) {
        currentUser = { ...currentUser, displayName: cleanName };
        notify();
      }
    } catch {}
  }
}

export async function requestPasswordReset(email) {
  const { auth, authMod } = requireFirebase();
  await authMod.sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser() {
  if (!firebaseCtx) return;
  const outgoingUid = currentUser?.uid || lastSignedInUid;
  await firebaseCtx.authMod.signOut(firebaseCtx.auth);
  if (outgoingUid) {
    clearUserLocalCache(outgoingUid);
  }
  lastSignedInUid = null;
  currentUser = null;
  pendingGuestMerge = null;
  syncStatus = 'local';
  syncError = null;
  progressMap = readProgressForKey(GUEST_STORAGE_KEY);
  notify();
}

export async function resolveGuestMerge(action) {
  if (!pendingGuestMerge || !currentUser || !firebaseCtx) {
    pendingGuestMerge = null;
    notify();
    return { mergedCount: 0 };
  }
  const { guestProgress } = pendingGuestMerge;
  if (action !== 'merge') {
    pendingGuestMerge = null;
    notify();
    return { mergedCount: 0 };
  }

  const nextMap = { ...progressMap };
  let mergedCount = 0;
  for (const [idStr, rec] of Object.entries(guestProgress)) {
    nextMap[idStr] = pickNewer(nextMap[idStr], rec);
    mergedCount++;
  }
  const now = Date.now();
  progressMap = nextMap;
  writeActiveProgress(progressMap);
  pendingGuestMerge = null;
  syncStatus = 'syncing';
  syncError = null;
  notify();

  try {
    await writeUserDoc(currentUser.uid, progressMap, now);
    clearGuestStorage();
    syncStatus = 'synced';
    syncError = null;
  } catch {
    syncStatus = 'error';
    syncError = 'No se pudo subir la fusión a Cloud Firestore. Se conservó tu progreso local.';
  }
  notify();
  return { mergedCount, syncedToCloud: syncStatus === 'synced' };
}

export async function saveChallengeResult({ id, score, total = TOTAL_GAPS, answers }) {
  const idStr = String(id);
  const prev = progressMap[idStr];
  const now = Date.now();
  const cleanAnswers = {};
  if (isPlainObject(answers)) {
    for (const [k, v] of Object.entries(answers)) {
      if (ALLOWED_GAP_KEYS.has(k) && ALLOWED_LETTERS.has(v)) {
        cleanAnswers[k] = v;
      }
    }
  }
  const record = {
    id: Number(id),
    status: 'completed',
    score,
    total,
    errorsCount: total - score,
    answers: cleanAnswers,
    completedAt: new Date(now).toISOString(),
    updatedAt: now,
    attempts: (prev?.attempts || (prev?.status === 'completed' ? 1 : 0)) + 1,
    fromInitialHistory: false,
  };

  progressMap = { ...progressMap, [idStr]: record };
  writeActiveProgress(progressMap);
  clearDraftAnswers(id);
  notify();

  if (firebaseCtx && currentUser) {
    syncStatus = 'syncing';
    syncError = null;
    notify();
    try {
      await writeUserDoc(currentUser.uid, progressMap, now);
      syncStatus = 'synced';
      syncError = null;
    } catch {
      syncStatus = 'error';
      syncError = 'Guardado localmente; no se pudo sincronizar con Firestore.';
    }
    notify();
  }
  return record;
}

export function exportProgressJson() {
  return JSON.stringify(
    {
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      progress: progressMap,
    },
    null,
    2
  );
}

export async function resetAllProgressToZero() {
  const now = Date.now();
  progressMap = {};
  clearStorageByPrefix(getActiveDraftPrefix());
  writeActiveProgress(progressMap);
  notify();

  let syncedToCloud = false;
  if (firebaseCtx && currentUser) {
    syncStatus = 'syncing';
    syncError = null;
    notify();
    try {
      await writeUserDoc(currentUser.uid, {}, now);
      syncStatus = 'synced';
      syncError = null;
      syncedToCloud = true;
    } catch {
      syncStatus = 'error';
      syncError = 'Progreso borrado localmente; error al limpiar Firestore.';
    }
    notify();
  }
  return { syncedToCloud };
}

export async function importProgressJson(rawText) {
  const incoming = validateAndSanitizeBackup(rawText);
  const nextMap = { ...progressMap };
  let importedCount = 0;

  for (const [idStr, rec] of Object.entries(incoming)) {
    nextMap[idStr] = pickNewer(nextMap[idStr], rec);
    importedCount++;
  }

  const now = Date.now();
  progressMap = nextMap;
  writeActiveProgress(progressMap);
  notify();

  let syncedToCloud = false;
  if (firebaseCtx && currentUser) {
    syncStatus = 'syncing';
    syncError = null;
    notify();
    try {
      await writeUserDoc(currentUser.uid, progressMap, now);
      syncStatus = 'synced';
      syncError = null;
      syncedToCloud = true;
    } catch {
      syncStatus = 'error';
      syncError = 'Importado localmente; no se pudo subir a Cloud Firestore.';
    }
    notify();
  }

  return { importedCount, syncedToCloud };
}
