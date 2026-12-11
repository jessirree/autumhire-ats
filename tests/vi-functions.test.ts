// Video interviews Wave 1 (VI1.4): the Cloud Functions against the Functions,
// Firestore and Auth emulators, with fixed VI-FLOW-* seed data.
// Run with `pnpm test:vi` (firebase emulators:exec --only firestore,auth,functions).
//
// Two ways in:
// - Over HTTP to the Functions emulator: the three token endpoints and the
//   callables, with real Auth-emulator ID tokens. functions/.env.local sets
//   MAIL_ENABLED=false there, so every invite or link email "fails" (AC-4).
// - In-process (the same handlers, required from functions/) for the paths
//   that need an email to succeed: MAIL_ENABLED=true and a fake SMTP server
//   on 127.0.0.1 that only records messages. No real mail is ever sent.
// R2 round trips run only when functions/.secret.local exists (the emulator
// reads it; this file only checks that it exists).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const PROJECT = process.env.GCLOUD_PROJECT || 'autumhire2-4a087';
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const BASE = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const HAS_R2 = existsSync(path.resolve('functions/.secret.local'));
const ORIGIN = 'http://localhost:5173';
const DAY = 24 * 3600 * 1000;

type Json = Record<string, unknown>;

// ── Seed ids ─────────────────────────────────────────────────────────
const REC = 'VI-FLOW-REC';
const ADMIN = 'VI-FLOW-ADMIN';
const HM_IN = 'VI-FLOW-HM-IN';
const HM_OUT = 'VI-FLOW-HM-OUT';
const REC_OFF = 'VI-FLOW-REC-OFF';
const CAND = 'VI-FLOW-CAND';
const CAND_2 = 'VI-FLOW-CAND-2';
const CAND_OFF = 'VI-FLOW-CAND-OFF';
const SWEEP_REC = 'VI-FLOW-SWEEP-REC';
const JOB = 'VI-FLOW-JOB-1';
const JOB_2 = 'VI-FLOW-JOB-2';
// Seeded invites sit on their own job, so the invite tests' candidate has no open invite on JOB.
const JOB_SEED = 'VI-FLOW-JOB-SEED';
const KIT = 'VI-FLOW-KIT-1';

const USERS: { uid: string; role: string; name: string; status?: string }[] = [
  { uid: REC, role: 'recruiter', name: 'Rita Recruiter' },
  { uid: ADMIN, role: 'admin', name: 'Ada Admin' },
  { uid: HM_IN, role: 'hiring-manager', name: 'Hana InScope' },
  { uid: HM_OUT, role: 'hiring-manager', name: 'Omar OutOfScope' },
  { uid: REC_OFF, role: 'recruiter', name: 'Ivy Inactive', status: 'inactive' },
  { uid: CAND, role: 'candidate', name: 'Amina Wanjiru' },
  { uid: CAND_2, role: 'candidate', name: 'Brian Otieno' },
  { uid: CAND_OFF, role: 'candidate', name: 'Cora Closed', status: 'inactive' },
  { uid: SWEEP_REC, role: 'recruiter', name: 'Sam Sweep' },
];

const SNAPSHOT = [
  { id: 'q1', order: 1, text: 'Tell us about yourself.', guidance: 'Two minutes is plenty.', thinkSeconds: 30, maxSeconds: 60, attemptsAllowed: 3 },
  { id: 'q2', order: 2, text: 'Why this role?', guidance: '', thinkSeconds: 0, maxSeconds: 45, attemptsAllowed: 1 },
];
const SNAPSHOT_3x3 = ['r1', 'r2', 'r3'].map((id, i) => ({ id, order: i + 1, text: `Q${i + 1}`, guidance: '', thinkSeconds: 0, maxSeconds: 60, attemptsAllowed: 3 }));

let app: App;
let db: Firestore;
const idTokens = new Map<string, string>();

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const mint = () => crypto.randomBytes(32).toString('base64url');

function baseInvite(token: string): Json {
  return {
    applicationId: 'VI-FLOW-APP-OK',
    candidateId: CAND,
    candidateName: 'Amina Wanjiru',
    candidateEmail: 'amina@example.test',
    jobId: JOB_SEED,
    jobTitle: 'Data Analyst',
    kitId: KIT,
    kitSnapshot: SNAPSHOT,
    practiceEnabled: true,
    allowAudioOnly: true,
    tokenHash: sha(token),
    status: 'invited',
    extendedTime: false,
    answers: [],
    attempts: [],
    rateWindow: null,
    invitedAt: Timestamp.now(),
    openedAt: null,
    submittedAt: null,
    expiresAt: Timestamp.fromMillis(Date.now() + 7 * DAY),
    remindersSent: 0,
    resendsUsed: 0,
    cancelledAt: null,
    cancelledBy: null,
    linkedInterviewId: null,
    createdBy: { id: REC, name: 'Rita Recruiter' },
    updatedAt: Timestamp.now(),
  };
}

/** Seeds VideoInterviews/{id} with a fresh token; returns the raw token (test-only, never stored). */
async function seedInvite(id: string, over: Json = {}): Promise<string> {
  const token = mint();
  await db.collection('VideoInterviews').doc(id).set({ ...baseInvite(token), ...over });
  await db.collection('VideoInterviews').doc(id).collection('staff').doc('review').set({ rubrics: { q1: 'Look for structure.', q2: '' }, scores: [] });
  return token;
}

async function invite(id: string): Promise<Json> {
  return (await db.collection('VideoInterviews').doc(id).get()).data() as Json;
}

// ── HTTP helpers ─────────────────────────────────────────────────────

async function tokenCall(name: string, token: string | null, body?: Json, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}/${name}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Json = {};
  try {
    json = text ? (JSON.parse(text) as Json) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json, headers: res.headers };
}

const start = (token: string, over: Json = {}) =>
  tokenCall('viStartAnswer', token, { questionId: 'q1', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false, multipart: false, ...over });

async function callable(name: string, uid: string | null, data: Json) {
  const res = await fetch(`${BASE}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${idTokens.get(uid)}` } : {}) },
    body: JSON.stringify({ data }),
  });
  const json = (await res.json()) as { result?: Json; error?: { status: string; message: string } };
  return { http: res.status, result: json.result, error: json.error };
}

// ── Emulator setup ───────────────────────────────────────────────────

async function clearEmulators() {
  if (!FS_HOST || !AUTH_HOST) throw new Error('Run via pnpm test:vi: FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST are not set.');
  const a = await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!a.ok) throw new Error(`Could not clear Firestore: ${a.status}`);
  const b = await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  if (!b.ok) throw new Error(`Could not clear Auth: ${b.status}`);
}

async function signIn(uid: string, role: string): Promise<string> {
  const auth = getAuth(app);
  await auth.createUser({ uid, email: `${uid.toLowerCase()}@example.test` });
  await auth.setCustomUserClaims(uid, { role });
  const custom = await auth.createCustomToken(uid, { role });
  const res = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  const json = (await res.json()) as { idToken?: string };
  if (!json.idToken) throw new Error(`No ID token for ${uid}`);
  return json.idToken;
}

/** Waits until the Functions emulator answers (it loads functions/index.js after start-up). */
async function waitForFunctions() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/viSession`);
      if (r.status === 401) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('The Functions emulator did not serve viSession');
}

// ── Fake SMTP (in-process tests only) ────────────────────────────────

const mails: string[] = [];
let smtp: net.Server;
const sockets = new Set<net.Socket>();

function startFakeSmtp(): Promise<number> {
  smtp = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.setEncoding('utf8');
    let buf = '';
    let inData = false;
    let data = '';
    sock.write('220 vi-test fake ESMTP\r\n');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            mails.push(data);
            data = '';
            sock.write('250 OK queued\r\n');
          } else data += `${line.startsWith('..') ? line.slice(1) : line}\r\n`;
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') sock.write('250-vi-test\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n');
        else if (cmd === 'AUTH') sock.write('235 OK\r\n');
        else if (cmd === 'DATA') {
          inData = true;
          sock.write('354 go ahead\r\n');
        } else if (cmd === 'QUIT') {
          sock.write('221 bye\r\n');
          sock.end();
        } else sock.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => smtp.listen(0, '127.0.0.1', () => resolve((smtp.address() as net.AddressInfo).port)));
}

function decodeMail(raw: string): string {
  const qp = raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  // Any base64 body parts too, so a link cannot hide from the checks below.
  const b64 = [...raw.matchAll(/\r\n\r\n([A-Za-z0-9+/=\r\n]{80,})\r\n/g)].map((m) => Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString('utf8'));
  return [qp, ...b64].join('\n');
}

function linkTokens(raw: string): string[] {
  return [...new Set([...decodeMail(raw).matchAll(/\/vi\/([A-Za-z0-9_-]{43})/g)].map((m) => m[1]))];
}

const mailsTo = (addr: string) => mails.filter((m) => m.toLowerCase().includes(`to: ${addr}`));

// In-process handlers (functions/ CommonJS, its own firebase-admin copy).
type Callable = { run: (req: { auth?: { uid: string; token: Json }; data: Json; rawRequest?: unknown }) => Promise<Json> };
type Sweep = (d: Date) => Promise<{ expired: string[]; submittedPartial: string[]; reminded: string[]; reminderFailed: string[] }>;
type CommitFinalize = (ref: unknown, tokenHash: string, req: Json, record: Json, sizeBytes: number) => Promise<Json>;
let fnVi: { sweepVideoInterviews: Sweep; commitFinalize: CommitFinalize; [name: string]: unknown };
// functions/' own firebase-admin Firestore, for refs handed to in-process code.
let fDb: { collection: (c: string) => { doc: (id: string) => unknown } };
const runAs = (name: string, uid: string, role: string, data: Json) => (fnVi[name] as Callable).run({ auth: { uid, token: { role } }, data, rawRequest: {} });

beforeAll(async () => {
  await clearEmulators();
  app = initializeApp({ projectId: PROJECT }, `vi-functions-test-${Date.now()}`);
  db = getFirestore(app);

  for (const u of USERS) idTokens.set(u.uid, await signIn(u.uid, u.role));
  const batch = db.batch();
  for (const u of USERS) {
    batch.set(db.collection('Users').doc(u.uid), { name: u.name, email: `${u.uid.toLowerCase()}@example.test`, role: u.role, ...(u.status ? { status: u.status } : {}) });
  }
  batch.set(db.collection('Jobs').doc(JOB), { title: 'Data Analyst', hiringTeamIds: [HM_IN, REC] });
  batch.set(db.collection('Jobs').doc(JOB_2), { title: 'Field Engineer', hiringTeamIds: [] });
  batch.set(db.collection('Jobs').doc(JOB_SEED), { title: 'Data Analyst', hiringTeamIds: [HM_IN] });
  batch.set(db.collection('VideoKits').doc(KIT), {
    title: 'Analyst screen',
    jobId: null,
    questions: SNAPSHOT.map((q) => ({ ...q, rubric: q.id === 'q1' ? 'RUBRIC-SECRET-q1' : '' })),
    practiceEnabled: true,
    allowAudioOnly: true,
    retentionDays: 365,
    archived: false,
    createdBy: { id: REC, name: 'Rita Recruiter' },
  });
  const appDoc = (over: Json): Json => ({
    jobId: JOB,
    jobTitle: 'Data Analyst',
    candidateId: CAND,
    candidateName: 'Amina Wanjiru',
    email: 'amina@example.test',
    status: 'shortlisted',
    statusHistory: [],
    archived: false,
    ...over,
  });
  batch.set(db.collection('Applications').doc('VI-FLOW-APP-OK'), appDoc({}));
  batch.set(db.collection('Applications').doc('VI-FLOW-APP-HIRED'), appDoc({ candidateId: 'VI-FLOW-CAND-H', status: 'hired' }));
  batch.set(db.collection('Applications').doc('VI-FLOW-APP-ARCH'), appDoc({ candidateId: 'VI-FLOW-CAND-A', archived: true }));
  batch.set(db.collection('Applications').doc('VI-FLOW-APP-DUP'), appDoc({ candidateId: CAND_2, candidateName: 'Brian Otieno', email: 'brian@example.test' }));
  batch.set(db.collection('Applications').doc('VI-FLOW-APP-MAIL'), appDoc({ jobId: JOB_2, jobTitle: 'Field Engineer', status: 'applied' }));
  await batch.commit();
  // An open invite for CAND_2 on JOB: VI-FLOW-APP-DUP must be skipped as already-invited.
  await seedInvite('VI-FLOW-IV-DUP-EXISTING', { candidateId: CAND_2, applicationId: 'VI-FLOW-APP-DUP', status: 'opened', jobId: JOB });

  await waitForFunctions();

  // In-process: mail on, to the fake server only.
  const port = await startFakeSmtp();
  Object.assign(process.env, {
    MAIL_ENABLED: 'true',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(port),
    SMTP_SECURE: 'false',
    SMTP_USER: 'vi-test@example.test',
    SMTP_PASSWORD: 'fake-smtp-password-for-tests',
    MAIL_FROM_ADDRESS: 'vi-test@example.test',
    APP_BASE_URL: 'http://localhost:5173',
    VI_COMPANY_NAME: 'Autumhire',
  });
  const requireF = createRequire(path.resolve('functions/index.js'));
  const fApp = requireF('firebase-admin/app') as { getApps: () => unknown[]; initializeApp: (o: Json) => unknown };
  if (fApp.getApps().length === 0) fApp.initializeApp({ projectId: PROJECT });
  fnVi = requireF('./videoInterviews.js');
  fDb = (requireF('firebase-admin/firestore') as { getFirestore: () => typeof fDb }).getFirestore();
});

afterAll(async () => {
  for (const s of sockets) s.destroy();
  if (smtp) await new Promise((r) => smtp.close(r));
  if (app) await deleteApp(app);
});

// ── CORS and the token ───────────────────────────────────────────────

describe('VI-CORS: the token endpoints answer one exact origin, never *', () => {
  it('VI-CORS-1: preflight from an allowed origin is 204 with that origin; another origin gets no CORS grant', async () => {
    const ok = await fetch(`${BASE}/viStartAnswer`, { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-headers')).toBe('authorization, content-type');
    expect(ok.headers.get('vary')).toContain('Origin');
    const evil = await fetch(`${BASE}/viStartAnswer`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect(ok.headers.get('access-control-allow-origin')).not.toBe('*');
  });

  it('VI-CORS-2: a real request from the allowed origin carries that origin; from another origin it is refused before the token is looked at', async () => {
    const token = await seedInvite('VI-FLOW-IV-CORS');
    const ok = await tokenCall('viSession', token, undefined, { Origin: ORIGIN });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('vary')).toContain('Origin');
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const evil = await tokenCall('viSession', token, undefined, { Origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect((await invite('VI-FLOW-IV-CORS')).status).toBe('opened'); // only the allowed call opened it
  });
});

describe('INT-4 / SEC-3 F9: viSession', () => {
  it('INT-4: a wrong, missing or query-string token is a flat 401 {"error":"unauthorized"}', async () => {
    const token = await seedInvite('VI-FLOW-IV-AUTH');
    const good = await tokenCall('viSession', token);
    expect(good.status).toBe(200); // control
    for (const r of [
      await tokenCall('viSession', mint()),
      await tokenCall('viSession', null),
      await tokenCall('viSession', `${token}x`),
      await fetch(`${BASE}/viSession?token=${token}`).then(async (x) => ({ status: x.status, body: (await x.json()) as Json })),
    ]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('INT-4: returns only the AC-5 fields, never tokenHash, attempts, rateWindow, uploadRetries, rubrics or scores', async () => {
    // A legacy-shaped doc with a rubric left in its snapshot: the endpoint must still strip it.
    const token = await seedInvite('VI-FLOW-IV-SESSION', {
      extendedTime: true,
      kitSnapshot: SNAPSHOT.map((q) => ({ ...q, rubric: 'RUBRIC-LEAK-CANARY' })),
      attempts: [{ questionId: 'q1', attempt: 1, objectKey: 'vi/VI-FLOW-IV-SESSION/q1/a1.webm', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false, multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.now(), uploadRetries: 1, restartCount: 2, finalized: false }],
      rateWindow: { windowStart: Timestamp.now(), count: 3 },
      scores: [{ panelistId: REC, overall: 90 }],
    });
    const r = await tokenCall('viSession', token);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(
      ['allowAudioOnly', 'candidateFirstName', 'companyName', 'expiresAt', 'extendedTime', 'interviewId', 'jobTitle', 'practiceEnabled', 'progress', 'questions', 'status'].sort()
    );
    expect(r.body.candidateFirstName).toBe('Amina');
    expect(r.body.status).toBe('opened');
    const qs = r.body.questions as Json[];
    expect(qs).toHaveLength(2); // control: questions are there
    expect(qs[0]).toEqual({ id: 'q1', order: 1, text: 'Tell us about yourself.', guidance: 'Two minutes is plenty.', thinkSeconds: 45, maxSeconds: 90, attemptsAllowed: 3 });
    expect(qs[1]).toEqual({ id: 'q2', order: 2, text: 'Why this role?', thinkSeconds: 0, maxSeconds: 68, attemptsAllowed: 1 });
    expect(r.body.progress).toEqual([
      { questionId: 'q1', answered: false, notAnswered: false, attemptsUsed: 1, pendingAttempt: 1 },
      { questionId: 'q2', answered: false, notAnswered: false, attemptsUsed: 0, pendingAttempt: null },
    ]);
    const raw = JSON.stringify(r.body);
    for (const leak of ['RUBRIC-LEAK-CANARY', 'rubric', 'tokenHash', sha(token), 'attempts"', 'rateWindow', 'uploadRetries', 'restart', 'scores', 'objectKey']) {
      expect(raw).not.toContain(leak);
    }
    const stored = await invite('VI-FLOW-IV-SESSION');
    expect(stored.status).toBe('opened');
    expect(stored.openedAt).toBeTruthy();
  });

  it('INT-4: an expired invite returns 410 and is marked expired; a cancelled one 409', async () => {
    const expired = await seedInvite('VI-FLOW-IV-EXPIRED', { expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
    const live = await seedInvite('VI-FLOW-IV-LIVE');
    expect((await tokenCall('viSession', live)).status).toBe(200); // control
    const r = await tokenCall('viSession', expired);
    expect(r.status).toBe(410);
    expect(r.body).toEqual({ error: 'expired' });
    expect((await invite('VI-FLOW-IV-EXPIRED')).status).toBe('expired');
    expect((await start(expired)).status).toBe(410);
    const cancelled = await seedInvite('VI-FLOW-IV-CANCELLED', { status: 'cancelled' });
    expect(await tokenCall('viSession', cancelled).then((x) => [x.status, x.body.error])).toEqual([409, 'cancelled']);
  });

  it('INT-4: a submitted invite still returns its payload (completion screen) but cannot start an answer', async () => {
    const token = await seedInvite('VI-FLOW-IV-DONE', { status: 'submitted' });
    const r = await tokenCall('viSession', token);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('submitted');
    expect(await start(token).then((x) => [x.status, x.body.error])).toEqual([409, 'already_submitted']);
  });
});

describe('INT-4 / SEC-3 F10: viStartAnswer', () => {
  it('INT-4: issues attempts 1-3 with a ContentType-bound PUT that lives maxSeconds + 180 s (VI3.0), then refuses a 4th with 429 attempts_exhausted', async () => {
    const token = await seedInvite('VI-FLOW-IV-ATTEMPTS');
    for (const n of [1, 2, 3]) {
      const r = await start(token);
      expect(r.status).toBe(200);
      expect(r.body.attempt).toBe(n);
      expect(r.body.objectKey).toBe(`vi/VI-FLOW-IV-ATTEMPTS/q1/a${n}.webm`);
      expect(r.body.uploadRetries).toBe(0);
      const url = new URL(r.body.uploadUrl as string);
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
      // VI3.0 (AC-18): q1 answers for 60 s, so 60 + 180 = 240 s, not the old flat 900 s.
      expect(url.searchParams.get('X-Amz-Expires')).toBe('240');
      expect([...url.searchParams.keys()].some((k) => k.toLowerCase().includes('checksum'))).toBe(false);
    }
    const fourth = await start(token);
    expect(fourth.status).toBe(429);
    expect(fourth.body).toEqual({ error: 'attempts_exhausted' });
    const stored = await invite('VI-FLOW-IV-ATTEMPTS');
    expect(stored.status).toBe('in-progress');
    expect((stored.attempts as Json[]).map((a) => a.attempt)).toEqual([1, 2, 3]);
  });

  it('INT-4: refuses an unlisted mime (400 invalid_mime) and an unknown question (400 unknown_question)', async () => {
    const token = await seedInvite('VI-FLOW-IV-MIME');
    expect((await start(token, { mimeType: 'video/mp4' })).status).toBe(200); // control
    expect(await start(token, { mimeType: 'text/html' }).then((x) => [x.status, x.body.error])).toEqual([400, 'invalid_mime']);
    expect(await start(token, { questionId: 'nope' }).then((x) => [x.status, x.body.error])).toEqual([400, 'unknown_question']);
    expect(await start(token, { audioOnly: true }).then((x) => [x.status, x.body.error])).toEqual([400, 'invalid_request']);
  });

  it('SEC-3 F10: nine starts in a minute: eight issue, the ninth is 429 rate_limited', async () => {
    const token = await seedInvite('VI-FLOW-IV-RATE', { kitSnapshot: SNAPSHOT_3x3 });
    const order = ['r1', 'r1', 'r1', 'r2', 'r2', 'r2', 'r3', 'r3'];
    for (const q of order) expect((await start(token, { questionId: q })).status).toBe(200);
    const ninth = await start(token, { questionId: 'r3' });
    expect(ninth.status).toBe(429);
    expect(ninth.body).toEqual({ error: 'rate_limited' });
    const stored = await invite('VI-FLOW-IV-RATE');
    expect((stored.rateWindow as Json).count).toBe(8);
    expect((stored.attempts as Json[]).length).toBe(8);
  });

  it('INT-4 (A3, D-retry-count): a retry keeps the attempt number and startedAt; with no data uploaded it does not count', async () => {
    const token = await seedInvite('VI-FLOW-IV-RETRY');
    const first = await start(token);
    expect(first.body.attempt).toBe(1);
    const startedAt = ((await invite('VI-FLOW-IV-RETRY')).attempts as { startedAt: Timestamp }[])[0].startedAt.toMillis();
    await new Promise((r) => setTimeout(r, 20));
    // Nothing was PUT, so R2 holds no data and the reissues are free. Without
    // R2 keys the probe cannot reach R2 and fails closed: each reissue counts.
    for (const n of [1, 2]) {
      const r = await start(token, { retryOfAttempt: 1 });
      expect(r.status).toBe(200);
      expect(r.body.attempt).toBe(1);
      expect(r.body.uploadRetries).toBe(HAS_R2 ? 0 : n);
    }
    const stored = (await invite('VI-FLOW-IV-RETRY')).attempts as { startedAt: Timestamp; uploadRetries: number; restartCount: number }[];
    expect(stored).toHaveLength(1);
    expect(stored[0].uploadRetries).toBe(HAS_R2 ? 0 : 2);
    // VER-1: each reissue is counted once, as a restart (no data) or an upload retry, never both.
    expect(stored[0].restartCount).toBe(HAS_R2 ? 2 : 0);
    expect(stored[0].startedAt.toMillis()).toBe(startedAt);
  });

  it('INT-4 (A3): a retry stops once uploadRetries reaches 2', async () => {
    const at = Timestamp.now();
    const rec = (uploadRetries: number) => ({
      questionId: 'q1', attempt: 1, objectKey: 'vi/x/q1/a1.webm', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
      multipart: false, uploadId: null, completeTokenHash: null, startedAt: at, uploadRetries, finalized: false,
    });
    const control = await seedInvite('VI-FLOW-IV-RETRY-1', { status: 'in-progress', attempts: [rec(1)] });
    expect((await start(control, { retryOfAttempt: 1 })).status).toBe(200); // control: one retry left
    const token = await seedInvite('VI-FLOW-IV-RETRY-2', { status: 'in-progress', attempts: [rec(2)] });
    expect(await start(token, { retryOfAttempt: 1 }).then((x) => [x.status, x.body.error])).toEqual([409, 'retry_not_allowed']);
    expect(await start(token, { retryOfAttempt: 2 }).then((x) => [x.status, x.body.error])).toEqual([409, 'retry_not_allowed']);
  });

  it('D-mime: a retry may change mime, audio-only included, as the same attempt with a new key; the allowlist and the kit still apply', async () => {
    const id = 'VI-FLOW-IV-RETRY-MIME';
    const token = await seedInvite(id);
    expect((await start(token)).body.objectKey).toBe(`vi/${id}/q1/a1.webm`);
    const startedAt = ((await invite(id)).attempts as { startedAt: Timestamp }[])[0].startedAt.toMillis();
    const r = await start(token, { retryOfAttempt: 1, mimeType: 'audio/mp4', audioOnly: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ attempt: 1, objectKey: `vi/${id}/q1/a1.m4a` });
    const stored = (await invite(id)).attempts as Json[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ attempt: 1, objectKey: `vi/${id}/q1/a1.m4a`, mimeType: 'audio/mp4', audioOnly: true, finalized: false });
    expect((stored[0].startedAt as Timestamp).toMillis()).toBe(startedAt);
    expect(await start(token, { retryOfAttempt: 1, mimeType: 'video/x-matroska', audioOnly: false }).then((x) => [x.status, x.body.error])).toEqual([400, 'invalid_mime']);
    const noAudio = await seedInvite('VI-FLOW-IV-RETRY-NOAUDIO', { allowAudioOnly: false });
    expect((await start(noAudio)).status).toBe(200);
    expect(await start(noAudio, { retryOfAttempt: 1, mimeType: 'audio/mp4', audioOnly: true }).then((x) => [x.status, x.body.error])).toEqual([400, 'invalid_request']);
  });
});

describe('INT-4 / SEC-3 F11: viFinalizeAnswer cross-checks', () => {
  it('INT-4: a tampered duration or a too-fast finish is 400 tampered', async () => {
    const token = await seedInvite('VI-FLOW-IV-TAMPER');
    const s = await start(token);
    expect(s.status).toBe(200);
    const fin = (durationSec: number) =>
      tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec, sizeBytes: 1000, blurEvents: 0, userAgent: 'vitest' });
    // Control (audit #12, no R2 needed): an honest duration passes the cross-check and goes on to R2.
    // With R2 keys there is no object yet (409 upload_missing); without them the R2 call fails (500).
    await new Promise((r) => setTimeout(r, 300));
    const honest = await fin(0.2);
    expect(honest.body.error).not.toBe('tampered');
    expect(HAS_R2 ? [[409, 'upload_missing']] : [[500, 'server_error']]).toContainEqual([honest.status, honest.body.error]);
    expect(await fin(66).then((x) => [x.status, x.body.error])).toEqual([400, 'tampered']); // max 60 + 5
    expect(await fin(50).then((x) => [x.status, x.body.error])).toEqual([400, 'tampered']); // 50 s answer, finished at once
    expect(await fin(-1).then((x) => [x.status, x.body.error])).toEqual([400, 'tampered']);
    expect((await invite('VI-FLOW-IV-TAMPER')).answers).toEqual([]);
  });
});

// ── Callables: who may call (AC-2, SEC-3 M45-M50) ────────────────────

describe('SEC-3 M45-M50: each callable refuses the wrong caller', () => {
  type Case = { name: string; allow: [string, Json]; deny: string[]; data: Json };
  let cases: Case[];

  beforeAll(async () => {
    await seedInvite('VI-FLOW-IV-CANCEL-OK');
    await seedInvite('VI-FLOW-IV-CANCEL-DENY');
    const submitted = (id: string): Json => ({
      status: 'submitted',
      linkedInterviewId: id,
      answers: [{ questionId: 'q1', attempt: 1, objectKey: `vi/${id}/q1/a1.webm`, mimeType: 'video/webm', durationSec: 30, sizeBytes: 1000, audioOnly: false, lowBandwidth: false, startedAt: Timestamp.now(), submittedAt: Timestamp.now(), blurEvents: 0, uploadRetries: 0, transcript: null }],
    });
    for (const id of ['VI-FLOW-IV-SCORE-MATRIX', 'VI-FLOW-IV-SCORE']) {
      await seedInvite(id, submitted(id));
      await db.collection('Interviews').doc(id).set({ mode: 'async-video', status: 'completed', candidateResponse: 'confirmed', jobId: JOB_SEED, panel: [{ id: REC, name: 'Rita Recruiter' }], panelIds: [REC] });
    }
    await seedInvite('VI-FLOW-IV-RESEND-MATRIX');
    const score = { interviewId: 'VI-FLOW-IV-SCORE-MATRIX', perQuestion: [{ questionId: 'q1', score: 4, comments: '' }], overall: 70, recommendation: 'on-hold', comments: '', submit: false };
    cases = [
      { name: 'createVideoInterviewInvites', allow: [REC, { kitId: KIT, applicationIds: ['VI-FLOW-APP-NONE'], expiresInDays: 7 }], deny: [CAND, HM_OUT, REC_OFF, HM_IN], data: { kitId: KIT, applicationIds: ['VI-FLOW-APP-OK'], expiresInDays: 7 } },
      { name: 'viCancelInvite', allow: [REC, { interviewId: 'VI-FLOW-IV-CANCEL-OK' }], deny: [CAND, HM_OUT, REC_OFF, HM_IN], data: { interviewId: 'VI-FLOW-IV-CANCEL-DENY' } },
      { name: 'viSendReminder', allow: [ADMIN, { interviewIds: ['VI-FLOW-IV-NONE'] }], deny: [CAND, HM_OUT, REC_OFF, HM_IN], data: { interviewIds: ['VI-FLOW-IV-CANCEL-DENY'] } },
      { name: 'viSubmitScore', allow: [HM_IN, score], deny: [CAND, HM_OUT, REC_OFF], data: score },
      { name: 'viPlaybackUrl', allow: [HM_IN, { interviewId: 'VI-FLOW-IV-SCORE-MATRIX', questionId: 'q1' }], deny: [CAND, HM_OUT, REC_OFF], data: { interviewId: 'VI-FLOW-IV-SCORE-MATRIX', questionId: 'q1' } },
      { name: 'viResendMyLink', allow: [CAND, { interviewId: 'VI-FLOW-IV-RESEND-MATRIX' }], deny: [CAND_2, CAND_OFF, HM_OUT, REC_OFF, REC], data: { interviewId: 'VI-FLOW-IV-RESEND-MATRIX' } },
    ];
  });

  it('SEC-3 M45-M50: the right role gets past the gate (positive controls)', async () => {
    const results: Record<string, { result?: Json; error?: { status: string; message: string } }> = {};
    for (const c of cases) results[c.name] = await callable(c.name, c.allow[0], c.allow[1]);
    expect(results.createVideoInterviewInvites.result).toEqual({ created: [], skipped: [{ applicationId: 'VI-FLOW-APP-NONE', reason: 'not-found' }] });
    expect(results.viCancelInvite.result).toEqual({ ok: true, status: 'cancelled' });
    expect(results.viSendReminder.result).toEqual({ sent: [], skipped: [{ interviewId: 'VI-FLOW-IV-NONE', reason: 'not-found' }] });
    expect(results.viSubmitScore.result).toEqual({ ok: true, submitted: false, linkedInterviewId: null });
    expect(String(results.viPlaybackUrl.result?.url)).toContain('X-Amz-Expires=900');
    expect(results.viPlaybackUrl.result?.expiresInSec).toBe(900);
    // Mail is off in the emulator: the candidate passed the gate and failed at the email, and nothing changed.
    expect(results.viResendMyLink.error?.status).toBe('INTERNAL');
    // Audit #6 (Wave 5): the candidate gets plain words; the cause is in the AuditLog entry, for staff.
    expect(results.viResendMyLink.error?.message).toBe('We could not email your link just now. Please try again later, or contact the recruiter.');
    const resendAudit = (await db.collection('AuditLog').where('entityId', '==', 'VI-FLOW-IV-RESEND-MATRIX').get()).docs.map((d) => String(d.data().detail));
    expect(resendAudit.some((t) => t.startsWith('Resend of the video interview link') && t.includes('MAIL_ENABLED'))).toBe(true);
    expect((await invite('VI-FLOW-IV-RESEND-MATRIX')).resendsUsed).toBe(0);
  });

  it('SEC-3 M45-M50: a candidate, an out-of-scope HM and an inactive staff account are refused; nobody signed in is unauthenticated', async () => {
    for (const c of cases) {
      for (const uid of c.deny) {
        const r = await callable(c.name, uid, c.data);
        expect(r.error?.status, `${c.name} as ${uid}`).toBe('PERMISSION_DENIED');
      }
      expect((await callable(c.name, null, c.data)).error?.status, `${c.name} signed out`).toBe('UNAUTHENTICATED');
    }
    // Nothing the refused calls targeted moved.
    expect((await invite('VI-FLOW-IV-CANCEL-DENY')).status).toBe('invited');
    expect((await invite('VI-FLOW-IV-CANCEL-DENY')).remindersSent).toBe(0);
    expect((await invite('VI-FLOW-IV-RESEND-MATRIX')).resendsUsed).toBe(0);
    const review = (await db.doc('VideoInterviews/VI-FLOW-IV-SCORE-MATRIX/staff/review').get()).data() as { scores: Json[] };
    expect(review.scores.map((s) => s.panelistId)).toEqual([HM_IN]); // only the allowed draft
  });

  it('INT-3 (D3): viSubmitScore with submit: true adds the scorer to panelIds and writes scores/{uid}', async () => {
    const before = (await db.doc('Interviews/VI-FLOW-IV-SCORE').get()).data() as Json;
    expect(before.panelIds).toEqual([REC]); // control
    const r = await callable('viSubmitScore', HM_IN, {
      interviewId: 'VI-FLOW-IV-SCORE',
      perQuestion: [{ questionId: 'q1', score: 5, comments: 'Clear.' }],
      overall: 72,
      recommendation: 'recommended',
      comments: 'Strong communicator.',
      submit: true,
    });
    expect(r.result).toEqual({ ok: true, submitted: true, linkedInterviewId: 'VI-FLOW-IV-SCORE' });
    const after = (await db.doc('Interviews/VI-FLOW-IV-SCORE').get()).data() as Json;
    expect(after.panelIds).toEqual([REC, HM_IN]);
    expect(after.panel).toEqual([{ id: REC, name: 'Rita Recruiter' }, { id: HM_IN, name: 'Hana InScope' }]);
    const score = (await db.doc(`Interviews/VI-FLOW-IV-SCORE/scores/${HM_IN}`).get()).data() as Json;
    expect(score).toMatchObject({ panelistId: HM_IN, panelistName: 'Hana InScope', score: 72, comments: 'Strong communicator.' });
    const review = (await db.doc('VideoInterviews/VI-FLOW-IV-SCORE/staff/review').get()).data() as { scores: Json[] };
    expect(review.scores).toHaveLength(1);
    expect(review.scores[0]).toMatchObject({ panelistId: HM_IN, submitted: true, overall: 72 });
    // Resubmitting replaces, never duplicates.
    await callable('viSubmitScore', HM_IN, { interviewId: 'VI-FLOW-IV-SCORE', perQuestion: [], overall: 80, recommendation: 'recommended', comments: '', submit: true });
    expect(((await db.doc('Interviews/VI-FLOW-IV-SCORE').get()).data() as Json).panelIds).toEqual([REC, HM_IN]);
    expect(((await db.doc(`Interviews/VI-FLOW-IV-SCORE/scores/${HM_IN}`).get()).data() as Json).score).toBe(80);
    const audit = (await db.collection('AuditLog').where('entityId', '==', 'VI-FLOW-IV-SCORE').get()).docs.map((d) => d.data());
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expect(audit.every((a) => a.entity === 'VideoInterview' && a.actorId === HM_IN)).toBe(true);
  });

  it('SEC-3 M49: a playback URL is audited each time it is issued', async () => {
    const audit = (await db.collection('AuditLog').where('entityId', '==', 'VI-FLOW-IV-SCORE-MATRIX').where('action', '==', 'view').get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: HM_IN, entity: 'VideoInterview' });
    expect(String(audit[0].detail)).not.toContain('http');
  });
});

// ── Invites with mail off (emulator, AC-4) ───────────────────────────

describe('INT-2 / AC-4: invites through the emulator, MAIL_ENABLED=false', () => {
  it('INT-2: skips terminal, archived, missing and duplicate applications; an unsent invite is cancelled and touches nothing else', async () => {
    const r = await callable('createVideoInterviewInvites', REC, {
      kitId: KIT,
      applicationIds: ['VI-FLOW-APP-OK', 'VI-FLOW-APP-HIRED', 'VI-FLOW-APP-ARCH', 'VI-FLOW-APP-DUP', 'VI-FLOW-APP-GONE'],
      expiresInDays: 7,
    });
    expect(r.error).toBeUndefined();
    const result = r.result as { created: Json[]; skipped: { applicationId: string; reason: string; detail?: string }[] };
    expect(result.created).toEqual([]);
    const reasons = Object.fromEntries(result.skipped.map((s) => [s.applicationId, s.reason]));
    expect(reasons).toEqual({
      'VI-FLOW-APP-OK': 'email-failed',
      'VI-FLOW-APP-HIRED': 'not-eligible',
      'VI-FLOW-APP-ARCH': 'not-eligible',
      'VI-FLOW-APP-DUP': 'already-invited',
      'VI-FLOW-APP-GONE': 'not-found',
    });
    expect(JSON.stringify(r)).not.toContain('/vi/');

    const made = (await db.collection('VideoInterviews').where('applicationId', '==', 'VI-FLOW-APP-OK').where('kitId', '==', KIT).get()).docs.filter(
      (d) => !String(d.id).startsWith('VI-FLOW-')
    );
    expect(made).toHaveLength(1); // control: the invite was written, then cancelled
    const doc = made[0].data();
    expect(doc.status).toBe('cancelled');
    expect(doc.cancelledBy).toEqual({ id: REC, name: 'Rita Recruiter' });
    expect(JSON.stringify(doc.kitSnapshot)).not.toContain('RUBRIC-SECRET');
    const review = (await made[0].ref.collection('staff').doc('review').get()).data() as Json;
    expect(review.rubrics).toEqual({ q1: 'RUBRIC-SECRET-q1', q2: '' });

    const application = (await db.doc('Applications/VI-FLOW-APP-OK').get()).data() as Json;
    expect(application.status).toBe('shortlisted');
    expect(application.statusHistory).toEqual([]);
    const notes = await db.collection('Notifications').where('relatedId', '==', made[0].id).get();
    expect(notes.size).toBe(0);
    const audit = (await db.collection('AuditLog').where('entityId', '==', made[0].id).get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(1);
    expect(String(audit[0].detail)).toContain('not sent and cancelled');
  });
});

describe('INT-2 (audit #11): a reminder whose email fails is rolled back and audited', () => {
  it('audit #11: mail off: skipped email-failed, the earlier link still works, the count is restored, and an AuditLog entry records it', async () => {
    const token = await seedInvite('VI-FLOW-IV-REMIND-FAIL');
    const r = await callable('viSendReminder', REC, { interviewIds: ['VI-FLOW-IV-REMIND-FAIL'] });
    expect(r.result?.sent).toEqual([]);
    expect((r.result?.skipped as Json[])[0]).toMatchObject({ interviewId: 'VI-FLOW-IV-REMIND-FAIL', reason: 'email-failed' });
    expect((await tokenCall('viSession', token)).status).toBe(200); // the earlier link was restored
    const doc = await invite('VI-FLOW-IV-REMIND-FAIL');
    expect(doc.tokenHash).toBe(sha(token));
    expect(doc.remindersSent).toBe(0);
    const audit = (await db.collection('AuditLog').where('entityId', '==', 'VI-FLOW-IV-REMIND-FAIL').get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: REC, action: 'update', entity: 'VideoInterview' });
    expect(String(audit[0].detail)).toContain('not sent');
    expect(String(audit[0].detail)).toContain('earlier one restored');
    expect(String(audit[0].detail)).not.toContain('/vi/');
  });
});

// ── Mail-on paths, in-process with the fake SMTP server ──────────────

describe('INT-2 / AC-3: the link goes only to the inbox (in-process, fake SMTP)', () => {
  it('INT-2: a successful invite emails the link, stores only its hash, and writes the timeline, a linkless notice and an audit entry', async () => {
    const before = mails.length;
    const out = await runAs('createVideoInterviewInvites', REC, 'recruiter', { kitId: KIT, applicationIds: ['VI-FLOW-APP-MAIL'], expiresInDays: 3, extendedTime: true, message: 'Looking forward <b>to it</b>' });
    expect(out.skipped).toEqual([]);
    const created = out.created as { interviewId: string; applicationId: string; candidateEmail: string }[];
    expect(created).toHaveLength(1);
    expect(Object.keys(created[0]).sort()).toEqual(['applicationId', 'candidateEmail', 'interviewId']);
    expect(JSON.stringify(out)).not.toContain('/vi/');

    expect(mails.length).toBe(before + 1);
    const tokens = linkTokens(mails[mails.length - 1]);
    expect(tokens).toHaveLength(1);
    expect(decodeMail(mails[mails.length - 1])).toContain('Looking forward &lt;b&gt;to it&lt;/b&gt;');
    const id = created[0].interviewId;
    const doc = await invite(id);
    expect(doc.tokenHash).toBe(sha(tokens[0]));
    expect(doc.status).toBe('invited');
    expect(doc.extendedTime).toBe(true);

    const app2 = (await db.doc('Applications/VI-FLOW-APP-MAIL').get()).data() as { status: string; statusHistory: Json[] };
    expect(app2.status).toBe('interview');
    expect(app2.statusHistory).toHaveLength(1);
    expect(app2.statusHistory[0]).toMatchObject({ status: 'interview', byId: REC, comment: 'Video interview invited' });
    const notes = (await db.collection('Notifications').where('relatedId', '==', id).get()).docs.map((d) => d.data());
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: CAND, type: 'interview', emailStatus: 'skipped', createdById: REC, read: false });
    expect(String(notes[0].body)).toBe("We've emailed you a link to your video interview for Field Engineer.");
    const audit = (await db.collection('AuditLog').where('entityId', '==', id).get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: REC, action: 'create', entity: 'VideoInterview' });

    // The emailed link works against the real endpoint.
    const s = await tokenCall('viSession', tokens[0]);
    expect(s.status).toBe(200);
    expect(s.body.interviewId).toBe(id);
  });

  it('INT-2 (M47): a reminder before recording rotates the token; mid-recording it sends no link; at most 2', async () => {
    const oldToken = await seedInvite('VI-FLOW-IV-REMIND', { candidateEmail: 'remind@example.test' });
    const r1 = await runAs('viSendReminder', REC, 'recruiter', { interviewIds: ['VI-FLOW-IV-REMIND'] });
    expect(r1).toEqual({ sent: [{ interviewId: 'VI-FLOW-IV-REMIND', remindersSent: 1, newLink: true }], skipped: [] });
    const sent = mailsTo('remind@example.test');
    const newToken = linkTokens(sent[sent.length - 1])[0];
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(oldToken);
    expect((await tokenCall('viSession', newToken)).status).toBe(200); // control
    expect((await tokenCall('viSession', oldToken)).status).toBe(401);

    const progressToken = await seedInvite('VI-FLOW-IV-REMIND-PROG', { status: 'in-progress', candidateEmail: 'progress@example.test' });
    const r2 = await runAs('viSendReminder', ADMIN, 'admin', { interviewIds: ['VI-FLOW-IV-REMIND-PROG'] });
    expect(r2.sent).toEqual([{ interviewId: 'VI-FLOW-IV-REMIND-PROG', remindersSent: 1, newLink: false }]);
    const progMail = mailsTo('progress@example.test');
    expect(progMail).toHaveLength(1);
    expect(decodeMail(progMail[0])).toContain('Carry on with the link you already have');
    expect(linkTokens(progMail[0])).toEqual([]);
    expect((await tokenCall('viSession', progressToken)).status).toBe(200);

    await runAs('viSendReminder', REC, 'recruiter', { interviewIds: ['VI-FLOW-IV-REMIND'] });
    const r3 = await runAs('viSendReminder', REC, 'recruiter', { interviewIds: ['VI-FLOW-IV-REMIND', 'VI-FLOW-IV-DONE'] });
    expect(r3).toEqual({ sent: [], skipped: [{ interviewId: 'VI-FLOW-IV-REMIND', reason: 'limit-reached' }, { interviewId: 'VI-FLOW-IV-DONE', reason: 'not-open' }] });
    expect((await invite('VI-FLOW-IV-REMIND')).remindersSent).toBe(2);
  });

  it('INT-2 (M50): the candidate can resend their own link 3 times, then resource-exhausted', async () => {
    const t0 = await seedInvite('VI-FLOW-IV-RESEND', { candidateEmail: 'resend@example.test', status: 'in-progress' });
    for (const left of [2, 1, 0]) {
      expect(await runAs('viResendMyLink', CAND, 'candidate', { interviewId: 'VI-FLOW-IV-RESEND' })).toEqual({ ok: true, resendsRemaining: left });
    }
    expect((await tokenCall('viSession', t0)).status).toBe(401); // rotated even mid-recording (the candidate asked)
    const latest = linkTokens(mailsTo('resend@example.test').slice(-1)[0])[0];
    expect((await tokenCall('viSession', latest)).status).toBe(200);
    await expect(runAs('viResendMyLink', CAND, 'candidate', { interviewId: 'VI-FLOW-IV-RESEND' })).rejects.toMatchObject({ code: 'resource-exhausted' });
    await expect(runAs('viResendMyLink', CAND_2, 'candidate', { interviewId: 'VI-FLOW-IV-RESEND' })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('AC-10: the sweeper expires open invites past their deadline (never submitted ones), notifies each inviter once, and sends due reminders', async () => {
    const past = Timestamp.fromMillis(Date.now() - 3600_000);
    const sweepBy = { createdBy: { id: SWEEP_REC, name: 'Sam Sweep' } };
    await seedInvite('VI-FLOW-SWEEP-OLD-1', { ...sweepBy, expiresAt: past });
    await seedInvite('VI-FLOW-SWEEP-OLD-2', { ...sweepBy, status: 'in-progress', expiresAt: past });
    await seedInvite('VI-FLOW-SWEEP-DONE', { ...sweepBy, status: 'submitted', expiresAt: past });
    await seedInvite('VI-FLOW-SWEEP-SOON', {
      ...sweepBy,
      candidateEmail: 'sweep-soon@example.test',
      invitedAt: Timestamp.fromMillis(Date.now() - 6 * DAY),
      expiresAt: Timestamp.fromMillis(Date.now() + 47 * 3600_000),
    });
    await seedInvite('VI-FLOW-SWEEP-LATER', { ...sweepBy, expiresAt: Timestamp.fromMillis(Date.now() + 5 * DAY) });
    // Due only by the second run: its positive control.
    await seedInvite('VI-FLOW-SWEEP-NEXT', { ...sweepBy, expiresAt: Timestamp.fromMillis(Date.now() + 30 * 60_000) });

    const r = await fnVi.sweepVideoInterviews(new Date());
    expect(r.expired).toEqual(expect.arrayContaining(['VI-FLOW-SWEEP-OLD-1', 'VI-FLOW-SWEEP-OLD-2']));
    expect(r.reminded).toContain('VI-FLOW-SWEEP-SOON');
    expect((await invite('VI-FLOW-SWEEP-OLD-1')).status).toBe('expired');
    expect((await invite('VI-FLOW-SWEEP-OLD-2')).status).toBe('expired');
    expect((await invite('VI-FLOW-SWEEP-DONE')).status).toBe('submitted');
    expect((await invite('VI-FLOW-SWEEP-LATER')).remindersSent).toBe(0);
    expect((await invite('VI-FLOW-SWEEP-SOON')).remindersSent).toBe(1);
    expect(linkTokens(mailsTo('sweep-soon@example.test')[0])).toHaveLength(1);
    const notices = (await db.collection('Notifications').where('userId', '==', SWEEP_REC).get()).docs.map((d) => d.data());
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('Video interviews expired: 2');

    expect((await invite('VI-FLOW-SWEEP-NEXT')).status).toBe('invited');

    // A second run an hour later expires what became due (control) and repeats nothing.
    const again = await fnVi.sweepVideoInterviews(new Date(Date.now() + 3600_000));
    expect(again.expired).toContain('VI-FLOW-SWEEP-NEXT');
    expect((await invite('VI-FLOW-SWEEP-NEXT')).status).toBe('expired');
    expect(again.expired).not.toContain('VI-FLOW-SWEEP-OLD-1');
    expect(again.reminded).not.toContain('VI-FLOW-SWEEP-SOON');
  });
});

describe('INT-2 / VI5.0 (Maina 2026-12-11): the sweeper submits an expired interview with answers as partial', () => {
  const kept = (questionId: string): Json => ({
    questionId, attempt: 1, objectKey: `vi/X/${questionId}/a1.webm`, mimeType: 'video/webm', durationSec: 30, sizeBytes: 1000, audioOnly: false,
    lowBandwidth: false, startedAt: Timestamp.fromMillis(Date.now() - 2 * 3600_000), submittedAt: Timestamp.fromMillis(Date.now() - 2 * 3600_000), blurEvents: 0, uploadRetries: 0, etag: null, transcript: null,
  });
  const openUpload = (questionId: string): Json => ({
    questionId, attempt: 1, objectKey: `vi/X/${questionId}/a1.webm`, mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
    multipart: true, uploadId: 'VI-FLOW-UPLOAD-OPEN', completeTokenHash: 'x', startedAt: Timestamp.fromMillis(Date.now() - 2 * 3600_000), uploadRetries: 0, finalized: false,
  });

  it('INT-2 / VI5.0: past the deadline, one answer of three submits as partial (Interview, history, notices, flag); none expires as before', async () => {
    const past = Timestamp.fromMillis(Date.now() - 3600_000);
    const by = { createdBy: { id: REC, name: 'Rita Recruiter' } };
    const PART = 'VI-FLOW-SWEEP-PARTIAL';
    const NONE = 'VI-FLOW-SWEEP-NOANSWER';
    await seedInvite(PART, {
      ...by, status: 'in-progress', expiresAt: past, kitSnapshot: SNAPSHOT_3x3, answers: [kept('r1')],
      attempts: [{ ...openUpload('r1'), multipart: false, uploadId: null, finalized: true }, openUpload('r2')],
    });
    await seedInvite(NONE, { ...by, status: 'in-progress', expiresAt: past, kitSnapshot: SNAPSHOT_3x3, attempts: [openUpload('r1')] });

    const r = await fnVi.sweepVideoInterviews(new Date());
    expect(r.submittedPartial).toContain(PART);
    expect(r.expired).toContain(NONE);
    expect(r.expired).not.toContain(PART);

    // Partial branch: the same submission viSkipQuestion writes.
    const d = await invite(PART);
    expect(d).toMatchObject({ status: 'submitted', expiredBeforeFinishing: true, notAnsweredQuestionIds: ['r2', 'r3'], linkedInterviewId: PART });
    expect(d.submittedAt).toBeTruthy();
    const iv = (await db.doc(`Interviews/${PART}`).get()).data() as Json;
    expect(iv).toMatchObject({ mode: 'async-video', status: 'completed', videoInterviewId: PART, panelIds: [REC] });
    expect(((await db.doc(`Interviews/${PART}/staff/details`).get()).data() as Json).questions).toEqual(['Q1', 'Q2', 'Q3']);
    const label = '(partial: expired before finishing, 1 of 3 answered)';
    const notes = (await db.collection('Notifications').where('relatedId', '==', PART).get()).docs.map((n) => n.data());
    expect(notes.map((n) => n.userId).sort()).toEqual([CAND, REC].sort());
    expect(notes.find((n) => n.userId === REC)?.body).toContain(label);
    expect(notes.find((n) => n.userId === CAND)?.body).toContain('The 1 of 3 answers you recorded have been sent');
    const app = (await db.doc('Applications/VI-FLOW-APP-OK').get()).data() as { statusHistory?: Json[] };
    expect((app.statusHistory || []).some((h) => h.comment === `Video interview submitted ${label}`)).toBe(true);
    const audit = (await db.collection('AuditLog').where('entityId', '==', PART).get()).docs.map((a) => a.data());
    expect(audit.some((a) => String(a.detail).startsWith('Submitted at the deadline:') && a.actorId === 'system:vi-sweeper')).toBe(true);

    // No-answer branch: expired exactly as before. Positive control above (PART's Interview exists) before the absence below.
    const n = await invite(NONE);
    expect(n.status).toBe('expired');
    expect(n.expiredBeforeFinishing).toBeUndefined();
    expect(n.notAnsweredQuestionIds).toBeUndefined();
    expect((await db.doc(`Interviews/${NONE}`).get()).exists).toBe(false);
    // Its only notice is the inviter's existing "expired" digest; the candidate is told nothing.
    const noneNotes = (await db.collection('Notifications').where('relatedId', '==', NONE).get()).docs.map((x) => x.data());
    expect(noneNotes.map((x) => [x.userId, String(x.title).startsWith('Video interviews expired')])).toEqual([[REC, true]]);

    // A second run touches neither.
    const again = await fnVi.sweepVideoInterviews(new Date(Date.now() + 3600_000));
    expect([...again.expired, ...again.submittedPartial]).not.toContain(PART);
    expect((await invite(PART)).status).toBe('submitted');
  });

  it('INT-2 / VI5.0: a candidate who opens the link after the deadline, before the sweep, gets 410 and the answers still go in as partial', async () => {
    const id = 'VI-FLOW-EXPIRE-ON-OPEN';
    const token = await seedInvite(id, {
      status: 'in-progress', expiresAt: Timestamp.fromMillis(Date.now() - 60_000), kitSnapshot: SNAPSHOT_3x3, answers: [kept('r1'), kept('r2')],
      attempts: [{ ...openUpload('r1'), multipart: false, uploadId: null, finalized: true }, { ...openUpload('r2'), multipart: false, uploadId: null, finalized: true }],
    });
    const r = await tokenCall('viSession', token);
    expect(r.status).toBe(410);
    expect(r.body).toEqual({ error: 'expired' });
    expect(await invite(id)).toMatchObject({ status: 'submitted', expiredBeforeFinishing: true, notAnsweredQuestionIds: ['r3'] });
    expect((await db.doc(`Interviews/${id}`).get()).exists).toBe(true);
    // Audit #4 (Wave 5): the same AuditLog entry the sweep writes, by the deadline actor.
    const audit = (await db.collection('AuditLog').where('entityId', '==', id).get()).docs.map((a) => a.data());
    expect(audit.map((a) => [a.actorId, String(a.detail).split(':')[0]])).toEqual([['system:vi-deadline', 'Submitted at the deadline']]);
  });

  // Audit #11 (Wave 5): the other token endpoints meet the deadline the same way.
  it('INT-2 / VI5.0: viStartAnswer after the deadline with an answer kept: 410, submitted as partial, audited', async () => {
    const id = 'VI-FLOW-EXPIRE-ON-START';
    const token = await seedInvite(id, {
      status: 'in-progress', expiresAt: Timestamp.fromMillis(Date.now() - 60_000), kitSnapshot: SNAPSHOT_3x3, answers: [kept('r1')],
      attempts: [{ ...openUpload('r1'), multipart: false, uploadId: null, finalized: true }],
    });
    const r = await start(token, { questionId: 'r2' });
    expect(r.status).toBe(410);
    expect(await invite(id)).toMatchObject({ status: 'submitted', expiredBeforeFinishing: true, notAnsweredQuestionIds: ['r2', 'r3'] });
    expect((await invite(id)).attempts).toHaveLength(1); // no attempt was opened for r2
    const audit = (await db.collection('AuditLog').where('entityId', '==', id).get()).docs.map((a) => a.data());
    expect(audit.some((a) => a.actorId === 'system:vi-deadline' && String(a.detail).startsWith('Submitted at the deadline:'))).toBe(true);
  });

  it('INT-2 / VI5.0: viSkipQuestion after the deadline with nothing kept: 410 and expired as before, audited', async () => {
    const id = 'VI-FLOW-EXPIRE-ON-SKIP';
    const token = await seedInvite(id, { status: 'opened', expiresAt: Timestamp.fromMillis(Date.now() - 60_000), kitSnapshot: SNAPSHOT_3x3 });
    const r = await tokenCall('viSkipQuestion', token, { questionId: 'r1' }, { Origin: ORIGIN });
    expect(r.status).toBe(410);
    const d = await invite(id);
    expect(d.status).toBe('expired');
    expect(d.notAnsweredQuestionIds).toBeUndefined();
    const audit = (await db.collection('AuditLog').where('entityId', '==', id).get()).docs.map((a) => a.data());
    expect(audit.some((a) => a.actorId === 'system:vi-deadline' && String(a.detail).startsWith('Expired:'))).toBe(true);
  });

  it('INT-2 / VI5.0 (audit #1): the deadline passes between the finalize pre-check and its write: 410, the late answer is not kept, the rest is submitted as partial', async () => {
    const id = 'VI-FLOW-EXPIRE-ON-COMMIT';
    const late = { ...openUpload('r2'), multipart: false, uploadId: null };
    const token = await seedInvite(id, {
      status: 'in-progress', expiresAt: Timestamp.fromMillis(Date.now() - 1000), kitSnapshot: SNAPSHOT_3x3, answers: [kept('r1')],
      attempts: [{ ...openUpload('r1'), multipart: false, uploadId: null, finalized: true }, late],
    });
    const ref = fDb.collection('VideoInterviews').doc(id);
    await expect(fnVi.commitFinalize(ref, sha(token), { questionId: 'r2', attempt: 1, durationSec: 30, blurEvents: 0, userAgent: 'late' }, late, 1000))
      .rejects.toMatchObject({ status: 410, code: 'expired' });
    const d = await invite(id);
    expect(d).toMatchObject({ status: 'submitted', expiredBeforeFinishing: true, notAnsweredQuestionIds: ['r2', 'r3'] });
    expect((d.answers as Json[]).map((a) => a.questionId)).toEqual(['r1']);
    expect(d.userAgent).toBeUndefined();
    expect((await db.doc(`Interviews/${id}`).get()).exists).toBe(true);
  });
});

describe('INT-4 (audit #1): a repeated finalize of a kept attempt, over HTTP', () => {
  const finalized: Json = {
    questionId: 'q1', attempt: 1, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
    multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.fromMillis(Date.now() - 60_000), uploadRetries: 0, finalized: true,
  };
  const kept: Json = {
    questionId: 'q1', attempt: 1, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', durationSec: 30, sizeBytes: 1000, audioOnly: false,
    lowBandwidth: false, startedAt: Timestamp.fromMillis(Date.now() - 60_000), submittedAt: Timestamp.fromMillis(Date.now() - 1000), blurEvents: 0, uploadRetries: 0, transcript: null,
  };
  const repeat = (token: string) =>
    tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 30, sizeBytes: 1000, blurEvents: 0, userAgent: 'repeat' });

  it('audit #1: repeating the finalize of a kept answer that was not the last gives 200 with the counts', async () => {
    const token = await seedInvite('VI-FLOW-IV-REPEAT', { status: 'in-progress', attempts: [finalized], answers: [kept] });
    const r = await repeat(token);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, answeredCount: 1, totalQuestions: 2, allAnswered: false, submitted: false });
    expect((await invite('VI-FLOW-IV-REPEAT')).answers).toHaveLength(1);
  });

  it('audit #1: repeating the finalize of the last answer gives 409 already_submitted, never upload_missing', async () => {
    const token = await seedInvite('VI-FLOW-IV-REPEAT-LAST', { status: 'submitted', kitSnapshot: [SNAPSHOT[0]], attempts: [finalized], answers: [kept] });
    expect((await tokenCall('viSession', token)).body.status).toBe('submitted'); // control: the token resolves
    const r = await repeat(token);
    expect([r.status, r.body.error]).toEqual([409, 'already_submitted']);
  });
});

describe('INT-4 (audit #2): two finalizes racing on one attempt (in-process, deterministic)', () => {
  // The losing finalize's pre-check saw the attempt unfinalized; by the time its
  // transaction runs, the winner has finalized and kept it. commitFinalize is
  // called with exactly that pair: the record the pre-check saw, and the stored state.
  const attempt = (finalized: boolean): Json => ({
    questionId: 'q1', attempt: 1, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
    multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.fromMillis(Date.now() - 60_000), uploadRetries: 0, finalized,
  });
  const kept: Json = {
    questionId: 'q1', attempt: 1, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', durationSec: 30, sizeBytes: 1000, audioOnly: false,
    lowBandwidth: false, startedAt: Timestamp.fromMillis(Date.now() - 60_000), submittedAt: Timestamp.fromMillis(Date.now() - 1000), blurEvents: 0, uploadRetries: 0, transcript: null,
  };
  const req = { questionId: 'q1', attempt: 1, durationSec: 30, blurEvents: 0, userAgent: 'race' };
  const ref = (id: string) => fDb.collection('VideoInterviews').doc(id);

  it('audit #2: control: an unfinalized attempt is written by the transaction', async () => {
    const token = await seedInvite('VI-FLOW-IV-RACE-CTRL', { status: 'in-progress', attempts: [attempt(false)] });
    const out = await fnVi.commitFinalize(ref('VI-FLOW-IV-RACE-CTRL'), sha(token), req, attempt(false), 1000);
    expect(out).toEqual({ ok: true, answeredCount: 1, totalQuestions: 2, allAnswered: false, submitted: false });
    expect(((await invite('VI-FLOW-IV-RACE-CTRL')).answers as Json[])[0]).toMatchObject({ questionId: 'q1', attempt: 1, sizeBytes: 1000 });
    expect((await invite('VI-FLOW-IV-RACE-CTRL')).userAgent).toBe('race');
  });

  it('audit #2: the losing transaction answers 200 with the counts, never 409 upload_missing, and writes nothing', async () => {
    const token = await seedInvite('VI-FLOW-IV-RACE', { status: 'in-progress', attempts: [attempt(true)], answers: [kept] });
    const before = await invite('VI-FLOW-IV-RACE');
    const out = await fnVi.commitFinalize(ref('VI-FLOW-IV-RACE'), sha(token), req, attempt(false), 1000);
    expect(out).toEqual({ ok: true, answeredCount: 1, totalQuestions: 2, allAnswered: false, submitted: false });
    const after = await invite('VI-FLOW-IV-RACE');
    expect(after.answers).toEqual(before.answers);
    expect(after.userAgent).toBeUndefined();
  });

  it('audit #1/#2: when the winner completed the interview, the loser gets 409 already_submitted, never upload_missing', async () => {
    const token = await seedInvite('VI-FLOW-IV-RACE-LAST', { status: 'submitted', kitSnapshot: [SNAPSHOT[0]], attempts: [attempt(true)], answers: [kept] });
    await expect(fnVi.commitFinalize(ref('VI-FLOW-IV-RACE-LAST'), sha(token), req, attempt(false), 1000)).rejects.toMatchObject({ status: 409, code: 'already_submitted' });
  });
});

describe('VI-1 (VER-1, audit #3): the kept answer carries the restarts, without R2 (in-process commitFinalize)', () => {
  const rec = (attempt: number, finalized: boolean, extra: Json = {}): Json => ({
    questionId: 'q1', attempt, objectKey: `vi/X/q1/a${attempt}.webm`, mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
    multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.fromMillis(Date.now() - 60_000), uploadRetries: 0, finalized, ...extra,
  });
  const req = (attempt: number) => ({ questionId: 'q1', attempt, durationSec: 30, blurEvents: 0, userAgent: 'ver1' });
  const ref = (id: string) => fDb.collection('VideoInterviews').doc(id);
  const kept = async (id: string) => ((await invite(id)).answers as Json[]).find((a) => a.questionId === 'q1');

  it('VI-1 (VER-1): restarts on every attempt of the question are summed onto the kept answer', async () => {
    // Attempt 1 restarted twice and then retaken; attempt 2 restarted once and kept.
    const attempts = [rec(1, false, { restartCount: 2 }), rec(2, false, { restartCount: 1 }), { ...rec(1, false, { restartCount: 9 }), questionId: 'q2', objectKey: 'vi/X/q2/a1.webm' }];
    const token = await seedInvite('VI-FLOW-IV-RESTART-SUM', { status: 'in-progress', attempts });
    await fnVi.commitFinalize(ref('VI-FLOW-IV-RESTART-SUM'), sha(token), req(2), attempts[1], 1000);
    expect(await kept('VI-FLOW-IV-RESTART-SUM')).toMatchObject({ attempt: 2, restarts: 3, uploadRetries: 0 });
  });

  it('VI-1 (VER-1): an attempt record from before VER-1 (no restartCount) gives restarts: 0', async () => {
    const attempts = [rec(1, false)];
    const token = await seedInvite('VI-FLOW-IV-RESTART-OLD', { status: 'in-progress', attempts });
    await fnVi.commitFinalize(ref('VI-FLOW-IV-RESTART-OLD'), sha(token), req(1), attempts[0], 1000);
    const answer = await kept('VI-FLOW-IV-RESTART-OLD');
    expect(answer).toMatchObject({ attempt: 1, sizeBytes: 1000 }); // control: the answer was written
    expect(answer?.restarts).toBe(0);
  });
});

describe('VI-PARTIAL (AC-19, D-partial 2026-12-11): viSkipQuestion over HTTP', () => {
  const at = (questionId: string, attempt: number, over: Json = {}): Json => ({
    questionId, attempt, objectKey: `vi/X/${questionId}/a${attempt}.webm`, mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
    multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.fromMillis(Date.now() - 60_000), uploadRetries: 0, finalized: false, ...over,
  });
  const keptQ1: Json = {
    questionId: 'q1', attempt: 1, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', durationSec: 30, sizeBytes: 1000, audioOnly: false,
    lowBandwidth: false, startedAt: Timestamp.fromMillis(Date.now() - 60_000), submittedAt: Timestamp.fromMillis(Date.now() - 1000), blurEvents: 0, uploadRetries: 0, etag: null, transcript: null,
  };
  const skip = (token: string, questionId: string) => tokenCall('viSkipQuestion', token, { questionId }, { Origin: ORIGIN });

  it('VI-PARTIAL: a question with attempts left cannot be skipped (409 attempts_remaining) and nothing changes', async () => {
    const token = await seedInvite('VI-FLOW-IV-SKIP-EARLY', { status: 'in-progress', attempts: [at('q1', 1)] });
    expect((await tokenCall('viSession', token)).status).toBe(200); // positive control: the token works
    const r = await skip(token, 'q1'); // q1 allows 3 attempts; 1 issued
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: 'attempts_remaining' });
    const d = await invite('VI-FLOW-IV-SKIP-EARLY');
    expect(d.status).toBe('in-progress');
    expect(d.notAnsweredQuestionIds).toBeUndefined();
  });

  it('VI-PARTIAL: skipping a used-up question with others still open marks it and leaves the interview open', async () => {
    const token = await seedInvite('VI-FLOW-IV-SKIP-OPEN', { status: 'in-progress', attempts: [at('q2', 1, { uploadRetries: 2 })] });
    const r = await skip(token, 'q2');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, answeredCount: 0, totalQuestions: 2, allAnswered: false, submitted: false });
    const d = await invite('VI-FLOW-IV-SKIP-OPEN');
    expect(d.status).toBe('in-progress');
    expect(d.notAnsweredQuestionIds).toEqual(['q2']);
    const session = await tokenCall('viSession', token);
    const progress = (session.body.progress as Json[]).map((p) => [p.questionId, p.notAnswered]);
    expect(progress).toEqual([['q1', false], ['q2', true]]);
    expect((await skip(token, 'q2')).body).toMatchObject({ ok: true, submitted: false }); // repeat: a no-op
    expect((await invite('VI-FLOW-IV-SKIP-OPEN')).notAnsweredQuestionIds).toEqual(['q2']);
  });

  it('VI-PARTIAL: skipping the last open question submits the interview as partial: the Interview link, history and both notices', async () => {
    const id = 'VI-FLOW-IV-SKIP-LAST';
    const token = await seedInvite(id, { status: 'in-progress', answers: [keptQ1], attempts: [at('q1', 1, { finalized: true }), at('q2', 1, { uploadRetries: 2 })] });
    const r = await skip(token, 'q2');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, answeredCount: 1, totalQuestions: 2, allAnswered: false, submitted: true });
    const d = await invite(id);
    expect(d).toMatchObject({ status: 'submitted', notAnsweredQuestionIds: ['q2'], linkedInterviewId: id });
    expect(d.submittedAt).toBeTruthy();
    const iv = (await db.doc(`Interviews/${id}`).get()).data() as Json;
    expect(iv).toMatchObject({ mode: 'async-video', status: 'completed', videoInterviewId: id });
    const notes = (await db.collection('Notifications').where('relatedId', '==', id).get()).docs.map((n) => n.data());
    expect(notes.map((n) => n.userId).sort()).toEqual([CAND, REC].sort());
    expect(notes.find((n) => n.userId === REC)?.body).toContain('(partial, 1 of 2 answered)');
    const app = (await db.doc('Applications/VI-FLOW-APP-OK').get()).data() as { statusHistory?: Json[] };
    expect((app.statusHistory || []).some((h) => h.comment === 'Video interview submitted (partial, 1 of 2 answered)')).toBe(true);
    // Submitted: the link shows completion and takes nothing more.
    expect((await tokenCall('viSession', token)).body).toMatchObject({ status: 'submitted' });
    expect((await skip(token, 'q2')).body).toEqual({ error: 'already_submitted' });
  });

  it('VI-PARTIAL / AC-20: a not-answered question cannot be scored; a draft remembers an unchosen recommendation, which cannot be submitted', async () => {
    const id = 'VI-FLOW-IV-SKIP-LAST';
    const card = { interviewId: id, perQuestion: [{ questionId: 'q1', score: 4, comments: '' }], overall: 75, recommendation: 'on-hold', comments: '' };
    const draft = await callable('viSubmitScore', REC, { ...card, submit: false, recommendationChosen: false });
    expect(draft.result).toMatchObject({ ok: true, submitted: false }); // positive control: q1 alone is a valid scorecard
    const entry = ((await db.doc(`VideoInterviews/${id}/staff/review`).get()).data() as { scores: Json[] }).scores.find((e) => e.panelistId === REC);
    expect(entry).toMatchObject({ recommendation: 'on-hold', recommendationChosen: false, submitted: false });
    const unchosen = await callable('viSubmitScore', REC, { ...card, submit: true, recommendationChosen: false });
    expect(unchosen.error?.status).toBe('INVALID_ARGUMENT');
    expect(unchosen.error?.message).toMatch(/Choose a recommendation/);
    const q2 = await callable('viSubmitScore', REC, { ...card, perQuestion: [...card.perQuestion, { questionId: 'q2', score: 3, comments: '' }], submit: false });
    expect(q2.error?.status).toBe('INVALID_ARGUMENT');
    expect(q2.error?.message).toMatch(/unanswered/);
    const chosen = await callable('viSubmitScore', REC, { ...card, recommendation: 'recommended', submit: true, recommendationChosen: true });
    expect(chosen.result).toMatchObject({ ok: true, submitted: true });
    const after = ((await db.doc(`VideoInterviews/${id}/staff/review`).get()).data() as { scores: Json[] }).scores.find((e) => e.panelistId === REC);
    expect(after).toMatchObject({ recommendation: 'recommended', recommendationChosen: true, submitted: true });
  });
});

describe('AC-3: after every mail-on path', () => {
  it('AC-3: no Firestore document anywhere holds a /vi/ link or a raw token', async () => {
    const cols = ['VideoInterviews', 'Notifications', 'AuditLog', 'Applications', 'Interviews', 'VideoKits'];
    let scanned = 0;
    let sawInvite = false;
    for (const c of cols) {
      for (const d of (await db.collection(c).get()).docs) {
        scanned++;
        const text = JSON.stringify(d.data());
        if (c === 'VideoInterviews' && d.data().tokenHash) sawInvite = true;
        expect(text, `${c}/${d.id}`).not.toContain('/vi/');
        for (const m of mails) for (const t of linkTokens(m)) expect(text, `${c}/${d.id}`).not.toContain(t);
      }
    }
    expect(scanned).toBeGreaterThan(20); // control: the scan read real data
    expect(sawInvite).toBe(true);
  });
});

// ── Real R2 round trips (autumhire-v1-dev), only with functions/.secret.local ──

if (!HAS_R2) {
  console.warn('VI-R2: functions/.secret.local is absent, so the R2 round-trip tests are SKIPPED (the emulator has no R2 keys).');
}

describe.skipIf(!HAS_R2)('VI-R2: real round trips against the dev bucket', () => {
  async function putPart(url: string, bytes: Buffer) {
    const res = await fetch(url, { method: 'PUT', body: bytes });
    return { status: res.status, etag: res.headers.get('etag') };
  }

  it('VI-R2-1: session, multipart start, 2 parts, finalize (HeadObject size), playback GET returns the bytes, and the Interviews link is created', async () => {
    const id = 'VI-FLOW-R2-ROUNDTRIP';
    const token = await seedInvite(id, { kitSnapshot: [SNAPSHOT[0]], applicationId: 'VI-FLOW-APP-OK' });
    expect((await tokenCall('viSession', token)).status).toBe(200);
    const s = await start(token, { multipart: true });
    expect(s.status).toBe(200);
    const partUrls = s.body.partUrls as string[];
    expect(partUrls.length).toBe(5); // partUrlCount(60) = ceil(2.43) + 2
    expect(s.body.partSizeBytes).toBe(5 * 1024 * 1024);
    const bytes = crypto.randomBytes(5 * 1024 * 1024 + 4096);
    const p1 = await putPart(partUrls[0], bytes.subarray(0, 5 * 1024 * 1024));
    const p2 = await putPart(partUrls[1], bytes.subarray(5 * 1024 * 1024));
    expect([p1.status, p2.status]).toEqual([200, 200]);
    expect(p1.etag && p2.etag).toBeTruthy();
    await new Promise((r) => setTimeout(r, 600)); // AC-7: 1 s answer needs >= 0.5 s since start
    const fin = await tokenCall('viFinalizeAnswer', token, {
      questionId: 'q1', attempt: 1, durationSec: 1, sizeBytes: bytes.length, blurEvents: 2, userAgent: 'vitest',
      uploadId: s.body.uploadId, completeToken: s.body.completeToken,
      parts: [{ partNumber: 1, etag: p1.etag }, { partNumber: 2, etag: p2.etag }],
    });
    expect(fin.status).toBe(200);
    expect(fin.body).toEqual({ ok: true, answeredCount: 1, totalQuestions: 1, allAnswered: true, submitted: true });

    const doc = await invite(id);
    expect(doc.status).toBe('submitted');
    expect(doc.linkedInterviewId).toBe(id);
    const answer = (doc.answers as Json[])[0];
    expect(answer).toMatchObject({ questionId: 'q1', attempt: 1, sizeBytes: bytes.length, blurEvents: 2, uploadRetries: 0, objectKey: `vi/${id}/q1/a1.webm` });

    const iv = (await db.doc(`Interviews/${id}`).get()).data() as Json;
    expect(iv).toMatchObject({ mode: 'async-video', status: 'completed', candidateResponse: 'confirmed', videoInterviewId: id, panelIds: [REC], scheduledById: REC, durationMinutes: 1 });
    expect(iv.questions).toBeUndefined();
    expect(((await db.doc(`Interviews/${id}/staff/details`).get()).data() as Json).questions).toEqual(['Tell us about yourself.']);
    const history = ((await db.doc('Applications/VI-FLOW-APP-OK').get()).data() as { statusHistory: Json[] }).statusHistory;
    expect(history.some((h) => h.comment === 'Video interview submitted' && h.status === 'shortlisted')).toBe(true);

    const play = await callable('viPlaybackUrl', REC, { interviewId: id, questionId: 'q1' });
    expect(play.result).toMatchObject({ expiresInSec: 900, mimeType: 'video/webm', audioOnly: false });
    const got = await fetch(String(play.result?.url));
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('video/webm');
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('VI-R2-8 (VI5.0): at the deadline an interview with an answer is submitted as partial and the upload still open is aborted', async () => {
    const id = 'VI-FLOW-R2-EXPIRE-PARTIAL';
    const keptQ1: Json = {
      questionId: 'q1', attempt: 1, objectKey: `vi/${id}/q1/a1.webm`, mimeType: 'video/webm', durationSec: 20, sizeBytes: 1000, audioOnly: false,
      lowBandwidth: false, startedAt: Timestamp.now(), submittedAt: Timestamp.now(), blurEvents: 0, uploadRetries: 0, etag: null, transcript: null,
    };
    const token = await seedInvite(id, { status: 'in-progress', answers: [keptQ1] });
    const s = await start(token, { questionId: 'q2', multipart: true });
    expect(s.status).toBe(200);
    const urls = s.body.partUrls as string[];
    expect((await putPart(urls[0], crypto.randomBytes(5 * 1024 * 1024))).status).toBe(200); // control: the upload is live
    await db.doc(`VideoInterviews/${id}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect((await tokenCall('viSession', token)).status).toBe(410);
    expect(await invite(id)).toMatchObject({ status: 'submitted', expiredBeforeFinishing: true, notAnsweredQuestionIds: ['q2'] });
    expect((await putPart(urls[1], Buffer.from('after the deadline'))).status).toBe(404); // NoSuchUpload: aborted
  });

  it('VI-R2-2: an upload cut off after part 1 retries as the same attempt, the old upload id is aborted, uploadRetries == 1', async () => {
    const id = 'VI-FLOW-R2-RETRY';
    const token = await seedInvite(id);
    const s1 = await start(token, { multipart: true });
    const oldUrls = s1.body.partUrls as string[];
    expect((await putPart(oldUrls[0], crypto.randomBytes(5 * 1024 * 1024))).status).toBe(200); // control: the old upload was live
    const s2 = await start(token, { multipart: true, retryOfAttempt: 1 });
    expect(s2.status).toBe(200);
    expect(s2.body.attempt).toBe(1);
    expect(s2.body.uploadRetries).toBe(1);
    expect(s2.body.uploadId).not.toBe(s1.body.uploadId);
    const rec = ((await invite(id)).attempts as Json[])[0];
    expect(rec).toMatchObject({ attempt: 1, uploadRetries: 1, uploadId: s2.body.uploadId, finalized: false });
    expect((await putPart(oldUrls[1], Buffer.from('late bytes'))).status).toBe(404); // NoSuchUpload: aborted
    const newUrls = s2.body.partUrls as string[];
    expect((await putPart(newUrls[0], Buffer.from('new upload is live'))).status).toBe(200);
    // Cancelling aborts the new one too, so the bucket keeps nothing from this test.
    expect((await callable('viCancelInvite', REC, { interviewId: id })).result).toEqual({ ok: true, status: 'cancelled' });
    expect((await putPart(newUrls[1], Buffer.from('after cancel'))).status).toBe(404);
  });

  it('VI-R2-5 (D-size): finalize deletes an upload over the cap and refuses it as tampered, leaving the attempt unfinalized', async () => {
    // A seeded 1 s question: cap = ceil(6 x 2 x 1,596,000 / 8) + 1 MiB = 3,442,576 bytes.
    const oneSecond = [{ ...SNAPSHOT[0], maxSeconds: 1 }];
    const fin = (token: string) => tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 0.1, sizeBytes: 1, blurEvents: 0, userAgent: 'vitest' });
    const put = async (token: string, size: number) => {
      const s = await start(token);
      const res = await fetch(s.body.uploadUrl as string, { method: 'PUT', body: crypto.randomBytes(size), headers: { 'Content-Type': 'video/webm' } });
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 200));
    };
    const okToken = await seedInvite('VI-FLOW-R2-SIZE-OK', { kitSnapshot: oneSecond });
    // 10 bytes at a fixed key (overwritten each run): the control leaves next to nothing behind.
    await put(okToken, 10);
    expect((await fin(okToken)).status).toBe(200); // control: under the cap is accepted

    const id = 'VI-FLOW-R2-SIZE-BIG';
    const token = await seedInvite(id, { kitSnapshot: oneSecond });
    await put(token, 3_500_000);
    expect(await fin(token).then((x) => [x.status, x.body.error])).toEqual([400, 'tampered']);
    const doc = await invite(id);
    expect(doc.answers).toEqual([]);
    expect((doc.attempts as Json[])[0]).toMatchObject({ attempt: 1, finalized: false });
    // The object was deleted: finalizing again finds nothing.
    expect(await fin(token).then((x) => [x.status, x.body.error])).toEqual([409, 'upload_missing']);
  });

  it('VI-R2-3: a single PUT is bound to its ContentType, and a retry deletes the earlier object', async () => {
    const id = 'VI-FLOW-R2-PUT';
    const token = await seedInvite(id);
    const s = await start(token);
    const url = s.body.uploadUrl as string;
    const wrong = await fetch(url, { method: 'PUT', body: Buffer.from('<html>'), headers: { 'Content-Type': 'text/html' } });
    expect(wrong.status).toBe(403);
    const right = await fetch(url, { method: 'PUT', body: Buffer.from('webm bytes'), headers: { 'Content-Type': 'video/webm' } });
    expect(right.status).toBe(200);
    const retry = await start(token, { retryOfAttempt: 1 });
    expect(retry.body.uploadRetries).toBe(1); // D-retry-count control: data got through, so it counts
    await new Promise((r) => setTimeout(r, 300));
    // The retry deleted the earlier object, so finalizing now finds nothing.
    const fin = await tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 0.1, sizeBytes: 10, blurEvents: 0, userAgent: 'vitest' });
    expect([fin.status, fin.body.error]).toEqual([409, 'upload_missing']);
    // D-retry-count: nothing was PUT on the reissued URL, so the next retry is free.
    const again = await start(token, { retryOfAttempt: 1 });
    expect([again.status, again.body.uploadRetries]).toEqual([200, 1]);
    expect((await callable('viCancelInvite', REC, { interviewId: id })).result).toEqual({ ok: true, status: 'cancelled' });
  });

  it('VI-R2-6 (D-mime): a retry switching to audio-only uploads under the new key and finalizes with the new mime; the old object is gone', async () => {
    const id = 'VI-FLOW-R2-MIME';
    // An earlier run kept an answer at a1.m4a. Clear it through the function itself:
    // a retry deletes the object at the key of the attempt it reissues.
    const stale = await seedInvite(id, {
      status: 'in-progress',
      attempts: [{
        questionId: 'q1', attempt: 1, objectKey: `vi/${id}/q1/a1.m4a`, mimeType: 'audio/mp4', audioOnly: true, lowBandwidth: false,
        multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.now(), uploadRetries: 0, finalized: false,
      }],
    });
    expect((await start(stale, { retryOfAttempt: 1 })).status).toBe(200);
    const token = await seedInvite(id);
    const s = await start(token);
    expect((await fetch(s.body.uploadUrl as string, { method: 'PUT', body: Buffer.from('webm bytes'), headers: { 'Content-Type': 'video/webm' } })).status).toBe(200);
    const retry = await start(token, { retryOfAttempt: 1, mimeType: 'audio/mp4', audioOnly: true });
    expect(retry.body).toMatchObject({ attempt: 1, objectKey: `vi/${id}/q1/a1.m4a`, uploadRetries: 1 });
    const fin = () => tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 0.1, sizeBytes: 9, blurEvents: 0, userAgent: 'vitest' });
    await new Promise((r) => setTimeout(r, 300));
    // The .webm bytes are not the attempt any more: nothing is at the new key yet.
    expect(await fin().then((x) => [x.status, x.body.error])).toEqual([409, 'upload_missing']);
    expect((await fetch(retry.body.uploadUrl as string, { method: 'PUT', body: Buffer.from('m4a bytes'), headers: { 'Content-Type': 'audio/mp4' } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    expect((await fin()).status).toBe(200);
    const answers = (await invite(id)).answers as Json[];
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ attempt: 1, objectKey: `vi/${id}/q1/a1.m4a`, mimeType: 'audio/mp4', audioOnly: true, uploadRetries: 1, sizeBytes: 9 });
  });
  // VER-1 (Delta 2026-12-11b): a restart is free but counted, and the kept answer carries it.
  // The id is new each run, as a real interview's is: R2 is not reset with the
  // emulator, and a finalized answer's object from an earlier run at the same
  // key would (rightly) make the probe see data and count an upload retry.
  const RUN = Date.now().toString(36);
  async function restartThenSubmit(name: string, restarts: number, dataFirst = false) {
    const id = `${name}-${RUN}`;
    const token = await seedInvite(id);
    let s = await start(token);
    expect(s.status).toBe(200);
    if (dataFirst) {
      const put = await fetch(s.body.uploadUrl as string, { method: 'PUT', body: Buffer.from('cut off'), headers: { 'Content-Type': 'video/webm' } });
      expect(put.status).toBe(200);
      await new Promise((r) => setTimeout(r, 300));
    }
    for (let n = 0; n < restarts; n++) {
      // The tab closed before any upload landed; the candidate reopens the link.
      const session = await tokenCall('viSession', token);
      expect(session.status).toBe(200);
      expect((session.body.progress as Json[])[0]).toMatchObject({ questionId: 'q1', pendingAttempt: 1, attemptsUsed: 1 });
      expect(JSON.stringify(session.body)).not.toContain('restart');
      s = await start(token, { retryOfAttempt: 1 });
      expect(s.status).toBe(200);
      expect(s.body.attempt).toBe(1);
      expect(JSON.stringify(s.body)).not.toContain('restart');
    }
    const bytes = Buffer.from(`answer after ${restarts} restarts`);
    expect((await fetch(s.body.uploadUrl as string, { method: 'PUT', body: bytes, headers: { 'Content-Type': 'video/webm' } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const fin = await tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 0.1, sizeBytes: bytes.length, blurEvents: 0, userAgent: 'vitest' });
    expect(fin.status).toBe(200);
    expect(JSON.stringify(fin.body)).not.toContain('restart');
    const doc = await invite(id);
    const answer = (doc.answers as Json[]).find((a) => a.questionId === 'q1') as Json;
    expect((await callable('viCancelInvite', REC, { interviewId: id })).result).toEqual({ ok: true, status: 'cancelled' });
    return { answer, record: (doc.attempts as Json[])[0] };
  }

  it('VI-1 (VER-1): start a take, abandon it, reopen and start again: restarts == 1, no take or upload retry used', async () => {
    const { answer, record } = await restartThenSubmit('VI-FLOW-R2-RESTART-1', 1);
    expect(record).toMatchObject({ attempt: 1, restartCount: 1, uploadRetries: 0, finalized: true });
    expect(answer).toMatchObject({ attempt: 1, restarts: 1, uploadRetries: 0 });
  });

  it('VI-1 (VER-1): abandoned twice: restarts == 2', async () => {
    const { answer, record } = await restartThenSubmit('VI-FLOW-R2-RESTART-2', 2);
    expect(record).toMatchObject({ attempt: 1, restartCount: 2, uploadRetries: 0 });
    expect(answer).toMatchObject({ attempt: 1, restarts: 2, uploadRetries: 0 });
  });

  it('VI-1 (VER-1): an upload retry after data landed counts under uploadRetries as before, not as a restart', async () => {
    const { answer, record } = await restartThenSubmit('VI-FLOW-R2-RESTART-DATA', 1, true);
    expect(record).toMatchObject({ attempt: 1, restartCount: 0, uploadRetries: 1 });
    expect(answer).toMatchObject({ attempt: 1, restarts: 0, uploadRetries: 1 });
  });

  it('VI-1 (VER-1): an answer with no restart is saved with restarts: 0', async () => {
    const { answer } = await restartThenSubmit('VI-FLOW-R2-RESTART-0', 0);
    expect(answer).toMatchObject({ attempt: 1, restarts: 0, uploadRetries: 0 });
  });

  it('VI-R2-7 (VI3.0, AC-18): an answer overwritten after finalize through its still-live single-PUT URL is refused at playback and audited', async () => {
    const id = 'VI-FLOW-R2-ETAG';
    const token = await seedInvite(id, { kitSnapshot: [SNAPSHOT[0]] });
    const s = await start(token);
    const url = s.body.uploadUrl as string;
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('240'); // 60 s answer + 180 s
    const original = Buffer.from('original answer bytes');
    const put = (body: Buffer) => fetch(url, { method: 'PUT', body, headers: { 'Content-Type': 'video/webm' } });
    expect((await put(original)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const fin = await tokenCall('viFinalizeAnswer', token, { questionId: 'q1', attempt: 1, durationSec: 0.1, sizeBytes: original.length, blurEvents: 0, userAgent: 'vitest' });
    expect(fin.status).toBe(200);
    const answer = ((await invite(id)).answers as Json[])[0];
    expect(typeof answer.etag).toBe('string');
    expect(String(answer.etag).length).toBeGreaterThan(2);

    // Positive control: untouched since finalize, so playback works and serves exactly those bytes.
    const ok = await callable('viPlaybackUrl', REC, { interviewId: id, questionId: 'q1' });
    expect(ok.error).toBeUndefined();
    const got = await fetch(String(ok.result?.url));
    expect(Buffer.from(await got.arrayBuffer()).equals(original)).toBe(true);

    // The token holder overwrites the finalized answer through the same URL, still inside its window.
    expect((await put(Buffer.from('swapped after submission'))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const refused = await callable('viPlaybackUrl', REC, { interviewId: id, questionId: 'q1' });
    expect(refused.result).toBeUndefined();
    expect(refused.error).toMatchObject({ status: 'FAILED_PRECONDITION', message: 'answer changed after submission' });
    const audit = (await db.collection('AuditLog').where('entityId', '==', id).get()).docs.map((d) => d.data());
    const refusals = audit.filter((a) => String(a.detail).includes('changed after submission'));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ actorId: REC, entity: 'VideoInterview', action: 'view' });
    expect(String(refusals[0].detail)).not.toContain('http');
  });
});
