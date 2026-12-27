import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, initializeFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  { experimentalAutoDetectLongPolling: true },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const host = typeof window !== 'undefined' ? window.location.hostname : '';

  switch (code) {
    case 'auth/popup-blocked':
      return 'Webbläsaren blockerade inloggningsfönstret. Tillåt popup-fönster för denna sida och försök igen.';
    case 'auth/popup-closed-by-user':
      return 'Inloggningsfönstret stängdes innan inloggningen var klar. Försök igen.';
    case 'auth/cancelled-popup-request':
      return 'Ett annat inloggningsfönster är redan öppet. Stäng det och försök igen.';
    case 'auth/unauthorized-domain':
      return `Domänen "${host}" är inte godkänd i Firebase Authentication (Authorized domains). Öppna appen via den delade .run.app-länken eller lägg till "${host}" i Firebase Console.`;
    case 'auth/operation-not-allowed':
      return 'Google-inloggning är inte aktiverad i Firebase Console under Authentication > Sign-in method.';
    case 'auth/web-storage-unsupported':
      return 'Webbläsaren blockerar lagring/cookies för inloggning. Prova i ett vanligt fönster (inte inkognito) och tillåt tredjepartscookies.';
    case 'auth/network-request-failed':
      return 'Nätverksfel vid kontakt med Google-inloggningen. Kontrollera uppkopplingen och försök igen.';
    case 'auth/internal-error':
      return 'Ett tillfälligt fel uppstod i Google-inloggningen. Kontrollera att popup-fönster och cookies är tillåtna i webbläsaren.';
    default:
      if (code) {
        return `Kunde inte logga in med Google (${code}). Kontrollera att popup-fönster och cookies är tillåtna.`;
      }
      return 'Kunde inte logga in med Google. Kontrollera att popup-fönster och cookies är tillåtna.';
  }
}

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue = (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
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
  operationType: OperationTypeValue,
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

async function testConnection() {
  if (typeof window !== 'undefined' && /^\/s\//.test(window.location.pathname)) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Kontrollera din Firebase-konfiguration: klienten är offline.');
    }
  }
}
void testConnection();
