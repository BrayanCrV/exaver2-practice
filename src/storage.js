import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';

const STORAGE_KEY = 'exaver2_progress_v2';
const DRAFT_KEY_PREFIX = 'exaver2_draft_v2_';
const HISTORY_SEEDED_KEY = 'exaver2_history_seeded_v2';

/**
 * Progress record shape per challengeId (string):
 * {
 *   id: number,
 *   status: 'completed' | 'pending',
 *   score: number | null,          // 0..8 when completed
 *   total: 8,
 *   errorsCount: number | null,    // 8 - score when completed
 *   answers: { "23": "A", ... } | null,
 *   acceptedAlternatives?: { [gapNumber: string]: string },
 *   completedAt: string | null,    // ISO string
 *   updatedAt: number,             // epoch ms for conflict resolution
 *   attempts: number,
 *   fromInitialHistory?: boolean
 * }
 */

let firebaseCtx = null;
let currentUser = null;
let progressMap = {};
let listeners = new Set();

function cleanupLegacyStorage() {
  try {
    localStorage.removeItem('exaver2_progress_v1');
    localStorage.removeItem('exaver2_history_seeded_v1');
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('exaver2_draft_') && !k.startsWith(DRAFT_KEY_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {}
}

function notify() {
  for (const fn of listeners) {
    try {
      fn({ user: currentUser, progress: progressMap, firebaseReady: isFirebaseConfigured });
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

function readLocalProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalProgress(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn('Could not write localStorage:', e);
  }
}

export function saveDraftAnswers(challengeId, answers) {
  try {
    localStorage.setItem(`${DRAFT_KEY_PREFIX}${challengeId}`, JSON.stringify(answers || {}));
  } catch {}
}

export function loadDraftAnswers(challengeId) {
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${challengeId}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function clearDraftAnswers(challengeId) {
  try {
    localStorage.removeItem(`${DRAFT_KEY_PREFIX}${challengeId}`);
  } catch {}
}

/**
 * Merge two progress records preferring newer updatedAt; initial history never overrides real attempts.
 */
function pickNewer(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.fromInitialHistory && !b.fromInitialHistory) return b;
  if (b.fromInitialHistory && !a.fromInitialHistory) return a;
  return (b.updatedAt || 0) >= (a.updatedAt || 0) ? b : a;
}

export async function initStorage(initialHistory) {
  cleanupLegacyStorage();
  progressMap = readLocalProgress();

  // Seed initial history from control-reserva-exaver2.md only once on a fresh device (never after explicit zero-reset)
  const seedState = localStorage.getItem(HISTORY_SEEDED_KEY);
  if (initialHistory && initialHistory.records && !seedState) {
    for (const [idStr, rec] of Object.entries(initialHistory.records)) {
      if (!progressMap[idStr]) {
        progressMap[idStr] = { ...rec, updatedAt: rec.updatedAt || 1 };
      }
    }
    writeLocalProgress(progressMap);
    try {
      localStorage.setItem(HISTORY_SEEDED_KEY, '1');
    } catch {}
  }

  // Dynamically initialize Firebase only if configured
  if (isFirebaseConfigured) {
    try {
      const [{ initializeApp }, authMod, fsMod] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
        import('firebase/firestore'),
      ]);
      const app = initializeApp(firebaseConfig);
      const auth = authMod.getAuth(app);
      const db = fsMod.getFirestore(app);
      const provider = new authMod.GoogleAuthProvider();
      firebaseCtx = { auth, db, provider, authMod, fsMod };

      authMod.onAuthStateChanged(auth, async (user) => {
        currentUser = user
          ? {
              uid: user.uid,
              displayName: user.displayName || 'Estudiante',
              email: user.email || '',
              photoURL: user.photoURL || '',
            }
          : null;
        if (currentUser) {
          await syncWithFirestore();
        }
        notify();
      });
    } catch (e) {
      console.warn('Firebase init failed, using localStorage fallback:', e);
      firebaseCtx = null;
    }
  }

  notify();
  return progressMap;
}

export async function signInWithGoogle() {
  if (!firebaseCtx) {
    throw new Error('Firebase no está configurado en este despliegue.');
  }
  const { auth, provider, authMod } = firebaseCtx;
  await authMod.signInWithPopup(auth, provider);
}

export async function signOutUser() {
  if (!firebaseCtx) return;
  await firebaseCtx.authMod.signOut(firebaseCtx.auth);
}

async function syncWithFirestore() {
  if (!firebaseCtx || !currentUser) return;
  const { db, fsMod } = firebaseCtx;
  try {
    const colRef = fsMod.collection(db, 'users', currentUser.uid, 'progress');
    const snap = await fsMod.getDocs(colRef);
    const remoteMap = {};
    snap.forEach((docSnap) => {
      remoteMap[docSnap.id] = docSnap.data();
    });

    const allIds = new Set([...Object.keys(progressMap), ...Object.keys(remoteMap)]);
    const merged = {};
    const toPush = [];

    for (const idStr of allIds) {
      const localRec = progressMap[idStr];
      const remoteRec = remoteMap[idStr];
      const winner = pickNewer(localRec, remoteRec);
      merged[idStr] = winner;
      if (winner === localRec && (!remoteRec || (localRec.updatedAt || 0) > (remoteRec.updatedAt || 0))) {
        toPush.push([idStr, winner]);
      }
    }

    progressMap = merged;
    writeLocalProgress(progressMap);

    // Push newer local entries in batches
    const batch = fsMod.writeBatch(db);
    let count = 0;
    for (const [idStr, rec] of toPush) {
      if (rec.fromInitialHistory && remoteMap[idStr]) continue;
      batch.set(fsMod.doc(db, 'users', currentUser.uid, 'progress', idStr), rec, { merge: true });
      count++;
      if (count >= 400) break;
    }
    if (count > 0) {
      await batch.commit();
    }
  } catch (e) {
    console.warn('Firestore sync error:', e);
  }
}

export async function saveChallengeResult({ id, score, total = 8, answers }) {
  const idStr = String(id);
  const prev = progressMap[idStr];
  const now = Date.now();
  const record = {
    id: Number(id),
    status: 'completed',
    score,
    total,
    errorsCount: total - score,
    answers: { ...answers },
    completedAt: new Date(now).toISOString(),
    updatedAt: now,
    attempts: (prev?.attempts || (prev?.status === 'completed' ? 1 : 0)) + 1,
    fromInitialHistory: false,
  };

  progressMap = { ...progressMap, [idStr]: record };
  writeLocalProgress(progressMap);
  clearDraftAnswers(id);
  notify();

  if (firebaseCtx && currentUser) {
    try {
      const { db, fsMod } = firebaseCtx;
      await fsMod.setDoc(fsMod.doc(db, 'users', currentUser.uid, 'progress', idStr), record, { merge: true });
    } catch (e) {
      console.warn('Could not save result to Firestore:', e);
    }
  }
  return record;
}

export function exportProgressJson() {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      version: 2,
      progress: progressMap,
    },
    null,
    2
  );
}

export function resetToInitialHistory(initialHistory) {
  const nextMap = {};
  if (initialHistory && initialHistory.records) {
    for (const [idStr, rec] of Object.entries(initialHistory.records)) {
      nextMap[idStr] = { ...rec, updatedAt: rec.updatedAt || 1 };
    }
  }
  progressMap = nextMap;
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('exaver2_draft_')) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
    localStorage.setItem(HISTORY_SEEDED_KEY, '1');
  } catch {}
  writeLocalProgress(progressMap);
  notify();
  return progressMap;
}

export async function resetAllProgressToZero() {
  progressMap = {};
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('exaver2_draft_')) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
    localStorage.setItem(HISTORY_SEEDED_KEY, 'zero');
  } catch {}
  writeLocalProgress(progressMap);
  notify();

  if (firebaseCtx && currentUser) {
    try {
      const { db, fsMod } = firebaseCtx;
      const colRef = fsMod.collection(db, 'users', currentUser.uid, 'progress');
      const snap = await fsMod.getDocs(colRef);
      const batch = fsMod.writeBatch(db);
      let count = 0;
      snap.forEach((docSnap) => {
        batch.delete(docSnap.ref);
        count++;
      });
      if (count > 0) await batch.commit();
    } catch (e) {
      console.warn('Could not clear Firestore progress:', e);
    }
  }
  return progressMap;
}

export async function importProgressJson(text) {
  const parsed = JSON.parse(text);
  const incoming = parsed?.progress || parsed;
  if (!incoming || typeof incoming !== 'object') {
    throw new Error('Archivo de respaldo inválido.');
  }
  let importedCount = 0;
  const nextMap = { ...progressMap };
  for (const [idStr, rec] of Object.entries(incoming)) {
    if (!/^\d+$/.test(idStr) || !rec || typeof rec !== 'object') continue;
    nextMap[idStr] = pickNewer(nextMap[idStr], rec);
    importedCount++;
  }
  progressMap = nextMap;
  writeLocalProgress(progressMap);
  notify();
  if (firebaseCtx && currentUser) {
    await syncWithFirestore();
  }
  return importedCount;
}
