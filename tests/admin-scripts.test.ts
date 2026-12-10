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

// ── I5 (SEC-3): scripts/backfill-hiring-team-ids.cjs ────────────────────
describe('backfill-hiring-team-ids.cjs (I5, SEC-3)', { timeout: 60_000 }, () => {
  const HM = 'uid-hm';
  const HM_LEGACY = 'uid-hm-legacy';
  const HM_REQ_LINK = 'uid-hm-reqlink';
  const P1 = 'uid-panel1';
  const REC = 'uid-rec';

  async function seed() {
    await db.doc(`Users/${HM}`).set({ role: 'hiring-manager' });
    await db.doc(`Users/${HM_LEGACY}`).set({ role: 'hiring-manager' });
    await db.doc(`Users/${HM_REQ_LINK}`).set({ role: 'hiring-manager' });
    await db.doc(`Users/${REC}`).set({ role: 'recruiter' });
    await db.doc('Requisitions/REQ-1').set({ hiringManagerId: HM, createdById: REC, status: 'published', jobId: 'JOB-FROM-REQ' });
    // Before hiringManagerId existed: raised by the HM themselves.
    await db.doc('Requisitions/REQ-LEGACY').set({ createdById: HM_LEGACY, status: 'published' });
    // Linked only from the requisition side (job has no requisitionId).
    await db.doc('Requisitions/REQ-LINK').set({ hiringManagerId: HM_REQ_LINK, createdById: REC, status: 'published', jobId: 'JOB-REQ-SIDE' });
    // Neither hiringManagerId nor a creator: no HM can be derived.
    await db.doc('Requisitions/REQ-NOHM').set({ status: 'published' });

    const team = (...ids: string[]) => ids.map((id) => ({ id, name: id, email: `${id}@x`, role: 'hiring-manager' }));
    await db.doc('Jobs/JOB-TEAM').set({ title: 'Team only', hiringTeam: team(P1) });
    await db.doc('Jobs/JOB-FROM-REQ').set({ title: 'From req', requisitionId: 'REQ-1', hiringTeam: team(P1) });
    await db.doc('Jobs/JOB-LEGACY-REQ').set({ title: 'Legacy req', requisitionId: 'REQ-LEGACY', hiringTeam: [] });
    await db.doc('Jobs/JOB-REQ-SIDE').set({ title: 'Req side', hiringTeam: team(P1) });
    await db.doc('Jobs/JOB-MISSING-REQ').set({ title: 'Missing req', requisitionId: 'REQ-GONE', hiringTeam: team(P1) });
    await db.doc('Jobs/JOB-NOHM-REQ').set({ title: 'No HM req', requisitionId: 'REQ-NOHM' });
    await db.doc('Jobs/JOB-EMPTY').set({ title: 'Nobody' });
    await db.doc('Jobs/JOB-BADTEAM').set({ title: 'Bad team', hiringTeam: [{ name: 'no id' }, { id: P1 }] });
    // Saved by the I5 frontend already: complete, must be left alone.
    await db.doc('Jobs/JOB-DONE').set({ title: 'Done', requisitionId: 'REQ-1', hiringTeam: team(P1), hiringTeamIds: [P1, HM] });
    // Has the field but is missing the requisition HM: only adds, never removes.
    await db.doc('Jobs/JOB-PARTIAL').set({ title: 'Partial', requisitionId: 'REQ-1', hiringTeam: team(P1), hiringTeamIds: ['uid-extra'] });
  }

  const ids = async (job: string) => (await db.doc(`Jobs/${job}`).get()).data()?.hiringTeamIds;

  it('dry run (the default) reports every job it would change, with ids, and writes nothing', async () => {
    await seed();
    const before = (await db.collection('Jobs').get()).docs.map((d) => [d.id, d.data()]);
    const out = runScript('backfill-hiring-team-ids.cjs');
    expect(out).toContain('DRY RUN');
    expect(out).toMatch(/Jobs scanned:\s+10/);
    expect(out).toMatch(/Already complete \(skipped\):\s+1/);
    expect(out).toMatch(/To write:\s+9/);
    expect(out).toContain('JOB-FROM-REQ: set [uid-panel1, uid-hm] -> [uid-panel1, uid-hm]');
    expect(out).toContain('JOB-LEGACY-REQ: set [uid-hm-legacy] -> [uid-hm-legacy]');
    expect(out).toContain('JOB-REQ-SIDE: set [uid-panel1, uid-hm-reqlink] -> [uid-panel1, uid-hm-reqlink]');
    expect(out).toContain('JOB-PARTIAL: add [uid-panel1, uid-hm] -> [uid-extra, uid-panel1, uid-hm]');
    expect(out).toMatch(/of which no one in scope \(empty list\):\s+2\n\s+JOB-EMPTY\n\s+JOB-NOHM-REQ/);
    expect(out).toMatch(/Requisition HM from the legacy creator:\s+1\n\s+JOB-LEGACY-REQ -> REQ-LEGACY \(creator uid-hm-legacy\)/);
    expect(out).toMatch(/Linked requisition not found:\s+1\n\s+JOB-MISSING-REQ -> REQ-GONE/);
    expect(out).toMatch(/Linked requisition with no hiring manager:\s+1\n\s+JOB-NOHM-REQ -> REQ-NOHM/);
    expect(out).toMatch(/Hiring team entries without an id \(skipped\): 1\n\s+JOB-BADTEAM \(1 entry\)/);
    expect(out).toContain('Dry run: nothing was written.');
    const after = (await db.collection('Jobs').get()).docs.map((d) => [d.id, d.data()]);
    expect(after).toEqual(before);
  });

  it('--apply writes hiringTeamIds (team + requisition HM), only adds, and is idempotent', async () => {
    await seed();
    const doneBefore = (await db.doc('Jobs/JOB-DONE').get()).data();
    const out = runScript('backfill-hiring-team-ids.cjs', '--apply');
    expect(out).toContain('APPLY');
    expect(out).toMatch(/Written:\s+9/);
    expect(out).toMatch(/Failed:\s+0/);

    expect(await ids('JOB-TEAM')).toEqual([P1]);
    expect(await ids('JOB-FROM-REQ')).toEqual([P1, HM]);
    expect(await ids('JOB-LEGACY-REQ')).toEqual([HM_LEGACY]);
    expect(await ids('JOB-REQ-SIDE')).toEqual([P1, HM_REQ_LINK]);
    expect(await ids('JOB-MISSING-REQ')).toEqual([P1]);
    expect(await ids('JOB-NOHM-REQ')).toEqual([]);
    expect(await ids('JOB-EMPTY')).toEqual([]);
    expect(await ids('JOB-BADTEAM')).toEqual([P1]);
    expect(await ids('JOB-PARTIAL')).toEqual(['uid-extra', P1, HM]);
    // The complete job is untouched, and nothing but hiringTeamIds changes.
    expect((await db.doc('Jobs/JOB-DONE').get()).data()).toEqual(doneBefore);
    expect(Object.keys((await db.doc('Jobs/JOB-TEAM').get()).data() ?? {}).sort()).toEqual(['hiringTeam', 'hiringTeamIds', 'title']);

    const again = runScript('backfill-hiring-team-ids.cjs');
    expect(again).toMatch(/Already complete \(skipped\):\s+10/);
    expect(again).toMatch(/To write:\s+0/);
  });
});

// ── I6 follow-up F3: the backfill adds panel members and offer approvers ──
describe('backfill-hiring-team-ids.cjs: panels and approvers from before I6 (I6 follow-up F3)', { timeout: 60_000 }, () => {
  const HM_A = 'uid-panel-hm-a';
  const HM_B = 'uid-approver-hm-b';
  const HM_C = 'uid-cancelled-hm-c';
  const HM_ON = 'uid-already-on';
  const REC = 'uid-rec-panel';

  async function seed() {
    await db.doc(`Users/${HM_A}`).set({ role: 'hiring-manager', name: 'Panel HM A', email: 'a@x' });
    await db.doc(`Users/${HM_B}`).set({ role: 'hiring-manager', name: 'Approver HM B', email: 'b@x' });
    await db.doc(`Users/${HM_C}`).set({ role: 'hiring-manager', name: 'Cancelled HM C', email: 'c@x' });
    await db.doc(`Users/${HM_ON}`).set({ role: 'hiring-manager', name: 'On Team', email: 'on@x' });
    await db.doc(`Users/${REC}`).set({ role: 'recruiter', name: 'Rec', email: 'r@x' });
    const onTeam = { id: HM_ON, name: 'On Team', email: 'on@x', role: 'hiring-manager' };
    // A job whose panel HM and offer approver were never put on the team.
    await db.doc('Jobs/JOB-PANEL').set({ title: 'Panel', hiringTeam: [onTeam], hiringTeamIds: [HM_ON] });
    await db.doc('Interviews/IV-1').set({ jobId: 'JOB-PANEL', status: 'scheduled', panelIds: [HM_ON, HM_A, REC], panel: [] });
    // Before I3: panel[] only, no panelIds.
    await db.doc('Interviews/IV-OLD').set({ jobId: 'JOB-PANEL', status: 'completed', panel: [{ id: HM_A, name: 'Panel HM A' }] });
    // Cancelled: its panel is not added.
    await db.doc('Interviews/IV-CANCELLED').set({ jobId: 'JOB-PANEL', status: 'cancelled', panelIds: [HM_C] });
    await db.doc('Offers/OFF-1').set({ jobId: 'JOB-PANEL', status: 'approved', approverId: HM_B, approverName: 'Approver HM B' });
    // Already complete: panel member on the team and in the ids.
    await db.doc('Jobs/JOB-OK').set({ title: 'OK', hiringTeam: [onTeam], hiringTeamIds: [HM_ON] });
    await db.doc('Interviews/IV-OK').set({ jobId: 'JOB-OK', status: 'scheduled', panelIds: [HM_ON] });
    // In the ids (e.g. the requisition HM) but with no team entry: gets one.
    await db.doc('Jobs/JOB-IDS-ONLY').set({ title: 'Ids only', hiringTeam: [], hiringTeamIds: [HM_A] });
    await db.doc('Offers/OFF-2').set({ jobId: 'JOB-IDS-ONLY', status: 'pending-approval', approverId: HM_A });
  }

  it('dry run lists the panel members and approvers it would add, skips non-HMs and cancelled panels, and writes nothing', async () => {
    await seed();
    const before = (await db.collection('Jobs').get()).docs.map((d) => [d.id, d.data()]);
    const out = runScript('backfill-hiring-team-ids.cjs');
    expect(out).toContain('DRY RUN');
    expect(out).toMatch(/Jobs scanned:\s+3/);
    expect(out).toMatch(/Already complete \(skipped\):\s+1/);
    expect(out).toContain(`JOB-PANEL: add [${HM_A}, ${HM_B}] -> [${HM_ON}, ${HM_A}, ${HM_B}] + team [${HM_A}, ${HM_B}]`);
    expect(out).toContain(`JOB-IDS-ONLY: add [] -> [${HM_A}] + team [${HM_A}]`);
    expect(out).toMatch(new RegExp(`Panel members / approvers to add \\(HMs\\):\\s+3\\n\\s+JOB-IDS-ONLY: ${HM_A} \\(approver OFF-2\\)\\n\\s+JOB-PANEL: ${HM_A} \\(panel IV-1, panel IV-OLD\\)\\n\\s+JOB-PANEL: ${HM_B} \\(approver OFF-1\\)`));
    expect(out).toMatch(new RegExp(`Panel members / approvers not HMs \\(skipped\\): 1\\n\\s+JOB-PANEL: ${REC} \\(recruiter; panel IV-1\\)`));
    expect(out).toMatch(/Cancelled interviews \(panels not added\):\s+1/);
    expect(out).toContain('Dry run: nothing was written.');
    expect((await db.collection('Jobs').get()).docs.map((d) => [d.id, d.data()])).toEqual(before);
  });

  it('--apply adds them to hiringTeamIds and hiringTeam, never removes anyone, and is idempotent', async () => {
    await seed();
    const okBefore = (await db.doc('Jobs/JOB-OK').get()).data();
    const out = runScript('backfill-hiring-team-ids.cjs', '--apply');
    expect(out).toMatch(/Written:\s+2/);
    expect(out).toMatch(/Failed:\s+0/);
    const panel = (await db.doc('Jobs/JOB-PANEL').get()).data();
    expect(panel?.hiringTeamIds).toEqual([HM_ON, HM_A, HM_B]);
    expect(panel?.hiringTeam).toEqual([
      { id: HM_ON, name: 'On Team', email: 'on@x', role: 'hiring-manager' },
      { id: HM_A, name: 'Panel HM A', email: 'a@x', role: 'hiring-manager' },
      { id: HM_B, name: 'Approver HM B', email: 'b@x', role: 'hiring-manager' },
    ]);
    const idsOnly = (await db.doc('Jobs/JOB-IDS-ONLY').get()).data();
    expect(idsOnly?.hiringTeamIds).toEqual([HM_A]);
    expect((idsOnly?.hiringTeam as { id: string }[]).map((m) => m.id)).toEqual([HM_A]);
    expect((await db.doc('Jobs/JOB-OK').get()).data()).toEqual(okBefore);

    const again = runScript('backfill-hiring-team-ids.cjs');
    expect(again).toMatch(/Already complete \(skipped\):\s+3/);
    expect(again).toMatch(/To write:\s+0/);
    expect(again).toMatch(/Panel members \/ approvers to add \(HMs\):\s+0/);
  });
});
