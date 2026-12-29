/**
 * Firebase configuration for optional Google Sign-In + Cloud Firestore sync.
 *
 * When deployed via Antigravity Apps (Google Cloud Run) or Firebase Hosting,
 * provide values via Vite env vars (VITE_FIREBASE_*) or set window.__FIREBASE_CONFIG__
 * before the module script loads.
 *
 * When empty/unset, the app automatically operates seamlessly with localStorage.
 */
function readEnvConfig() {
  if (typeof window !== 'undefined' && window.__FIREBASE_CONFIG__?.apiKey) {
    return window.__FIREBASE_CONFIG__;
  }
  const env = import.meta.env || {};
  if (env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_PROJECT_ID) {
    return {
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || `${env.VITE_FIREBASE_PROJECT_ID}.firebasestorage.app`,
      messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      appId: env.VITE_FIREBASE_APP_ID || '',
    };
  }
  return null;
}

export const firebaseConfig = readEnvConfig();
export const isFirebaseConfigured = Boolean(firebaseConfig);
