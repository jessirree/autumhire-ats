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
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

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
  await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: 'flow-i3-seed', byName: 'Flow Seed', at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
  }));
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
    // Several browser contexts and logins: more than the suite's 30s default.
    test.setTimeout(90_000);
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
  status: 'scheduled' | 'completed' | 'cancelled' = 'scheduled',
) {
  await signInAs('admin');
  const { db } = emulatorApp();
  const ref = doc(db, 'Interviews', id);
  await setDoc(ref, {
    applicationId: `APP-${id}`, jobId, jobTitle, candidateId: `flow-i3-cand-${id}`, candidateName,
    candidateEmail: 'flow-i3@test.autumhire.local', scheduledAt: '2027-09-01T10:00', durationMinutes: 45,
    mode: 'video', locationOrLink: 'https://meet.example.com/flow-i3', candidateInstructions: '',
    panel: panel.map(({ id: pid, name }) => ({ id: pid, name })), panelIds: panel.map((p) => p.id),
    status, candidateResponse: 'pending', declineReason: '',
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
    // Several browser contexts and logins: more than the suite's 30s default.
    test.setTimeout(90_000);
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
    await expect(interviewRow(rec, NAME).getByTestId('panel-average')).toHaveText('70 from 2 panelists', { timeout: 8000 });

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

// ─── C12: the average reflects every panelist, and survives concurrent saves ─
test.describe('C12 panel average', () => {
  const ID = 'INT-FLOW-I3-C12';
  const JOB_ID = 'JOB-FLOW-I3-C12';
  const JOB_TITLE = 'Flow Suite I3 C12 Role';
  const NAME = 'Flow Suite I3 C12 Candidate';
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

  test('C12: two panelists saving in the same second both keep their score, and the average reflects both', async ({ browser }) => {
    // Several browser contexts and logins: more than the suite's 30s default.
    test.setTimeout(90_000);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await loginAs(a, 'panel1');
    await loginAs(b, 'panel2');
    // Both dialogs are open, with nobody's score loaded yet, before either saves.
    for (const [page, score, comment] of [[a, 55, 'FLOW-I3 C12 from One'], [b, 85, 'FLOW-I3 C12 from Two']] as const) {
      await openManage(page, '/hiring/interviews', NAME);
      await page.locator('input[type="number"]').fill(String(score));
      await page.getByPlaceholder('Detailed comments…').fill(comment);
    }
    await Promise.all([
      a.getByRole('button', { name: 'Save my score' }).click(),
      b.getByRole('button', { name: 'Save my score' }).click(),
    ]);
    await expect(a.getByText('Score recorded.')).toBeVisible({ timeout: 8000 });
    await expect(b.getByText('Score recorded.')).toBeVisible({ timeout: 8000 });

    // Each panelist's own dialog, refreshed after the save, shows both scores.
    for (const page of [a, b]) {
      await expect(scoreCard(page, 'Panel Member One')).toContainText('55/100');
      await expect(scoreCard(page, 'Panel Member Two')).toContainText('85/100');
    }

    // The interviews list shows the average of both, with the count.
    const recCtx = await browser.newContext();
    const rec = await recCtx.newPage();
    await loginAs(rec, 'recruiter');
    await rec.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await expect(interviewRow(rec, NAME).getByTestId('panel-average')).toHaveText('70 from 2 panelists', { timeout: 8000 });

    // Both stored as their own documents, written within the same second.
    await signInAs('admin');
    const { db } = emulatorApp();
    const one = (await getDoc(doc(db, 'Interviews', ID, 'scores', panel1))).data();
    const two = (await getDoc(doc(db, 'Interviews', ID, 'scores', panel2))).data();
    expect(one).toMatchObject({ score: 55, comments: 'FLOW-I3 C12 from One' });
    expect(two).toMatchObject({ score: 85, comments: 'FLOW-I3 C12 from Two' });
    expect(Math.abs(one!.recordedAt.toMillis() - two!.recordedAt.toMillis())).toBeLessThan(1000);

    await Promise.all([ctxA.close(), ctxB.close(), recCtx.close()]);
  });
});

// ─── C11: adding to a finished interview sends no invitation ─────────────
test.describe('C11 panel edits after the interview', () => {
  const ID = 'INT-FLOW-I3-C11-DONE';
  const NAME = 'Flow Suite I3 C11 Completed Candidate';
  let panel2 = '';

  test.beforeAll(async () => {
    const panel1 = await uidOf('panel1');
    panel2 = await uidOf('panel2');
    await seedPanelInterview(ID, 'JOB-FLOW-I3-C11-DONE', 'Flow Suite I3 C11 Completed Role', NAME,
      [{ id: panel1, name: 'Panel Member One', role: 'panel1' }], 'completed');
  });

  test('C11: a member added to a completed interview joins the panel without an invitation to it', async ({ page }) => {
    const started = Date.now();
    await loginAs(page, 'recruiter');
    await openManage(page, '/recruiter/interviews', NAME);
    // Theme (audit I3 #11): Remove uses the destructive token, --fiery-red #C0392B.
    await expect(page.getByRole('button', { name: 'Remove Panel Member One from the panel' })).toHaveCSS('color', 'rgb(192, 57, 43)');
    await page.getByLabel('Add a panel member').selectOption({ label: 'Panel Member Two' });
    await page.getByRole('button', { name: 'Add to panel' }).click();
    await expect(page.getByText('Panel Member Two added to the panel. No invitation sent: this interview is completed.'))
      .toBeVisible({ timeout: 8000 });

    // Positive control: the add itself happened...
    await signInAs('admin');
    const { db } = emulatorApp();
    expect((await getDoc(doc(db, 'Interviews', ID))).data()?.panelIds).toContain(panel2);
    // ...and no panel invitation was written for it.
    const sent = await getDocs(query(collection(db, 'Notifications'), where('relatedId', '==', ID)));
    expect(sent.docs.map((d) => d.data()).filter((n) => n.type === 'interview-panel' && n.createdAt?.toMillis() >= started - 2000)).toEqual([]);
  });
});

// ─── C11: a slow reload after a save must not switch the dialog ──────────
test.describe('C11 Manage dialog after a slow save', () => {
  const JOB_ID = 'JOB-FLOW-I3-C11-STALE';
  const JOB_TITLE = 'Flow Suite I3 C11 Stale Role';
  const A = { id: 'INT-FLOW-I3-STALE-A', name: 'Flow Suite I3 Stale First' };
  const B = { id: 'INT-FLOW-I3-STALE-B', name: 'Flow Suite I3 Stale Second' };

  test.beforeAll(async () => {
    const panel1 = await uidOf('panel1');
    const panel = [{ id: panel1, name: 'Panel Member One', role: 'panel1' as const }];
    await seedPanelInterview(A.id, JOB_ID, JOB_TITLE, A.name, panel);
    await seedPanelInterview(B.id, JOB_ID, JOB_TITLE, B.name, panel);
  });

  test('C11: closing the dialog and opening another interview while a save reloads keeps the other interview open', async ({ page }) => {
    test.setTimeout(60_000);
    await loginAs(page, 'panel1');
    await openManage(page, '/hiring/interviews', A.name);
    await page.locator('input[type="number"]').fill('66');

    // Hold back every Firestore query sent from now on, so the reload that
    // follows the save is still running when the user moves on.
    let delayMs = 0;
    await page.route(/Firestore\/Listen\/channel/, async (route) => {
      if (delayMs && route.request().method() === 'POST') await new Promise((r) => setTimeout(r, delayMs));
      await route.continue();
    });
    delayMs = 5000;
    await page.getByRole('button', { name: 'Save my score' }).click();
    await expect(page.getByText('Score recorded.')).toBeVisible({ timeout: 8000 });

    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await interviewRow(page, B.name).getByRole('button', { name: 'Manage' }).click();
    await expect(page.getByRole('heading', { name: B.name })).toBeVisible(); // B is open
    await page.locator('input[type="number"]').fill('12');

    // A's reload lands: the list shows A's new average...
    await expect(interviewRow(page, A.name).getByTestId('panel-average')).toHaveText('66 from 1 panelist', { timeout: 20_000 });
    delayMs = 0;
    // ...and the dialog still shows B, with the draft typed for B.
    await expect(page.getByRole('heading', { name: B.name })).toBeVisible();
    await expect(page.getByRole('heading', { name: A.name })).toHaveCount(0);
    await expect(page.locator('input[type="number"]')).toHaveValue('12');
  });
});

test.describe('C12 sort by panel average', () => {
  const JOB_ID = 'JOB-FLOW-I3-C12-SORT';
  const JOB_TITLE = 'Flow Suite I3 C12 Sort Role';
  const ROWS = {
    high: { id: 'INT-FLOW-I3-SORT-HIGH', name: 'Flow Suite I3 Sort High' },
    low: { id: 'INT-FLOW-I3-SORT-LOW', name: 'Flow Suite I3 Sort Low' },
    none: { id: 'INT-FLOW-I3-SORT-NONE', name: 'Flow Suite I3 Sort Unscored' },
  };

  test.beforeAll(async () => {
    const panel1 = await uidOf('panel1');
    const panel = [{ id: panel1, name: 'Panel Member One', role: 'panel1' as const }];
    for (const r of Object.values(ROWS)) await seedPanelInterview(r.id, JOB_ID, JOB_TITLE, r.name, panel);
    await signInAs('panel1');
    const { db } = emulatorApp();
    for (const [r, score] of [[ROWS.high, 90], [ROWS.low, 40]] as const) {
      await setDoc(doc(db, 'Interviews', r.id, 'scores', panel1), {
        panelistId: panel1, panelistName: 'Panel Member One', score, comments: '', recordedAt: Timestamp.now(),
      });
    }
  });

  test('C12: sorting by panel average works both ways, with unscored interviews last', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await page.getByLabel('Filter by job').selectOption(JOB_ID);
    const names = page.locator('tbody tr td:first-child a');
    // Positive control: all three rows rendered, the unscored one saying so.
    await expect(page.locator('tbody tr')).toHaveCount(3, { timeout: 8000 });
    await expect(interviewRow(page, ROWS.none.name).getByTestId('panel-average')).toHaveText('Not scored');
    await expect(interviewRow(page, ROWS.high.name).getByTestId('panel-average')).toHaveText('90 from 1 panelist');

    const header = page.getByRole('columnheader', { name: /Panel Average/ });
    await header.click(); // a new column starts descending
    await expect(names).toHaveText([ROWS.high.name, ROWS.low.name, ROWS.none.name]);
    await header.click(); // ascending: unscored is still last
    await expect(names).toHaveText([ROWS.low.name, ROWS.high.name, ROWS.none.name]);
  });
});

// ─── C13: panel comments in the job report export ────────────────────────
/** A worksheet of a downloaded xlsx as rows of cell text, found by sheet name. */
async function readXlsxSheet(buf: Buffer, sheetName: string): Promise<string[][]> {
  const JSZip = (await import('jszip')).default;
  const book = await JSZip.loadAsync(buf);
  const text = async (path: string) => (book.file(path) ? await book.file(path)!.async('text') : '');
  const decode = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const workbook = await text('xl/workbook.xml');
  // Attribute order is not fixed, so read each tag's attributes separately.
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const sheets = [...workbook.matchAll(/<sheet\s[^>]*>/g)].map((m) => ({ name: decode(attr(m[0], 'name') ?? ''), rid: attr(m[0], 'r:id') }));
  const sheet = sheets.find((x) => x.name === sheetName);
  if (!sheet?.rid) throw new Error(`No sheet named ${sheetName}; sheets: ${sheets.map((x) => x.name).join(', ')}`);
  const rels = await text('xl/_rels/workbook.xml.rels');
  const target = [...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).filter((t) => attr(t, 'Id') === sheet.rid).map((t) => attr(t, 'Target'))[0];
  if (!target) throw new Error(`No relationship ${sheet.rid}`);
  const xml = await text(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  const shared = [...(await text('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decode([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))
  );
  return [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
    [...row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const attrs = c[1];
      const body = c[2] ?? '';
      if (/t="s"/.test(attrs)) return shared[Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1])] ?? '';
      if (/t="inlineStr"/.test(attrs)) return decode([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
      return decode(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '');
    })
  );
}

test.describe('C13 panel comments in the job report', () => {
  const ID = 'INT-FLOW-I3-C13';
  const JOB_ID = 'JOB-FLOW-I3-C13';
  const JOB_TITLE = 'Flow Suite I3 C13 Role';
  const NAME = 'Flow Suite I3 C13 Candidate';
  const CURRENT = 'FLOW-I3 C13: clear thinker, strong on survey design';
  const FORMER = 'FLOW-I3 C13: written before leaving the panel';

  test.beforeAll(async () => {
    const panel1 = await uidOf('panel1');
    const panel2 = await uidOf('panel2');
    await seedPanelInterview(ID, JOB_ID, JOB_TITLE, NAME, [
      { id: panel1, name: 'Panel Member One', role: 'panel1' },
      { id: panel2, name: 'Panel Member Two', role: 'panel2' },
    ]);
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication(`APP-${ID}`, JOB_ID, JOB_TITLE, `flow-i3-cand-${ID}`, NAME, 'interview');
    // Each panelist writes their own score while on the panel...
    for (const [role, uid, name, score, comments] of [
      ['panel1', panel1, 'Panel Member One', 60, CURRENT],
      ['panel2', panel2, 'Panel Member Two', 80, FORMER],
    ] as const) {
      await signInAs(role);
      await setDoc(doc(db, 'Interviews', ID, 'scores', uid), { panelistId: uid, panelistName: name, score, comments, recordedAt: Timestamp.now() });
    }
    // ...then Panel Member Two is taken off it.
    await signInAs('admin');
    await setDoc(doc(db, 'Interviews', ID), { panel: [{ id: panel1, name: 'Panel Member One' }], panelIds: [panel1] }, { merge: true });
  });

  test("C13: the job's Excel export has a Panel comments sheet with current and former members' comments", async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: NAME })).toHaveCount(1, { timeout: 8000 });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'Export to Excel' }).click(),
    ]);
    const chunks: Buffer[] = [];
    for await (const chunk of (await download.createReadStream())!) chunks.push(chunk as Buffer);
    const buf = Buffer.concat(chunks);

    // The applications sheet is still there, with the candidate.
    expect((await readXlsxSheet(buf, 'Applications')).map((r) => r[0])).toContain(NAME);

    const rows = await readXlsxSheet(buf, 'Panel comments');
    expect(rows[0]).toEqual(['Candidate', 'Interview', 'Panelist', 'Former panel member', 'Score', 'Comment', 'Recorded']);
    const byPanelist = new Map(rows.slice(1).map((r) => [r[2], r]));
    expect(byPanelist.get('Panel Member One')?.slice(0, 6)).toEqual([NAME, '2027-09-01 10:00', 'Panel Member One', 'No', '60', CURRENT]);
    expect(byPanelist.get('Panel Member Two')?.slice(0, 6)).toEqual([NAME, '2027-09-01 10:00', 'Panel Member Two', 'Yes', '80', FORMER]);
    // The Recorded cell is a real date (a number of days), not text.
    expect(Number(byPanelist.get('Panel Member One')?.[6])).toBeGreaterThan(40000);
    expect(rows).toHaveLength(3);
  });
});

// ─── INT-4: the printable interview report ───────────────────────────────
test.describe('INT-4 interview report', () => {
  const ID = 'INT-FLOW-I3-REPORT';
  const JOB_ID = 'JOB-FLOW-I3-REPORT';
  const JOB_TITLE = 'Flow Suite I3 Report Role';
  const NAME = 'Flow Suite I3 Report Candidate';
  const CURRENT = 'FLOW-I3 REPORT: structured answers throughout';
  const FORMER = 'FLOW-I3 REPORT: scored before leaving the panel';
  const NOTES = 'FLOW-I3 REPORT consensus: proceed to offer';

  test.beforeAll(async () => {
    const panel1 = await uidOf('panel1');
    const panel2 = await uidOf('panel2');
    await seedPanelInterview(ID, JOB_ID, JOB_TITLE, NAME, [
      { id: panel1, name: 'Panel Member One', role: 'panel1' },
      { id: panel2, name: 'Panel Member Two', role: 'panel2' },
    ]);
    const { db } = emulatorApp();
    for (const [role, uid, name, score, comments] of [
      ['panel1', panel1, 'Panel Member One', 64, CURRENT],
      ['panel2', panel2, 'Panel Member Two', 77, FORMER],
    ] as const) {
      await signInAs(role);
      await setDoc(doc(db, 'Interviews', ID, 'scores', uid), { panelistId: uid, panelistName: name, score, comments, recordedAt: Timestamp.now() });
    }
    // Panel Member Two leaves the panel; the interview is completed with a staff-only writeup.
    await signInAs('admin');
    await setDoc(doc(db, 'Interviews', ID), { panel: [{ id: panel1, name: 'Panel Member One' }], panelIds: [panel1], status: 'completed' }, { merge: true });
    await setDoc(doc(db, 'Interviews', ID, 'staff', 'details'), { questions: ['FLOW-I3 REPORT question'], result: 'recommended', notes: NOTES });
  });

  test('INT-4: the printable interview report shows every panelist score and comment, former members flagged, the average and the result', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await openManage(page, '/recruiter/interviews', NAME);
    const [report] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 10000 }),
      page.getByRole('button', { name: 'Export / Print Report' }).click(),
    ]);
    // Keep the print dialog from blocking the popup's page.
    await report.evaluate(() => { window.print = () => undefined; }).catch(() => undefined);
    const table = report.locator('table.scores');
    await expect(table).toBeVisible({ timeout: 8000 });
    const one = table.locator('tr', { hasText: 'Panel Member One' });
    const two = table.locator('tr', { hasText: 'Panel Member Two' });
    await expect(one).toContainText('64/100');
    await expect(one).toContainText(CURRENT);
    await expect(one).not.toContainText('former panel member');
    await expect(two).toContainText('(former panel member)');
    await expect(two).toContainText('77/100');
    await expect(two).toContainText(FORMER);
    await expect(report.locator('.avg')).toContainText('70.5');
    await expect(report.locator('.avg')).toContainText('Avg. of 2 panelists');
    await expect(report.locator('.verdict')).toContainText('recommended');
    await expect(report.locator('body')).toContainText(NOTES);
    await expect(report.locator('ol.questions')).toContainText('FLOW-I3 REPORT question');
    await report.close();
  });
});
