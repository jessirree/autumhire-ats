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
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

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
  await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: 'flow-i2-seed', byName: 'Flow Seed', at: Timestamp.now() }],
    ...(omitAppliedAt ? {} : { appliedAt: Timestamp.now() }),
    updatedAt: Timestamp.now(),
    ...extra,
  }));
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
    // SEC-3 M5-M10: no role rewrites a published requisition wholesale, so a
    // re-run's reset goes past the rules.
    await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Requisitions', REQ_ID), {
      referenceNumber: REQ_ID, positionId: 'flow', positionTitle: TWO_POSTS.title, department: 'QA',
      grade: '4b', priority: 'medium', vacancies: 2, advertType: 'external', questions: [], history: [],
      status: 'published', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    }));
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
    const panel1 = await uidOf('panel1');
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
      expect(iv.candidateResponse).toBe('pending');
      // One invitation per candidate, addressed to that candidate.
      const notes = await getDocs(query(collection(db, 'Notifications'), where('relatedId', '==', iv.id)));
      const invites = notes.docs.map((d) => d.data()).filter((n) => n.type === 'interview');
      expect(invites).toHaveLength(1);
      expect(invites[0].userId).toBe(candId);
      // And the panel member was invited to each interview.
      expect(notes.docs.map((d) => d.data()).filter((n) => n.type === 'interview-panel').map((n) => n.userId)).toEqual([panel1]);
      // And the application moved to the interview stage.
      expect((await getDoc(doc(db, 'Applications', appId))).data()?.status).toBe('interview');
    }
  });
});

// ─── C20: a selection that went stale is reported, not written over ──────
test.describe('C20 stale selection', () => {
  const JOB_ID = 'JOB-FLOW-I2-STALE';
  const JOB_TITLE = 'Flow Suite I2 Stale Role';
  const KEEP = ['APP-FLOW-I2-STALE-KEEP', 'flow-i2-stale-keep', 'Flow Suite I2 Stale Candidate A'] as const;
  const GONE = ['APP-FLOW-I2-STALE-GONE', 'flow-i2-stale-gone', 'Flow Suite I2 Stale Candidate B'] as const;
  const NOTE = 'Flow Suite I2: rejected after the scheduler opened';

  test.beforeAll(async () => {
    await clearInterviewsForJob(JOB_ID);
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    for (const [appId, candId, name] of [KEEP, GONE]) {
      await seedApplication(appId, JOB_ID, JOB_TITLE, candId, name, 'shortlisted');
    }
  });

  test('C20: a candidate rejected after the scheduler opened is listed as not scheduled, and stays rejected', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await openScheduler(page);
    await page.locator('#schedule-job').selectOption(JOB_ID);
    await expect(candidateList(page).getByText(GONE[2])).toBeVisible({ timeout: 8000 });
    await page.getByLabel('Select all candidates').check();
    await page.locator('#schedule-at').fill('2027-06-16T09:00');
    await page.locator('[aria-label="Panel members"]').getByText('Panel Member One').click();

    // Someone else rejects candidate B after this dialog loaded.
    await signInAs('admin');
    const { db } = emulatorApp();
    await updateDoc(doc(db, 'Applications', GONE[0]), {
      status: 'rejected',
      statusHistory: arrayUnion({ status: 'rejected', byId: 'flow-hm', byName: 'Flow HM', comment: NOTE, at: Timestamp.now() }),
    });

    await page.getByRole('button', { name: 'Schedule & Notify (2)' }).click();
    const problems = page.locator('[aria-label="Scheduling problems"]');
    await expect(problems).toBeVisible({ timeout: 15000 });
    await expect(problems).toContainText(`${GONE[2]}: Not scheduled: the candidate is now Rejected.`);
    await expect(page.getByText('Scheduled 1 interview.')).toBeVisible();

    const ivs = await getDocs(query(collection(db, 'Interviews'), where('jobId', '==', JOB_ID)));
    expect(ivs.docs.map((d) => d.data().applicationId)).toEqual([KEEP[0]]);
    const gone = (await getDoc(doc(db, 'Applications', GONE[0]))).data()!;
    expect(gone.status).toBe('rejected');
    expect(gone.statusHistory.map((h: { comment?: string }) => h.comment)).toContain(NOTE);
    expect((await getDoc(doc(db, 'Applications', KEEP[0]))).data()?.status).toBe('interview');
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

// ─── C19 / INT-1: candidate confirms or declines ─────────────────────────
async function seedInterview(
  id: string, candidateUid: string, candidateName: string, jobTitle: string, recruiterUid: string, panelUid: string,
  extra: Record<string, unknown> = {},
) {
  await signInAs('admin');
  const { db } = emulatorApp();
  // Delete, then create: staff may not overwrite a candidate's response
  // (firestore.rules), so a plain setDoc over an earlier run's confirmed
  // interview is denied. Admins may delete interviews.
  await deleteDoc(doc(db, 'Interviews', id));
  // Deliberately the pre-I2 shape: no candidateResponse field, which must read
  // as pending; and the pre-I3 shape, questions (and a scores array) on the
  // parent, which firestore.rules now refuses from any client, hence the
  // rules-disabled write.
  await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Interviews', id), {
    applicationId: `APP-${id}`, jobId: `JOB-${id}`, jobTitle, candidateId: candidateUid, candidateName,
    candidateEmail: 'flow@test.autumhire.local', scheduledAt: '2027-07-20T14:30', durationMinutes: 30,
    mode: 'video', locationOrLink: 'https://meet.example.com/flow-i2', candidateInstructions: 'Flow Suite I2 instructions',
    panel: [{ id: panelUid, name: 'Panel Member One' }], questions: ['Flow Suite I2 question'], scores: [],
    status: 'scheduled', scheduledById: recruiterUid, scheduledByName: 'Test Recruiter',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    ...extra,
  }));
}

const interviewCard = (page: Page, jobTitle: string) =>
  page.locator('div.border', { has: page.getByRole('heading', { name: `Interview scheduled — ${jobTitle}` }) }).last();

test.describe('C19 candidate response', () => {
  const CONFIRM_ID = 'INT-FLOW-I2-CONFIRM';
  const CONFIRM_JOB = 'Flow Suite I2 Confirm Role';
  const CONFIRM_NAME = 'Flow Suite I2 Confirming Candidate';
  const DECLINE_ID = 'INT-FLOW-I2-DECLINE';
  const DECLINE_JOB = 'Flow Suite I2 Decline Role';
  const DECLINE_NAME = 'Flow Suite I2 Declining Candidate';
  const REASON = 'Flow Suite I2: travelling that week, could we do the 27th?';
  let recruiter = '';
  let panel1 = '';

  test.beforeAll(async () => {
    recruiter = await uidOf('recruiter');
    panel1 = await uidOf('panel1');
    const c5 = await uidOf('candidate5');
    const c6 = await uidOf('candidate6');
    await seedInterview(CONFIRM_ID, c5, CONFIRM_NAME, CONFIRM_JOB, recruiter, panel1);
    await seedInterview(DECLINE_ID, c6, DECLINE_NAME, DECLINE_JOB, recruiter, panel1);
  });

  test('C19: a candidate confirms an interview and the recruiter sees Confirmed', async ({ page, browser }) => {
    await loginAs(page, 'candidate5');
    await page.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    const card = interviewCard(page, CONFIRM_JOB);
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card.getByText('Please let us know if you can attend.')).toBeVisible();
    await card.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(card.getByText('You have confirmed this interview.')).toBeVisible({ timeout: 8000 });

    await signInAs('admin');
    const { db } = emulatorApp();
    const data = (await getDoc(doc(db, 'Interviews', CONFIRM_ID))).data()!;
    expect(data.candidateResponse).toBe('confirmed');
    expect(data.status).toBe('scheduled');

    // The recruiter (and the panel) are told by the Cloud Function.
    const ms = (data.respondedAt as Timestamp).toMillis();
    for (const uid of [recruiter, panel1]) {
      await expect
        .poll(async () => (await getDoc(doc(db, 'Notifications', `interview-response-${CONFIRM_ID}-${ms}-${uid}`))).data()?.title, { timeout: 15000 })
        .toBe(`Interview confirmed: ${CONFIRM_NAME}, ${CONFIRM_JOB}`);
    }

    // Recruiter, separate browser profile, fresh load.
    const staffCtx = await browser.newContext();
    const staffPage = await staffCtx.newPage();
    await loginAs(staffPage, 'recruiter');
    await staffPage.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    const row = staffPage.locator('tr', { hasText: CONFIRM_NAME });
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row.locator('span', { hasText: /^Confirmed$/ })).toBeVisible();
    await staffCtx.close();
  });

  test('C19: a candidate declines with a reason and the recruiter sees it', async ({ page, browser }) => {
    await loginAs(page, 'candidate6');
    await page.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    const card = interviewCard(page, DECLINE_JOB);
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: 'Decline', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('textarea').fill(REASON);
    await dialog.getByRole('button', { name: 'Decline interview' }).click();
    await expect(card.getByText(`You have declined this interview. Reason: ${REASON}`)).toBeVisible({ timeout: 8000 });

    await signInAs('admin');
    const { db } = emulatorApp();
    const data = (await getDoc(doc(db, 'Interviews', DECLINE_ID))).data()!;
    expect(data.candidateResponse).toBe('declined');
    expect(data.declineReason).toBe(REASON);
    const ms = (data.respondedAt as Timestamp).toMillis();
    await expect
      .poll(async () => (await getDoc(doc(db, 'Notifications', `interview-response-${DECLINE_ID}-${ms}-${recruiter}`))).data()?.body, { timeout: 15000 })
      .toContain(`Reason: ${REASON}`);

    const staffCtx = await browser.newContext();
    const staffPage = await staffCtx.newPage();
    await loginAs(staffPage, 'recruiter');
    await staffPage.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    const row = staffPage.locator('tr', { hasText: DECLINE_NAME });
    await expect(row).toBeVisible({ timeout: 8000 });
    const badge = row.locator('span', { hasText: /^Declined$/ });
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute('title', REASON);
    await staffCtx.close();
  });
});

// ─── INT-1: what the candidate sees, and does not ────────────────────────
test.describe('INT-1 candidate interview detail', () => {
  const ID = 'INT-FLOW-I2-DETAIL';
  const JOB = 'Flow Suite I2 Detail Role';
  const SECRET_COMMENT = 'FLOW-I2 SECRET PANEL COMMENT';
  const SECRET_NOTES = 'FLOW-I2 SECRET RESULT NOTES';

  test.beforeAll(async () => {
    const recruiter = await uidOf('recruiter');
    const panel1 = await uidOf('panel1');
    const c4 = await uidOf('candidate4');
    const admin = await uidOf('admin');
    // Scores in both places a score has ever lived: the legacy array on the
    // parent and the G6 subcollection. Neither may reach the candidate's page.
    await seedInterview(ID, c4, 'Flow Suite I2 Detail Candidate', JOB, recruiter, panel1, {
      scores: [{ panelistId: panel1, panelistName: 'Panel Member One', score: 63, comments: SECRET_COMMENT }],
      notes: SECRET_NOTES,
      result: 'recommended',
    });
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Interviews', ID, 'scores', admin), {
      panelistId: admin, panelistName: 'Test Admin', score: 64, comments: SECRET_COMMENT,
    });
  });

  test("INT-1: the candidate's dashboard shows the interview's date, time, mode and place, and no panel score or comment", async ({ page }) => {
    await loginAs(page, 'candidate4');
    await page.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    // Positive control: the card has rendered, with its detail.
    const card = interviewCard(page, JOB);
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card).toContainText('Tuesday, July 20, 2027');
    await expect(card).toContainText('30 mins');
    await expect(card).toContainText('Video call');
    await expect(card).toContainText('https://meet.example.com/flow-i2');
    await expect(card).toContainText('Flow Suite I2 instructions');
    await expect(card.getByRole('button', { name: 'Confirm', exact: true })).toBeVisible();
    // Then the absences, anywhere on the page.
    const body = page.locator('body');
    await expect(body).not.toContainText(SECRET_COMMENT);
    await expect(body).not.toContainText(SECRET_NOTES);
    await expect(body).not.toContainText('Panel Member One');
    await expect(body).not.toContainText('Flow Suite I2 question');
    await expect(card).not.toContainText('63');
    await expect(card).not.toContainText('64');
  });
});
