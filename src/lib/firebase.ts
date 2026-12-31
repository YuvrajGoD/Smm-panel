import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider, type AppCheck } from 'firebase/app-check';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

const recaptchaSiteKey = (
  firebaseConfig.recaptchaSiteKey ||
  import.meta.env.VITE_RECAPTCHA_SITE_KEY ||
  ''
).trim();

// Optional App Check (monitoring mode until enforced in Firebase Console).
// App Check does NOT replace authentication, authorization, or Firestore rules.
export let appCheck: AppCheck | null = null;
if (typeof window !== 'undefined' && recaptchaSiteKey) {
  try {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('Firebase App Check skipped:', err instanceof Error ? err.message : 'unavailable');
  }
}

const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Dedicated least-privilege Gmail send provider (requested only when admin/owner connects Gmail for OTP)
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const gmailSendProvider = new GoogleAuthProvider();
gmailSendProvider.addScope(GMAIL_SEND_SCOPE);
gmailSendProvider.setCustomParameters({ prompt: 'consent select_account' });

// Access token kept strictly in memory (never localStorage or sessionStorage)
let cachedGmailAccessToken: string | null = null;
let cachedGmailEmail: string | null = null;

if (typeof window !== 'undefined') {
  onAuthStateChanged(auth, (fbUser) => {
    if (!fbUser) {
      cachedGmailAccessToken = null;
      cachedGmailEmail = null;
    }
  });
}

export function getCachedGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function getCachedGmailEmail(): string | null {
  return cachedGmailEmail;
}

export function clearGmailAccessToken(): void {
  cachedGmailAccessToken = null;
  cachedGmailEmail = null;
}

export async function connectGmailSendPermission(): Promise<{
  accessToken: string;
  email: string;
}> {
  const currentUser = auth.currentUser;
  if (currentUser?.email) {
    gmailSendProvider.setCustomParameters({
      prompt: 'consent',
      login_hint: currentUser.email,
    });
  } else {
    gmailSendProvider.setCustomParameters({ prompt: 'consent select_account' });
  }
  const result = currentUser
    ? await reauthenticateWithPopup(currentUser, gmailSendProvider)
    : await signInWithPopup(auth, gmailSendProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Could not get Gmail send permission. Please allow Gmail send access and try again.');
  }
  cachedGmailAccessToken = credential.accessToken;
  cachedGmailEmail = result.user.email || currentUser?.email || '';
  return {
    accessToken: cachedGmailAccessToken,
    email: cachedGmailEmail,
  };
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
