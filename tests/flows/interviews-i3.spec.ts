// Flow suite — Wave I batch I3: panel scoring (INT-3, C11, C12, C13) and the
// staff-only interview fields (I3.0). Requirement-row tests are titled
// "INT-3: ..." (picked up by jsonl-reporter.ts and pnpm evidence:regenerate);
// client-request tests are titled "C11: ..." etc.
// Seeds use fixed ids (JOB-FLOW-I3-*, APP-FLOW-I3-*, INT-FLOW-I3-*) and every
// beforeAll resets its own state, including the scores and staff
// subcollections (deleting a parent document does not delete them), so the
// file passes twice against one emulator.
// Runnable alone: `npx playwright test tests/flows/interviews-i3.spec.ts`.
import { test, expect, type Page } from '@playwright/test';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  where,
  type DocumentReference,
} from 'firebase/firestore';
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs } from './helpers';

function baseJob(id: string, title: string) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: 'Seeded by tests/flows/interviews-i3.spec.ts. Safe to delete.',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
  };
}

async function seedApplication(appId: string, jobId: string, jobTitle: string, candidateId: string, candidateName: string, status: string) {
  const { db } = emulatorApp();
  await setDoc(doc(db, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: 'flow-i3-seed', byName: 'Flow Seed', at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
  });
}

async function uidOf(role: keyof typeof CREDS): Promise<string> {
  await signInAs('admin');
  const snap = await getDocs(query(collection(emulatorApp().db, 'Users'), where('email', '==', CREDS[role])));
  if (snap.empty) throw new Error(`No seeded user ${CREDS[role]}`);
  return snap.docs[0].id;
}

/** Delete an interview with its scores and staff subcollections (admin only). */
async function deleteInterview(ref: DocumentReference) {
  for (const sub of ['scores', 'staff']) {
    for (const d of (await getDocs(collection(ref, sub))).docs) await deleteDoc(d.ref);
  }
  await deleteDoc(ref);
}

async function clearInterviewsForJob(jobId: string) {
  await signInAs('admin');
  const { db } = emulatorApp();
  const snap = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', jobId)));
  for (const d of snap.docs) await deleteInterview(d.ref);
}

async function openScheduler(page: Page) {
  await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Schedule Interview' }).click();
  await expect(page.locator('#schedule-job')).toBeEnabled({ timeout: 10000 });
}

const interviewCard = (page: Page, jobTitle: string) =>
  page.locator('div.border', { has: page.getByRole('heading', { name: `Interview scheduled — ${jobTitle}` }) }).last();

// ─── I3.0: staff-only fields are not readable by the candidate ───────────
test.describe('I3.0 interview questions are staff-only', () => {
  const JOB_ID = 'JOB-FLOW-I3-STAFF';
  const JOB_TITLE = 'Flow Suite I3 Staff Fields Role';
  const APP_ID = 'APP-FLOW-I3-STAFF';
  const NAME = 'Flow Suite I3 Staff Fields Candidate';
  const QUESTION = 'FLOW-I3 SECRET QUESTION: describe the hardest dataset you cleaned';
  let candidateUid = '';

  test.beforeAll(async () => {
    candidateUid = await uidOf('candidate3');
    await clearInterviewsForJob(JOB_ID);
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication(APP_ID, JOB_ID, JOB_TITLE, candidateUid, NAME, 'shortlisted');
  });

  test('I3.0: questions set in the scheduler reach staff but not the candidate, on the page or over the API', async ({ page, browser }) => {
    // Recruiter schedules with a question.
    await loginAs(page, 'recruiter');
    await openScheduler(page);
    await page.locator('#schedule-job').selectOption(JOB_ID);
    await page.locator('[aria-label="Eligible candidates"]').getByText(NAME).click();
    await page.locator('#schedule-at').fill('2027-08-10T09:00');
    await page.locator('[aria-label="Panel members"]').getByText('Panel Member One').click();
    await page.locator('#schedule-questions').fill(QUESTION);
    await page.getByRole('button', { name: 'Schedule & Notify' }).click();
    await expect(page.getByText('Scheduled 1 interview and sent the invitations.')).toBeVisible({ timeout: 15000 });

    // Stored in staff/details, not on the parent.
    await signInAs('admin');
    const { db } = emulatorApp();
    const ivs = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', JOB_ID)));
    expect(ivs.size).toBe(1);
    const ivId = ivs.docs[0].id;
    expect(ivs.docs[0].data()).not.toHaveProperty('questions');
    expect(ivs.docs[0].data()).not.toHaveProperty('scores');
    expect((await getDoc(doc(db, 'Interviews', ivId, 'staff', 'details'))).data()?.questions).toEqual([QUESTION]);

    // Staff still see the question (read through staff/details).
    await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await page.locator('tr', { hasText: NAME }).getByRole('button', { name: 'Manage' }).click();
    await expect(page.getByText(QUESTION)).toBeVisible({ timeout: 8000 });

    // The candidate: positive control first (the card rendered), then the absence.
    const candCtx = await browser.newContext();
    const candPage = await candCtx.newPage();
    await loginAs(candPage, 'candidate3');
    await candPage.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    await expect(interviewCard(candPage, JOB_TITLE)).toBeVisible({ timeout: 8000 });
    await expect(candPage.locator('body')).not.toContainText(QUESTION);
    await candCtx.close();

    // And over the API, signed in as the candidate.
    await signInAs('candidate3');
    const own = await getDoc(doc(db, 'Interviews', ivId));
    expect(own.exists()).toBe(true); // positive control: the candidate can read their interview
    expect(own.data()).not.toHaveProperty('questions');
    await expect(getDoc(doc(db, 'Interviews', ivId, 'staff', 'details'))).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

// ─── Shared fixtures for the panel tests ─────────────────────────────────
/**
 * A fresh scheduled interview, reset on every run. Score documents can only
 * be deleted by their own author while on the panel (firestore.rules), not by
 * an admin, so the reset puts everyone back on the panel first and then has
 * each panelist delete their own score.
 */
async function seedPanelInterview(
  id: string, jobId: string, jobTitle: string, candidateName: string,
  panel: { id: string; name: string; role: keyof typeof CREDS }[],
) {
  await signInAs('admin');
  const { db } = emulatorApp();
  const ref = doc(db, 'Interviews', id);
  await setDoc(ref, {
    applicationId: `APP-${id}`, jobId, jobTitle, candidateId: `flow-i3-cand-${id}`, candidateName,
    candidateEmail: 'flow-i3@test.autumhire.local', scheduledAt: '2027-09-01T10:00', durationMinutes: 45,
    mode: 'video', locationOrLink: 'https://meet.example.com/flow-i3', candidateInstructions: '',
    panel: panel.map(({ id: pid, name }) => ({ id: pid, name })), panelIds: panel.map((p) => p.id),
    status: 'scheduled', candidateResponse: 'pending', declineReason: '',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
  });
  for (const member of panel) {
    await signInAs(member.role);
    await deleteDoc(doc(db, 'Interviews', id, 'scores', member.id));
  }
  await signInAs('admin');
  const leftover = await getDocs(collection(ref, 'scores'));
  if (!leftover.empty) throw new Error(`Interview ${id} still has scores from: ${leftover.docs.map((d) => d.id).join(', ')}`);
  await setDoc(doc(db, 'Interviews', id, 'staff', 'details'), { questions: [] });
}

const interviewRow = (page: Page, candidateName: string) => page.locator('tr', { hasText: candidateName });

async function openManage(page: Page, path: string, candidateName: string) {
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'load' });
  await interviewRow(page, candidateName).getByRole('button', { name: 'Manage' }).click();
  await expect(page.getByRole('heading', { name: candidateName })).toBeVisible({ timeout: 8000 });
}

/** A panel member scores through the Manage dialog. */
async function scoreAs(page: Page, path: string, candidateName: string, score: number, comment: string) {
  await openManage(page, path, candidateName);
  await page.locator('input[type="number"]').fill(String(score));
  await page.getByPlaceholder('Detailed comments…').fill(comment);
  await page.getByRole('button', { name: 'Save my score' }).click();
  await expect(page.getByText('Score recorded.')).toBeVisible({ timeout: 8000 });
}

const scoreCard = (page: Page, panelistName: string) =>
  page.locator('[aria-label="Panel scores"] > div', { hasText: panelistName });

// ─── C11: edit the panel at any stage; a removed member's score stays ────
test.describe('C11 panel edits keep scores', () => {
  const ID = 'INT-FLOW-I3-C11';
  const JOB_ID = 'JOB-FLOW-I3-C11';
  const JOB_TITLE = 'Flow Suite I3 C11 Role';
  const NAME = 'Flow Suite I3 C11 Candidate';
  let panel1 = '';
  let panel2 = '';

  test.beforeAll(async () => {
    panel1 = await uidOf('panel1');
    panel2 = await uidOf('panel2');
    await seedPanelInterview(ID, JOB_ID, JOB_TITLE, NAME, [
      { id: panel1, name: 'Panel Member One', role: 'panel1' },
      { id: panel2, name: 'Panel Member Two', role: 'panel2' },
    ]);
  });

  test('C11: a panel member removed after scoring keeps their score as a former member, and re-adding restores it', async ({ page, browser }) => {
    // Notifications cannot be deleted (firestore.rules), so only this run's count.
    const started = Date.now();
    // Both panel members score.
    await loginAs(page, 'panel1');
    await scoreAs(page, '/hiring/interviews', NAME, 60, 'FLOW-I3 C11 comment from One');
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await loginAs(page2, 'panel2');
    await scoreAs(page2, '/hiring/interviews', NAME, 80, 'FLOW-I3 C11 comment from Two');

    // The recruiter removes Panel Member Two after the scores exist.
    const recCtx = await browser.newContext();
    const rec = await recCtx.newPage();
    await loginAs(rec, 'recruiter');
    await openManage(rec, '/recruiter/interviews', NAME);
    await rec.getByRole('button', { name: 'Remove Panel Member Two from the panel' }).click();
    await rec.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await expect(rec.getByText('Panel Member Two removed from the panel.')).toBeVisible({ timeout: 8000 });

    // Score view: both scores, Two marked former, One not.
    await expect(scoreCard(rec, 'Panel Member One')).toContainText('60/100');
    await expect(scoreCard(rec, 'Panel Member One')).not.toContainText('Former panel member');
    await expect(scoreCard(rec, 'Panel Member Two')).toContainText('80/100');
    await expect(scoreCard(rec, 'Panel Member Two')).toContainText('Former panel member');
    await expect(scoreCard(rec, 'Panel Member Two')).toContainText('FLOW-I3 C11 comment from Two');
    // The average still counts both.
    await rec.keyboard.press('Escape');
    await rec.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await expect(interviewRow(rec, NAME)).toContainText('Avg: 70', { timeout: 8000 });

    // Stored state: panel and panelIds changed together; the score document stays.
    await signInAs('admin');
    const { db } = emulatorApp();
    const parent = (await getDoc(doc(db, 'Interviews', ID))).data()!;
    expect(parent.panelIds).toEqual([panel1]);
    expect(parent.panel.map((p: { id: string }) => p.id)).toEqual([panel1]);
    expect((await getDoc(doc(db, 'Interviews', ID, 'scores', panel2))).data()?.score).toBe(80);

    // The removed member can no longer score: positive control first (their dialog shows the scores).
    await openManage(page2, '/hiring/interviews', NAME);
    await expect(scoreCard(page2, 'Panel Member Two')).toContainText('80/100');
    await expect(page2.getByText("Only members of this interview's panel can score it.")).toBeVisible();
    await expect(page2.getByRole('button', { name: 'Save my score' })).toHaveCount(0);

    // Re-adding brings their score back as current, and invites them again.
    await openManage(rec, '/recruiter/interviews', NAME);
    await rec.getByLabel('Add a panel member').selectOption({ label: 'Panel Member Two' });
    await rec.getByRole('button', { name: 'Add to panel' }).click();
    await expect(rec.getByText('Panel Member Two added to the panel and invited.')).toBeVisible({ timeout: 8000 });
    await expect(scoreCard(rec, 'Panel Member Two')).toContainText('80/100');
    await expect(scoreCard(rec, 'Panel Member Two')).not.toContainText('Former panel member');

    await signInAs('admin');
    const invites = await getDocs(query(collection(db, 'Notifications'), where('relatedId', '==', ID)));
    const thisRun = invites.docs.map((d) => d.data()).filter((n) => n.type === 'interview-panel' && n.createdAt?.toMillis() >= started - 2000);
    expect(thisRun.map((n) => n.userId)).toEqual([panel2]);
    expect((await getDoc(doc(db, 'Interviews', ID))).data()?.panelIds).toEqual([panel1, panel2]);

    await ctx2.close();
    await recCtx.close();
  });
});
