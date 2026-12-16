import { initializeApp, getApps, getApp, type FirebaseOptions } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type Auth,
  type User,
} from 'firebase/auth';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = ['https://www.googleapis.com/auth/drive'];

function resolveFirebaseConfig(): FirebaseOptions | null {
  if (import.meta.env.VITE_ENABLE_GOOGLE_DRIVE === 'false') {
    return null;
  }

  const envApiKey = import.meta.env.VITE_FIREBASE_API_KEY?.trim();
  const envAuthDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim();
  const envProjectId = import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim();

  if (envApiKey && envAuthDomain && envProjectId) {
    return {
      apiKey: envApiKey,
      authDomain: envAuthDomain,
      projectId: envProjectId,
      appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || undefined,
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || undefined,
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || undefined,
    };
  }

  if (
    defaultFirebaseConfig &&
    typeof defaultFirebaseConfig.apiKey === 'string' &&
    defaultFirebaseConfig.apiKey.trim().length > 0 &&
    typeof defaultFirebaseConfig.authDomain === 'string' &&
    defaultFirebaseConfig.authDomain.trim().length > 0
  ) {
    return defaultFirebaseConfig;
  }

  return null;
}

const resolvedFirebaseConfig = resolveFirebaseConfig();

let authInstance: Auth | null = null;
if (resolvedFirebaseConfig) {
  const app = getApps().length > 0 ? getApp() : initializeApp(resolvedFirebaseConfig);
  authInstance = getAuth(app);
}

export const isGoogleDriveEnabled = (): boolean => authInstance !== null;

const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => provider.addScope(scope));
provider.setCustomParameters({ prompt: 'select_account' });

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void,
) => {
  if (!authInstance) {
    onAuthFailure?.();
    return () => {};
  }

  return onAuthStateChanged(authInstance, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string }> => {
  if (!authInstance) {
    throw new Error('Google Drive integration is disabled on this server.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(authInstance, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not retrieve Google Drive access token. Please try signing in again.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const clearCachedToken = () => {
  cachedAccessToken = null;
};

export const logout = async () => {
  if (authInstance) {
    await authInstance.signOut();
  }
  cachedAccessToken = null;
};

export type { User };
