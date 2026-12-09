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
