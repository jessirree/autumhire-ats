// Emulator tests for the one-off Admin SDK scripts in scripts/ (Wave I batch
// I3): the interview staff-field migration (I3.0) and the read-only
// Applications shape check (I3.5, C17). Each test seeds the Firestore
// emulator, runs the real script as a child process exactly as Maina will run
// it against production (a service-account key file as the argument), and
// checks both its printed report and what the database holds afterwards.
//
// Run with `pnpm test:scripts` (starts the Firestore emulator). The key file
// is generated here with a throwaway RSA key for a demo- project, so no real
// credential is needed and nothing can reach a real project.
import { execFileSync } from 'child_process';
import { generateKeyPairSync } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

const PROJECT = 'demo-i3-scripts';
let app: App;
let db: Firestore;
let keyFile = '';

function runScript(script: string, ...args: string[]): string {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('FIRESTORE_EMULATOR_HOST is not set: run via pnpm test:scripts');
  return execFileSync('node', [join('scripts', script), keyFile, ...args], {
    encoding: 'utf8',
    env: { ...process.env },
  });
}

async function clearProject() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const res = await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Could not clear the emulator: ${res.status}`);
}

beforeAll(() => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  keyFile = join(mkdtempSync(join(tmpdir(), 'autumhire-scripts-')), 'serviceAccountKey.json');
  writeFileSync(
    keyFile,
    JSON.stringify({
      type: 'service_account',
      project_id: PROJECT,
      private_key: privateKey,
      client_email: `scripts-test@${PROJECT}.iam.gserviceaccount.com`,
    })
  );
  app = initializeApp({ projectId: PROJECT }, 'admin-scripts-test');
  db = getFirestore(app);
});

afterAll(async () => {
  await deleteApp(app);
});

beforeEach(clearProject);

// ── I3.0: scripts/migrate-interview-staff-fields.cjs ─────────────────────
describe('migrate-interview-staff-fields.cjs (I3.0)', { timeout: 60_000 }, () => {
  const P1 = 'uid-panel1';
  const P2 = 'uid-panel2';

  async function seed() {
    const parent = (extra: Record<string, unknown>) => ({
      applicationId: 'APP-1', jobId: 'JOB-1', jobTitle: 'Analyst', candidateId: 'uid-cand', candidateName: 'Asha',
      scheduledAt: '2027-01-10T10:00', panel: [{ id: P1, name: 'Panel One' }, { id: P2, name: 'Panel Two' }],
      status: 'completed', ...extra,
    });
    // Pre-G6 shape: every staff field and a legacy scores array on the parent.
    await db.doc('Interviews/OLD-FULL').set(parent({
      questions: ['Q1', 'Q2'], notes: 'Old notes', result: 'recommended',
      scores: [
        { panelistId: P1, panelistName: 'Panel One', score: 60, comments: 'legacy P1' },
        { panelistId: P2, panelistName: 'Panel Two', score: 80, comments: 'legacy P2' },
      ],
    }));
    // P2 has since scored again through the subcollection: that copy is newer and must survive.
    await db.doc(`Interviews/OLD-FULL/scores/${P2}`).set({ panelistId: P2, panelistName: 'Panel Two', score: 90, comments: 'new P2' });

    // Completed by I3 code (result in staff/details) but its questions still on the parent.
    await db.doc('Interviews/HALF').set(parent({ questions: ['Half Q'], notes: 'parent notes', result: 'on-hold', scores: [] }));
    await db.doc('Interviews/HALF/staff/details').set({ notes: 'details notes', result: 'not-recommended' });

    // Already in the I3 shape: nothing to do.
    await db.doc('Interviews/NEW').set(parent({ status: 'scheduled', panelIds: [P1, P2] }));
    await db.doc('Interviews/NEW/staff/details').set({ questions: ['New Q'] });

    // A panel entry with no id: panelIds cannot be derived, so it is reported, not guessed.
    await db.doc('Interviews/BADPANEL').set(parent({ panel: [{ name: 'Nameless' }] }));

    // Legacy entries with no panelistId, next to a keyed one (audit I3 #5):
    // all of them must leave the parent.
    await db.doc('Interviews/UNKEYED').set(parent({
      result: 'on-hold',
      scores: [
        { panelistId: P1, panelistName: 'Panel One', score: 60, comments: '' },
        { panelistName: 'Ghost', score: 50, comments: 'no id' },
        { panelistName: 'Ghost Two', score: 40, comments: '' },
      ],
    }));
  }

  it('dry run (the default) reports counts and ids and writes nothing', async () => {
    await seed();
    const before = (await db.doc('Interviews/OLD-FULL').get()).data();
    const out = runScript('migrate-interview-staff-fields.cjs');
    expect(out).toContain('DRY RUN');
    expect(out).toMatch(/Interviews scanned:\s+5/);
    expect(out).toMatch(/left without \(a panel entry has no id\):\s+1\n\s+BADPANEL/);
    expect(out).toMatch(/With questions\/notes\/result on the parent:\s+3\n\s+HALF\n\s+OLD-FULL\n\s+UNKEYED/);
    // OLD-FULL: 3 fields; HALF: questions only (notes and result are already in details); UNKEYED: result.
    expect(out).toMatch(/fields to copy into staff\/details:\s+5/);
    expect(out).toMatch(/With a legacy scores field on the parent:\s+3/);
    // OLD-FULL's P1, and UNKEYED's P1 and two unkeyed entries.
    expect(out).toMatch(/to copy into scores\/\{panelistId\}:\s+4/);
    expect(out).toMatch(/already in the subcollection \(kept\):\s+1/);
    expect(out).toMatch(/with no panelistId \(copied to legacy-unkeyed-<n>\):\s+1 interview\(s\)\n\s+UNKEYED \(2 entries without panelistId\)/);
    // Every pre-I3 fixture has a panel but no panelIds; NEW already has them.
    expect(out).toMatch(/Without panelIds, to add from panel:\s+3\n\s+HALF\n\s+OLD-FULL\n\s+UNKEYED/);
    expect(out).toContain('Dry run: nothing was written.');

    expect((await db.doc('Interviews/OLD-FULL').get()).data()).toEqual(before);
    expect((await db.doc('Interviews/OLD-FULL/staff/details').get()).exists).toBe(false);
    expect((await db.doc(`Interviews/OLD-FULL/scores/${P1}`).get()).exists).toBe(false);
  });

  it('--apply moves the fields, keeps newer copies, deletes them from the parent, and is idempotent', async () => {
    await seed();
    const out = runScript('migrate-interview-staff-fields.cjs', '--apply');
    expect(out).toContain('APPLY');
    expect(out).toMatch(/Failed:\s+0/);

    const full = (await db.doc('Interviews/OLD-FULL').get()).data()!;
    for (const f of ['questions', 'notes', 'result', 'scores']) expect(full).not.toHaveProperty(f);
    expect(full.panel).toHaveLength(2); // the panel stays on the parent
    expect(full.panelIds).toEqual([P1, P2]); // and panelIds is added from it (audit I3 #6)
    const fullDetails = (await db.doc('Interviews/OLD-FULL/staff/details').get()).data()!;
    expect(fullDetails).toMatchObject({ questions: ['Q1', 'Q2'], notes: 'Old notes', result: 'recommended' });
    expect((await db.doc(`Interviews/OLD-FULL/scores/${P1}`).get()).data()).toMatchObject({ score: 60, comments: 'legacy P1' });
    // The subcollection copy was newer and is untouched.
    expect((await db.doc(`Interviews/OLD-FULL/scores/${P2}`).get()).data()).toMatchObject({ score: 90, comments: 'new P2' });

    const half = (await db.doc('Interviews/HALF').get()).data()!;
    for (const f of ['questions', 'notes', 'result', 'scores']) expect(half).not.toHaveProperty(f);
    // staff/details already had notes and result: those win; questions came across.
    expect((await db.doc('Interviews/HALF/staff/details').get()).data()).toMatchObject({
      questions: ['Half Q'], notes: 'details notes', result: 'not-recommended',
    });

    expect((await db.doc('Interviews/NEW/staff/details').get()).data()).toEqual({ questions: ['New Q'] });
    // Every legacy entry left the parent, keyed or not; nothing staff-only remains there.
    const unkeyed = (await db.doc('Interviews/UNKEYED').get()).data()!;
    for (const f of ['questions', 'notes', 'result', 'scores']) expect(unkeyed).not.toHaveProperty(f);
    expect((await db.doc(`Interviews/UNKEYED/scores/${P1}`).get()).data()).toMatchObject({ score: 60 });
    expect((await db.doc('Interviews/UNKEYED/scores/legacy-unkeyed-0').get()).data()).toMatchObject({
      panelistId: 'legacy-unkeyed-0', panelistName: 'Ghost', score: 50, comments: 'no id',
    });
    expect((await db.doc('Interviews/UNKEYED/scores/legacy-unkeyed-1').get()).data()).toMatchObject({ panelistName: 'Ghost Two', score: 40 });
    expect((await db.doc('Interviews/UNKEYED/staff/details').get()).data()).toMatchObject({ result: 'on-hold' });

    // A second run finds nothing left to move.
    const again = runScript('migrate-interview-staff-fields.cjs');
    expect(again).toMatch(/With questions\/notes\/result on the parent:\s+0/);
    expect(again).toMatch(/With a legacy scores field on the parent:\s+0/);
    expect(again).toMatch(/to copy into scores\/\{panelistId\}:\s+0/);
    expect(again).toMatch(/Without panelIds, to add from panel:\s+0/);
  });
});

// ── I3.5 (C17): scripts/check-applications-shape.cjs ────────────────────
describe('check-applications-shape.cjs (I3.5, C17)', { timeout: 60_000 }, () => {
  async function seed() {
    const app = (status: unknown, withDate = true) => ({
      jobId: 'JOB-1', candidateId: 'c', candidateName: 'C', status,
      ...(withDate ? { appliedAt: Timestamp.now() } : {}),
    });
    await db.doc('Applications/OK-1').set(app('shortlisted'));
    await db.doc('Applications/OK-2').set(app('applied'));
    await db.doc('Applications/NODATE-SHORT').set(app('shortlisted', false));
    await db.doc('Applications/NODATE-NEW').set(app('applied', false));
    await db.doc('Applications/CASE-1').set(app('Shortlisted'));
    await db.doc('Applications/CASE-2').set(app('interview '));
    await db.doc('Applications/UNKNOWN').set(app('on-hold'));
    await db.doc('Applications/NOSTATUS').set({ jobId: 'JOB-1', appliedAt: Timestamp.now() });
  }

  it('reports missing appliedAt, statuses outside the union and odd casing, with ids, and writes nothing', async () => {
    await seed();
    const before = (await db.collection('Applications').get()).docs.map((d) => [d.id, d.data()]);
    const out = runScript('check-applications-shape.cjs');
    expect(out).toContain('Read-only');
    expect(out).toMatch(/Applications scanned:\s+8/);
    expect(out).toMatch(/No appliedAt:\s+2\n\s+NODATE-NEW \(status "applied"\)\n\s+NODATE-SHORT \(status "shortlisted"\)/);
    expect(out).toMatch(/of which shortlisted \(any casing\):\s+1\n\s+NODATE-SHORT/);
    expect(out).toMatch(/Status outside the ApplicationStatus union:\s+4/);
    for (const id of ['CASE-1', 'CASE-2', 'UNKNOWN', 'NOSTATUS']) expect(out).toContain(id);
    expect(out).toMatch(/of which a valid status in odd casing\/whitespace:\s+2\n\s+CASE-1 \(status "Shortlisted"\)\n\s+CASE-2 \(status "interview "\)/);
    const after = (await db.collection('Applications').get()).docs.map((d) => [d.id, d.data()]);
    expect(after).toEqual(before);
  });

  it('caps the examples at 10 per finding', async () => {
    for (let i = 0; i < 12; i++) {
      await db.doc(`Applications/NODATE-${String(i).padStart(2, '0')}`).set({ status: 'shortlisted' });
    }
    const out = runScript('check-applications-shape.cjs');
    expect(out).toMatch(/No appliedAt:\s+12/);
    expect(out).toContain('… and 2 more');
  });
});
