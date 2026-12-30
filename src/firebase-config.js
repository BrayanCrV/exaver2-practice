import defaultAppletConfig from '../firebase-applet-config.json';

/**
 * Firebase configuration for Email/Password + Google Sign-In + Cloud Firestore sync.
 *
 * Uses firebase-applet-config.json by default (public Firebase Web SDK client config),
 * so static GitHub Pages builds connect automatically. Can be overridden via
 * window.__FIREBASE_CONFIG__ or Vite env vars (VITE_FIREBASE_*).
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
      firestoreDatabaseId: env.VITE_FIREBASE_DATABASE_ID || defaultAppletConfig?.firestoreDatabaseId || '(default)',
    };
  }

  if (defaultAppletConfig?.apiKey && defaultAppletConfig?.projectId) {
    return defaultAppletConfig;
  }

  return null;
}

export const firebaseConfig = readEnvConfig();
export const isFirebaseConfigured = Boolean(firebaseConfig);
