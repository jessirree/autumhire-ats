// Shared setup for the requirements flow suite (docs/traceability-v2.md).
// Emulator only — never points at a real Firebase project. Each spec file
// imports from here rather than re-deriving login/job-seeding logic, but
// every spec is still runnable alone: nothing here depends on test order.
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import type { Page } from '@playwright/test';

export const BASE_URL = 'http://localhost:4173'; // vite preview (production build), not the dev server — see playwright.config.ts's webServer comment
export const TEST_PASSWORD = 'TestPass123!';

export const CREDS: Record<string, string> = {
  admin: 'admin@test.autumhire.local',
  recruiter: 'recruiter@test.autumhire.local',
  'hiring-manager': 'hm@test.autumhire.local',
  hm: 'hm@test.autumhire.local',
  // Hiring managers seeded as interview panel members (seed-test-users.cjs).
  panel1: 'panel1@test.autumhire.local',
  panel2: 'panel2@test.autumhire.local',
  candidate1: 'candidate1@test.autumhire.local',
  candidate2: 'candidate2@test.autumhire.local',
  candidate3: 'candidate3@test.autumhire.local',
  candidate4: 'candidate4@test.autumhire.local',
  candidate5: 'candidate5@test.autumhire.local',
  candidate6: 'candidate6@test.autumhire.local',
};

/**
 * One Firestore/Auth client connection to the emulator, shared by every spec
 * that needs to set up state the UI has no fast path for (e.g. creating a
 * dedicated job via the real `createJob()` service function rather than
 * clicking through the multi-step job wizard). Deliberately NOT the app's
 * own `src/lib/firebase.ts` — that module reads `import.meta.env`, which
 * only exists under Vite, not under Playwright's Node test runner.
 */
let appInited = false;
export function emulatorApp() {
  if (!appInited && getApps().length === 0) {
    const app = initializeApp({
      apiKey: 'flow-test-fake-key',
      authDomain: 'autumhire2-4a087.firebaseapp.com',
      projectId: 'autumhire2-4a087',
    });
    const auth = getAuth(app);
    const db = getFirestore(app);
    const storage = getStorage(app, 'gs://autumhire2-4a087.firebasestorage.app');
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectStorageEmulator(storage, '127.0.0.1', 9199);
    appInited = true;
  }
  return { auth: getAuth(), db: getFirestore(), storage: getStorage(getApps()[0], 'gs://autumhire2-4a087.firebasestorage.app') };
}

/**
 * I4.3: the smallest harness for a callable Cloud Function. Calls it through
 * the functions emulator as whoever emulatorApp()'s auth is signed in as
 * (signInAs first), exactly as the app's own httpsCallable does. Resolves
 * with the function's return value; rejects with its HttpsError (`.code`).
 */
let functionsConnected = false;
export async function callFunction<Req, Res>(name: string, data: Req): Promise<Res> {
  emulatorApp();
  const fns = getFunctions(getApps()[0]);
  if (!functionsConnected) {
    connectFunctionsEmulator(fns, '127.0.0.1', 5001);
    functionsConnected = true;
  }
  const res = await httpsCallable<Req, Res>(fns, name)(data);
  return res.data;
}

export async function signInAs(role: keyof typeof CREDS) {
  const { auth } = emulatorApp();
  const cred = await signInWithEmailAndPassword(auth, CREDS[role], TEST_PASSWORD);
  return cred.user;
}

/** Drive the real login form — used by every spec that asserts on the UI. */
export async function loginAs(page: Page, role: keyof typeof CREDS) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'load' });
  await page.fill('#email', CREDS[role]);
  await page.fill('#password', TEST_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), { timeout: 8000 });
  await page.waitForTimeout(500);
}

/**
 * Write fixtures the security rules would refuse from any client, such as a
 * pre-I3 Interview with questions and a scores array on the parent (I3.0:
 * firestore.rules now rejects those keys there, but unmigrated production
 * data still has that shape and the app must handle it). Emulator only:
 * @firebase/rules-unit-testing's rules-disabled context, for this project,
 * without loading or replacing its rules.
 */
export async function writeWithoutRules(write: (db: import('firebase/firestore').Firestore) => Promise<void>) {
  const { initializeTestEnvironment } = await import('@firebase/rules-unit-testing');
  const env = await initializeTestEnvironment({
    projectId: 'autumhire2-4a087',
    firestore: { host: '127.0.0.1', port: 8080 },
  });
  try {
    await env.withSecurityRulesDisabled((ctx) => write(ctx.firestore() as unknown as import('firebase/firestore').Firestore));
  } finally {
    await env.cleanup();
  }
}
