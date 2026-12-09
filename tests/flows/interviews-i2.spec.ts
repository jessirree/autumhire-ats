// Flow suite — Wave I batch I2: interview scheduling rework (C15-C20, INT-1).
// Requirement-row tests are titled "INT-1: ..." (picked up by
// jsonl-reporter.ts and pnpm evidence:regenerate); client-request tests are
// titled "C17: ..." etc. and are regression coverage only.
// Seeds use fixed ids (JOB-FLOW-I2-*, APP-FLOW-I2-*, INT-FLOW-I2-*) and every
// beforeAll resets its own state, so the file passes twice against one
// emulator (HF9). Interviews the app itself creates (auto ids) are deleted
// per job in beforeAll for the same reason.
// Runnable alone: `npx playwright test tests/flows/interviews-i2.spec.ts`.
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
} from 'firebase/firestore';
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: 'Seeded by tests/flows/interviews-i2.spec.ts. Safe to delete.',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

/** `omitAppliedAt` seeds the shape C17 lost: an application with no appliedAt field at all. */
async function seedApplication(
  appId: string, jobId: string, jobTitle: string, candidateId: string, candidateName: string,
  status: string, extra: Record<string, unknown> = {}, omitAppliedAt = false,
) {
  const { db } = emulatorApp();
  await setDoc(doc(db, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: 'flow-i2-seed', byName: 'Flow Seed', at: Timestamp.now() }],
    ...(omitAppliedAt ? {} : { appliedAt: Timestamp.now() }),
    updatedAt: Timestamp.now(),
    ...extra,
  });
}

async function uidOf(role: keyof typeof CREDS | 'panel1' | 'panel2'): Promise<string> {
  const email = role === 'panel1' ? 'panel1@test.autumhire.local'
    : role === 'panel2' ? 'panel2@test.autumhire.local'
    : CREDS[role];
  await signInAs('admin');
  const snap = await getDocs(query(collection(emulatorApp().db, 'Users'), where('email', '==', email)));
  if (snap.empty) throw new Error(`No seeded user ${email}`);
  return snap.docs[0].id;
}

/** Delete the interviews the app created for a job on an earlier run (auto ids). */
async function clearInterviewsForJob(jobId: string) {
  await signInAs('admin');
  const { db } = emulatorApp();
  const snap = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', jobId)));
  for (const d of snap.docs) await deleteDoc(d.ref);
}

async function openScheduler(page: Page) {
  await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Schedule Interview' }).click();
  // The job select is enabled once jobs, applications and staff have loaded.
  await expect(page.locator('#schedule-job')).toBeEnabled({ timeout: 10000 });
}

const candidateList = (page: Page) => page.locator('[aria-label="Eligible candidates"]');

// ─── C17: shortlisted candidates missing from the scheduler ───────────────
test.describe('C17 every shortlisted candidate appears', () => {
  const JOB_ID = 'JOB-FLOW-I2-C17';
  const JOB_TITLE = 'Flow Suite I2 C17 Role';
  const WITH_DATE = 'Flow Suite I2 C17 Dated Candidate';
  const WITHOUT_DATE = 'Flow Suite I2 C17 Undated Candidate';

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication('APP-FLOW-I2-C17-DATED', JOB_ID, JOB_TITLE, 'flow-i2-c17-a', WITH_DATE, 'shortlisted');
    await seedApplication('APP-FLOW-I2-C17-UNDATED', JOB_ID, JOB_TITLE, 'flow-i2-c17-b', WITHOUT_DATE, 'shortlisted', {}, true);
  });

  test('C17: every shortlisted candidate of a job appears in the scheduler, including one with no appliedAt', async ({ page }) => {
    // The fixture really is the missing shape.
    const { db } = emulatorApp();
    expect((await getDoc(doc(db, 'Applications', 'APP-FLOW-I2-C17-UNDATED'))).data()).not.toHaveProperty('appliedAt');

    await loginAs(page, 'recruiter');
    await openScheduler(page);
    await page.locator('#schedule-job').selectOption(JOB_ID);
    await expect(candidateList(page).getByText(WITH_DATE)).toBeVisible({ timeout: 8000 });
    await expect(candidateList(page).getByText(WITHOUT_DATE)).toBeVisible();
  });
});

// ─── C15: scheduling starts from a job ───────────────────────────────────
test.describe('C15 schedule by job', () => {
  const JOB_ID = 'JOB-FLOW-I2-C15';
  const OTHER_JOB_ID = 'JOB-FLOW-I2-C15-OTHER';
  const JOB_TITLE = 'Flow Suite I2 C15 Role';
  const NAMES = {
    shortlisted: 'Flow Suite I2 C15 Shortlisted',
    interview: 'Flow Suite I2 C15 Second Round',
    longlisted: 'Flow Suite I2 C15 Longlisted',
    applied: 'Flow Suite I2 C15 New',
    archived: 'Flow Suite I2 C15 Archived Shortlisted',
    otherJob: 'Flow Suite I2 C15 Other Job Shortlisted',
  };

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await setDoc(doc(db, 'Jobs', OTHER_JOB_ID), baseJob(OTHER_JOB_ID, 'Flow Suite I2 C15 Other Role'));
    await seedApplication('APP-FLOW-I2-C15-S', JOB_ID, JOB_TITLE, 'flow-i2-c15-s', NAMES.shortlisted, 'shortlisted');
    await seedApplication('APP-FLOW-I2-C15-I', JOB_ID, JOB_TITLE, 'flow-i2-c15-i', NAMES.interview, 'interview');
    await seedApplication('APP-FLOW-I2-C15-L', JOB_ID, JOB_TITLE, 'flow-i2-c15-l', NAMES.longlisted, 'longlisted');
    await seedApplication('APP-FLOW-I2-C15-A', JOB_ID, JOB_TITLE, 'flow-i2-c15-a', NAMES.applied, 'applied');
    await seedApplication('APP-FLOW-I2-C15-X', JOB_ID, JOB_TITLE, 'flow-i2-c15-x', NAMES.archived, 'shortlisted', { archived: true });
    await seedApplication('APP-FLOW-I2-C15-O', OTHER_JOB_ID, 'Flow Suite I2 C15 Other Role', 'flow-i2-c15-o', NAMES.otherJob, 'shortlisted');
  });

  test("C15: scheduling starts from a job and lists only that job's eligible candidates", async ({ page }) => {
    await loginAs(page, 'recruiter');
    await openScheduler(page);
    // Positive control first: the job picker is loaded and offers this job.
    await expect(page.locator('#schedule-job option', { hasText: JOB_TITLE })).toHaveCount(1);
    // No candidate list until a job is picked.
    await expect(candidateList(page)).toHaveCount(0);

    await page.locator('#schedule-job').selectOption(JOB_ID);
    await expect(candidateList(page).getByText(NAMES.shortlisted)).toBeVisible({ timeout: 8000 });
    await expect(candidateList(page).getByText(NAMES.interview)).toBeVisible();
    for (const absent of [NAMES.longlisted, NAMES.applied, NAMES.archived, NAMES.otherJob]) {
      await expect(candidateList(page).getByText(absent)).toHaveCount(0);
    }

    // Search narrows within the job.
    await page.getByLabel('Search candidates').fill('Second Round');
    await expect(candidateList(page).getByText(NAMES.interview)).toBeVisible();
    await expect(candidateList(page).getByText(NAMES.shortlisted)).toHaveCount(0);
  });
});

// ─── C16: filled jobs drop out of the job picker ─────────────────────────
test.describe('C16 filled jobs are not offered', () => {
  const OPEN = { id: 'JOB-FLOW-I2-C16-OPEN', title: 'Flow Suite I2 C16 Open Role' };
  const FILLED = { id: 'JOB-FLOW-I2-C16-FILLED', title: 'Flow Suite I2 C16 Filled Role' };
  const TWO_POSTS = { id: 'JOB-FLOW-I2-C16-TWO', title: 'Flow Suite I2 C16 Two Posts One Hire' };
  const CLOSED = { id: 'JOB-FLOW-I2-C16-CLOSED', title: 'Flow Suite I2 C16 Closed Role' };
  const DRAFT = { id: 'JOB-FLOW-I2-C16-DRAFT', title: 'Flow Suite I2 C16 Draft Role' };
  const CANCELLED = { id: 'JOB-FLOW-I2-C16-CANCELLED', title: 'Flow Suite I2 C16 Cancelled Role' };
  const REQ_ID = 'REQ-FLOW-I2-C16-TWO';

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Requisitions', REQ_ID), {
      referenceNumber: REQ_ID, positionId: 'flow', positionTitle: TWO_POSTS.title, department: 'QA',
      grade: '4b', priority: 'medium', vacancies: 2, advertType: 'external', questions: [], history: [],
      status: 'published', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'Jobs', OPEN.id), baseJob(OPEN.id, OPEN.title));
    await setDoc(doc(db, 'Jobs', FILLED.id), baseJob(FILLED.id, FILLED.title));
    await setDoc(doc(db, 'Jobs', TWO_POSTS.id), baseJob(TWO_POSTS.id, TWO_POSTS.title, { requisitionId: REQ_ID }));
    await setDoc(doc(db, 'Jobs', CLOSED.id), baseJob(CLOSED.id, CLOSED.title, { status: 'Closed' }));
    await setDoc(doc(db, 'Jobs', DRAFT.id), baseJob(DRAFT.id, DRAFT.title, { status: 'Draft' }));
    await setDoc(doc(db, 'Jobs', CANCELLED.id), baseJob(CANCELLED.id, CANCELLED.title, { status: 'Cancelled' }));
    // One hire fills a job with no requisition; one hire of two does not.
    await seedApplication('APP-FLOW-I2-C16-HIRED', FILLED.id, FILLED.title, 'flow-i2-c16-h', 'Flow Suite I2 C16 Hire', 'hired');
    await seedApplication('APP-FLOW-I2-C16-HIRED-2', TWO_POSTS.id, TWO_POSTS.title, 'flow-i2-c16-h2', 'Flow Suite I2 C16 Hire Two', 'hired');
  });

  test('C16: a filled job is not offered in the scheduler', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await openScheduler(page);
    const option = (title: string) => page.locator('#schedule-job option', { hasText: title });
    // Positive control: an unfilled job is offered, so the list has loaded.
    await expect(option(OPEN.title)).toHaveCount(1);
    await expect(option(FILLED.title)).toHaveCount(0);
    // Two positions, one hire: still open. Closed to applications: still offered.
    await expect(option(TWO_POSTS.title)).toHaveCount(1);
    await expect(option(CLOSED.title)).toHaveCount(1);
    await expect(option(DRAFT.title)).toHaveCount(0);
    await expect(option(CANCELLED.title)).toHaveCount(0);
  });
});

// ─── C20: bulk invite ────────────────────────────────────────────────────
test.describe('C20 bulk invite', () => {
  const JOB_ID = 'JOB-FLOW-I2-BULK';
  const JOB_TITLE = 'Flow Suite I2 Bulk Role';
  // Alphabetical, which is the order the dialog lists and staggers them in.
  const APPS = [
    ['APP-FLOW-I2-BULK-1', 'flow-i2-bulk-1', 'Flow Suite I2 Bulk Candidate A'],
    ['APP-FLOW-I2-BULK-2', 'flow-i2-bulk-2', 'Flow Suite I2 Bulk Candidate B'],
    ['APP-FLOW-I2-BULK-3', 'flow-i2-bulk-3', 'Flow Suite I2 Bulk Candidate C'],
  ] as const;

  test.beforeAll(async () => {
    await clearInterviewsForJob(JOB_ID);
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    for (const [appId, candId, name] of APPS) {
      await seedApplication(appId, JOB_ID, JOB_TITLE, candId, name, 'shortlisted');
    }
  });

  test('C20: bulk-inviting 3 candidates creates 3 interviews and 3 invitations, staggered by duration', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await openScheduler(page);
    await page.locator('#schedule-job').selectOption(JOB_ID);
    await expect(candidateList(page).getByText(APPS[0][2])).toBeVisible({ timeout: 8000 });
    await page.getByLabel('Select all candidates').check();
    await expect(page.getByText('3 selected')).toBeVisible();

    await page.locator('#schedule-at').fill('2027-06-15T10:00');
    await page.locator('#schedule-duration').fill('45');
    await page.getByLabel(/Stagger start times/).check();
    await page.locator('[aria-label="Panel members"]').getByText('Panel Member One').click();
    await page.locator('#schedule-location').fill('https://meet.example.com/flow-i2-bulk');
    await page.getByRole('button', { name: 'Schedule & Notify (3)' }).click();
    await expect(page.getByText('Scheduled 3 interviews and sent the invitations.')).toBeVisible({ timeout: 15000 });

    await signInAs('admin');
    const { db } = emulatorApp();
    const ivSnap = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', JOB_ID)));
    expect(ivSnap.size).toBe(3);
    const byApp = new Map(ivSnap.docs.map((d) => [d.data().applicationId as string, { id: d.id, ...d.data() }]));
    const expectedTimes = ['2027-06-15T10:00', '2027-06-15T10:45', '2027-06-15T11:30'];
    for (let i = 0; i < APPS.length; i++) {
      const [appId, candId] = APPS[i];
      const iv = byApp.get(appId) as Record<string, unknown> & { id: string };
      expect(iv, `interview for ${appId}`).toBeTruthy();
      expect(iv.scheduledAt).toBe(expectedTimes[i]);
      expect(iv.candidateId).toBe(candId);
      // One invitation per candidate, addressed to that candidate.
      const notes = await getDocs(query(collection(db, 'Notifications'), where('relatedId', '==', iv.id)));
      const invites = notes.docs.map((d) => d.data()).filter((n) => n.type === 'interview');
      expect(invites).toHaveLength(1);
      expect(invites[0].userId).toBe(candId);
      // And the application moved to the interview stage.
      expect((await getDoc(doc(db, 'Applications', appId))).data()?.status).toBe('interview');
    }
  });
});

// ─── INT-1 (C18): invitations to the candidate and the panel ─────────────
test.describe('INT-1 invitations', () => {
  const JOB_ID = 'JOB-FLOW-I2-INVITE';
  const JOB_TITLE = 'Flow Suite I2 Invite Role';
  const APP_ID = 'APP-FLOW-I2-INVITE';
  const NAME = 'Flow Suite I2 Invite Candidate';
  const CAND_ID = 'flow-i2-invite-cand';

  test.beforeAll(async () => {
    await clearInterviewsForJob(JOB_ID);
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication(APP_ID, JOB_ID, JOB_TITLE, CAND_ID, NAME, 'shortlisted');
  });

  test('INT-1: scheduling notifies the candidate and every panel member, with the date and a link', async ({ page }) => {
    const [panel1, panel2, recruiter] = [await uidOf('panel1'), await uidOf('panel2'), await uidOf('recruiter')];

    await loginAs(page, 'recruiter');
    await openScheduler(page);
    await page.locator('#schedule-job').selectOption(JOB_ID);
    await candidateList(page).getByText(NAME).click();
    await page.locator('#schedule-at').fill('2027-06-15T10:00');
    await page.locator('#schedule-mode').selectOption('in-person');
    await page.locator('#schedule-location').fill('Flow Suite Room 4');
    const panel = page.locator('[aria-label="Panel members"]');
    await panel.getByText('Panel Member One').click();
    await panel.getByText('Panel Member Two').click();
    await page.getByRole('button', { name: 'Schedule & Notify' }).click();
    await expect(page.getByText('Scheduled 1 interview and sent the invitations.')).toBeVisible({ timeout: 15000 });

    await signInAs('admin');
    const { db } = emulatorApp();
    const ivSnap = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', JOB_ID)));
    expect(ivSnap.size).toBe(1);
    const iv = ivSnap.docs[0];
    expect(iv.data().scheduledById).toBe(recruiter);
    expect(iv.data().scheduledByName).toBe('Test Recruiter');

    const notes = (await getDocs(query(collection(db, 'Notifications'), where('relatedId', '==', iv.id)))).docs.map((d) => d.data());
    const candidateInvite = notes.filter((n) => n.type === 'interview');
    expect(candidateInvite.map((n) => n.userId)).toEqual([CAND_ID]);
    expect(candidateInvite[0].body).toContain('Tuesday 15 June 2027 at 10:00');
    expect(candidateInvite[0].body).toContain('Flow Suite Room 4');
    expect(candidateInvite[0].body).toContain(`${BASE_URL}/candidate/dashboard`);

    const panelInvites = notes.filter((n) => n.type === 'interview-panel');
    expect(panelInvites.map((n) => n.userId).sort()).toEqual([panel1, panel2].sort());
    for (const n of panelInvites) {
      expect(n.body).toContain(NAME);
      expect(n.body).toContain(JOB_TITLE);
      expect(n.body).toContain('Tuesday 15 June 2027 at 10:00');
      expect(n.body).toContain('In person');
      expect(n.body).toContain('Flow Suite Room 4');
      // Both panel members are hiring managers: their interviews page.
      expect(n.body).toContain(`${BASE_URL}/hiring/interviews`);
    }
  });
});
