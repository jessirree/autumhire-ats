// Flow suite — Wave I batch I1 client change requests that have no
// docs/requirements-source.md row (C-numbered, see docs/wave-i-brief.md §0).
// Titles carry the client request id ("C7: ..."), which jsonl-reporter.ts's
// /^[A-Z]+-\d+:/ deliberately does not match — these are regression
// coverage for client requests, not traceability rows.
// Runnable alone: `npx playwright test tests/flows/client-changes-i1.spec.ts`.
import { test, expect } from '@playwright/test';
import { arrayUnion, collection, doc, getDoc, getDocs, query, setDoc, Timestamp, updateDoc, where } from 'firebase/firestore';
import { BASE_URL, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: 'Seeded by tests/flows/client-changes-i1.spec.ts. Safe to delete.',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

async function seedApplication(
  appId: string, jobId: string, jobTitle: string, candidateId: string, candidateName: string,
  status: string, extra: Record<string, unknown> = {},
) {
  const { db } = emulatorApp();
  await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: candidateId, byName: candidateName, at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    ...extra,
  }));
}

// ─── C7: "Applied" shows as "New" ────────────────────────────────────────
test.describe('C7 Applied shows as New', () => {
  const JOB_ID = 'JOB-FLOW-I1-NEW';
  const JOB_TITLE = 'Flow Suite I1 New Label Role';
  const APP_ID = 'APP-FLOW-I1-NEW';
  const NAME = 'Flow Suite I1 New Label Candidate';

  test.beforeAll(async () => {
    const cand = await signInAs('candidate3');
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication(APP_ID, JOB_ID, JOB_TITLE, cand.uid, NAME, 'applied');
  });

  test('C7: an application in the applied state shows as New to staff and candidate', async ({ page, browser }) => {
    // Stored value is unchanged: still 'applied'.
    const { db } = emulatorApp();
    await signInAs('admin');
    expect((await getDoc(doc(db, 'Applications', APP_ID))).data()?.status).toBe('applied');

    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: NAME });
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row.locator('span', { hasText: /^New$/ })).toHaveCount(1);
    await expect(row).not.toContainText(/applied/i);
    // The status filter offers "New" and it selects this row.
    const statusSelect = page.locator('select').filter({ has: page.locator('option', { hasText: 'All Stages' }) });
    await expect(statusSelect.locator('option', { hasText: /^Applied$/ })).toHaveCount(0);
    await statusSelect.selectOption({ label: 'New' });
    await expect(page).toHaveURL(/status=applied/);
    await expect(page.locator('tr', { hasText: NAME })).toBeVisible();
    // Candidate detail header badge.
    await page.locator('tr', { hasText: NAME }).getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('span', { hasText: /^New$/ }).first()).toBeVisible();

    // Candidate's own dashboard: badge and first timeline step.
    const candCtx = await browser.newContext();
    const candPage = await candCtx.newPage();
    await loginAs(candPage, 'candidate3');
    await candPage.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    const card = candPage.locator('div.border', { has: candPage.getByRole('heading', { name: JOB_TITLE }) }).last();
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card.locator('span', { hasText: /^New$/ })).toHaveCount(1);
    await expect(card.locator('p', { hasText: /^New$/ })).toHaveCount(1);
    await expect(card.locator('span', { hasText: /^applied$/i })).toHaveCount(0);
    await candCtx.close();
  });
});

// ─── C8: bulk actions for New ───────────────────────────────────────────
test.describe('C8 bulk actions for New', () => {
  const JOB_ID = 'JOB-FLOW-I1-BULK';
  const JOB_TITLE = 'Flow Suite I1 Bulk New Role';
  const APPS = [
    ['APP-FLOW-I1-BULK-1', 'flow-i1-bulk-1', 'Flow Suite I1 Bulk Candidate One'],
    ['APP-FLOW-I1-BULK-2', 'flow-i1-bulk-2', 'Flow Suite I1 Bulk Candidate Two'],
    ['APP-FLOW-I1-BULK-3', 'flow-i1-bulk-3', 'Flow Suite I1 Bulk Candidate Three'],
  ] as const;

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    for (const [appId, candId, name] of APPS) {
      await seedApplication(appId, JOB_ID, JOB_TITLE, candId, name, 'applied');
    }
  });

  test('C8: three New candidates can be bulk-moved to the long list', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}&status=applied`, { waitUntil: 'load' });
    for (const [, , name] of APPS) {
      const row = page.locator('tr', { hasText: name });
      await expect(row).toBeVisible({ timeout: 8000 });
      await expect(row).toContainText('New');
    }

    // Select the three via each row's checkbox (not select-all, so the
    // selection is exactly these three regardless of anything else in view).
    for (const [, , name] of APPS) {
      await page.locator('tr', { hasText: name }).locator('input[type="checkbox"]').check();
    }
    await expect(page.getByText('3 candidates selected')).toBeVisible();

    // Someone else acts on candidate 1 after this page loaded: the bulk move
    // must append to the stored history, not overwrite it from the page's
    // stale copy (which would erase this entry).
    await signInAs('admin');
    const { db } = emulatorApp();
    const OTHER_NOTE = 'Flow Suite I1: note added after the list loaded';
    await updateDoc(doc(db, 'Applications', APPS[0][0]), {
      statusHistory: arrayUnion({ status: 'applied', byId: 'flow-hm', byName: 'Flow HM', comment: OTHER_NOTE, at: Timestamp.now() }),
    });

    const apply = page.getByRole('button', { name: 'Apply Action' });
    // No silent no-op: Apply is disabled until an action is chosen.
    await expect(apply).toBeDisabled();
    await page.getByRole('combobox').filter({ hasText: 'Bulk Actions' }).selectOption('Move to Longlist');
    await expect(apply).toBeEnabled();
    // A double-click must run the bulk move once: one toast, one new
    // history entry per candidate (arrayUnion appends, so a second run
    // would show up as a second 'longlisted' entry).
    await apply.dblclick();
    // C8b.2: the move asks first; one confirmation, however many clicks.
    const confirmBox = page.getByRole('alertdialog');
    await expect(confirmBox).toContainText('Move 3 candidates to Longlist?', { timeout: 8000 });
    await confirmBox.getByRole('button', { name: 'Move to Longlist' }).click();
    await expect(page.getByText('3 candidates moved to Longlisted.')).toBeVisible({ timeout: 8000 });
    await page.waitForTimeout(1500); // give a second (unwanted) run time to land
    await expect(page.getByText('3 candidates moved to Longlisted.')).toHaveCount(1);

    for (const [appId] of APPS) {
      const data = (await getDoc(doc(db, 'Applications', appId))).data()!;
      const history = data.statusHistory as { status: string; comment?: string }[];
      expect(data.status, appId).toBe('longlisted');
      expect(history.filter((h) => h.status === 'longlisted'), appId).toHaveLength(1);
      expect(history[history.length - 1].status, appId).toBe('longlisted');
      expect(history, appId).toHaveLength(appId === APPS[0][0] ? 3 : 2);
    }
    const first = (await getDoc(doc(db, 'Applications', APPS[0][0]))).data()!;
    expect((first.statusHistory as { comment?: string }[]).some((h) => h.comment === OTHER_NOTE)).toBe(true);
  });
});

// ─── C5: candidate name links to the candidate ──────────────────────────
test.describe('C5 candidate name links', () => {
  const JOB_ID = 'JOB-FLOW-I1-LINK';
  const JOB_TITLE = 'Flow Suite I1 Name Link Role';
  const A = { id: 'APP-FLOW-I1-LINK-A', cand: 'flow-i1-link-a', name: 'Flow Suite I1 Link Alpha' };
  const B = { id: 'APP-FLOW-I1-LINK-B', cand: 'flow-i1-link-b', name: 'Flow Suite I1 Link Bravo' };
  // Shortlisted, so it is on the hiring manager's dashboard pipeline.
  const C = { id: 'APP-FLOW-I1-LINK-C', cand: 'flow-i1-link-c', name: 'Flow Suite I1 Link Charlie' };

  test.beforeAll(async () => {
    const hmUser = await signInAs('hm');
    await signInAs('admin');
    const { db } = emulatorApp();
    // SEC-3: the HM half of this test reviews the job, so hm@ is on its team.
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      hiringTeam: [{ id: hmUser.uid, name: 'Test Hiring Manager', email: 'hm@test.autumhire.local', role: 'hiring-manager' }],
      hiringTeamIds: [hmUser.uid],
    }));
    // longlisted so both also appear on the hiring manager's Shortlisting page.
    for (const x of [A, B]) await seedApplication(x.id, JOB_ID, JOB_TITLE, x.cand, x.name, 'longlisted');
    await seedApplication(C.id, JOB_ID, JOB_TITLE, C.cand, C.name, 'shortlisted');
  });

  test('C5: clicking a candidate name opens that candidate, and Back returns to the list it came from', async ({ page, browser }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: A.name })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('tr', { hasText: B.name })).toBeVisible();
    await page.getByRole('link', { name: B.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/candidate-detail/${B.id}$`));
    await expect(page.getByRole('heading', { level: 1, name: B.name })).toBeVisible({ timeout: 8000 });
    // Back restores the filtered list the link came from.
    await page.getByRole('button', { name: /back/i }).first().click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/applications\\?job=${JOB_ID}`));

    // From another list (Candidates), Back returns there, not to Applications.
    await page.goto(`${BASE_URL}/recruiter/candidates`, { waitUntil: 'load' });
    await page.getByRole('link', { name: B.name, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: B.name })).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: /back/i }).first().click();
    await expect(page).toHaveURL(/\/recruiter\/candidates$/);

    const hmCtx = await browser.newContext();
    const hm = await hmCtx.newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/shortlisting`, { waitUntil: 'load' });
    await expect(hm.getByRole('link', { name: B.name, exact: true })).toBeVisible({ timeout: 8000 });
    await hm.getByRole('link', { name: A.name, exact: true }).click();
    await expect(hm).toHaveURL(new RegExp(`/hiring/candidate-detail/${A.id}$`));
    await expect(hm.getByRole('heading', { level: 1, name: A.name })).toBeVisible({ timeout: 8000 });

    // HM from the dashboard: Back returns to the dashboard, not Shortlisting.
    await hm.goto(`${BASE_URL}/hiring/dashboard`, { waitUntil: 'load' });
    await hm.getByRole('button', { name: /Candidate Pipeline/ }).click();
    await hm.getByRole('link', { name: C.name, exact: true }).first().click();
    await expect(hm).toHaveURL(new RegExp(`/hiring/candidate-detail/${C.id}$`));
    await expect(hm.getByRole('heading', { level: 1, name: C.name })).toBeVisible({ timeout: 8000 });
    await hm.getByRole('button', { name: /back/i }).first().click();
    await expect(hm).toHaveURL(/\/hiring\/dashboard$/);
    await hmCtx.close();
  });
});

// ─── C4: date question type in pre-screening ────────────────────────────
test.describe('C4 date pre-screening question', () => {
  // Unique per run: an application per (candidate, job) is permanent by
  // rule (Applications delete: false, appliedJobs guard), so a fixed id
  // could only ever be applied to once per emulator.
  const RUN = Date.now();
  const JOB_ID = `JOB-FLOW-I1-DATE-${RUN}`;
  const JOB_TITLE = `Flow Suite I1 Date Question Role ${RUN}`; // unique too: earlier runs' rows stay on Screening
  const QUESTION = 'Flow Suite I1: earliest start date';
  const ANSWER = '2027-03-15';

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      questions: [{ id: 'q-start-date', text: QUESTION, type: 'date', mandatory: true, instructions: '' }],
    }));
  });

  test('C4: a date pre-screening question is answered and shown to staff', async ({ page, browser }) => {
    const candCtx = await browser.newContext();
    const cand = await candCtx.newPage();
    await loginAs(cand, 'candidate4');
    await cand.goto(`${BASE_URL}/jobs/${JOB_ID}/apply`, { waitUntil: 'load' });
    const submit = cand.getByRole('button', { name: 'Submit Application' });
    await expect(submit).toBeVisible({ timeout: 8000 });

    const form = cand.locator('form');
    await form.locator('input[type="tel"]').fill('0700000000');
    await form.locator('input[type="date"]').first().fill('1995-01-01'); // date of birth
    await form.locator('select').first().selectOption({ label: 'Other' });
    const textInputs = form.locator('input[type="text"]');
    await textInputs.nth(0).fill('Testland');
    await textInputs.nth(1).fill('Testville');
    await textInputs.nth(2).fill('Testland');
    await form.locator('input[type="checkbox"]').last().check();

    // The question renders as a date input and is required.
    const dateAnswer = cand.getByLabel(QUESTION);
    await expect(dateAnswer).toHaveAttribute('type', 'date');
    await submit.click();
    expect(await dateAnswer.evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
    await expect(cand).toHaveURL(/\/apply$/);

    await dateAnswer.fill(ANSWER);
    await submit.click();
    await cand.waitForURL((url) => !url.pathname.endsWith('/apply'), { timeout: 10000 });
    await candCtx.close();

    // Stored as the raw ISO date, unscored.
    await signInAs('admin');
    const { db } = emulatorApp();
    const snap = await getDocs(query(collection(db, 'Applications'), where('jobId', '==', JOB_ID)));
    expect(snap.size).toBe(1);
    const appId = snap.docs[0].id;
    const stored = snap.docs[0].data();
    expect(stored.answers[0].answer).toBe(ANSWER);
    expect(stored.answers[0].score).toBeUndefined();
    expect(stored.prescreenScore).toBe(0);

    // Staff see it formatted on candidate detail.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/candidate-detail/${appId}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText('15 Mar 2027', { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(ANSWER, { exact: true })).toHaveCount(0);

    // The Screening page's knockout analysis shows it formatted too.
    await page.goto(`${BASE_URL}/recruiter/screening`, { waitUntil: 'load' });
    const screeningRow = page.locator('tr', { hasText: JOB_TITLE });
    await expect(screeningRow).toHaveCount(1, { timeout: 8000 });
    await screeningRow.getByRole('button').last().click();
    await expect(page.getByText('15 Mar 2027', { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(ANSWER, { exact: true })).toHaveCount(0);

    // And the xlsx carries it as a real date cell (a number), not text.
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: JOB_TITLE })).toHaveCount(1, { timeout: 8000 });
    const [xlsx] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'Export to Excel' }).click(),
    ]);
    const chunks: Buffer[] = [];
    for await (const chunk of (await xlsx.createReadStream())!) chunks.push(chunk as Buffer);
    const JSZip = (await import('jszip')).default;
    const book = await JSZip.loadAsync(Buffer.concat(chunks));
    const sheetPath = Object.keys(book.files).find((f) => /^xl\/worksheets\/sheet\d*\.xml$/.test(f))!;
    const sheet = await book.file(sheetPath)!.async('text');
    const shared = book.file('xl/sharedStrings.xml') ? await book.file('xl/sharedStrings.xml')!.async('text') : '';
    const serial = (Date.UTC(2027, 2, 15) - Date.UTC(1899, 11, 30)) / 86400000;
    expect(sheet).toMatch(new RegExp(`<c [^>]*r="[A-Z]+2"[^>]*><v>${serial}</v></c>`));
    expect(sheet + shared).not.toContain(ANSWER);
  });
});

// ─── C4 (builder): switching a bank question to Date drops its choices ──
test.describe('C4 question bank Date type', () => {
  const Q_ID = 'flow-i1-bank-date';
  const Q_TEXT = 'Flow Suite I1: earliest start date (was multiple choice)';

  test.beforeEach(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'QuestionBank', Q_ID), {
      text: Q_TEXT, type: 'Multiple Choice', required: false, score: 5, updatedAt: Timestamp.now(), updatedBy: 'flow',
    });
    await setDoc(doc(db, 'QuestionBank', Q_ID, 'choices', 'choice_0'), { label: 'Immediately', points: 5 });
    await setDoc(doc(db, 'QuestionBank', Q_ID, 'choices', 'choice_1'), { label: 'Next month', points: 0 });
  });

  test('C4: a bank question switched to Date is saved without its old choices', async ({ page }) => {
    const { db } = emulatorApp();
    // Positive control: the seeded choices exist before the switch.
    expect((await getDocs(collection(db, 'QuestionBank', Q_ID, 'choices'))).size).toBe(2);

    await loginAs(page, 'admin');
    await page.goto(`${BASE_URL}/admin/screening`, { waitUntil: 'load' });
    await page.getByText(Q_TEXT, { exact: true }).click();
    await expect(page.getByText('Edit Question')).toBeVisible();
    await page.locator('select').filter({ has: page.locator('option[value="Date"]') }).selectOption('Date');
    await page.getByRole('button', { name: 'Save Question Library' }).click();
    await expect(page.getByRole('button', { name: 'Save Question Library' })).toBeEnabled({ timeout: 8000 });

    await expect.poll(async () => (await getDoc(doc(db, 'QuestionBank', Q_ID))).data()?.type, { timeout: 8000 }).toBe('Date');
    expect((await getDoc(doc(db, 'QuestionBank', Q_ID))).data()?.score).toBe(0);
    expect((await getDocs(collection(db, 'QuestionBank', Q_ID, 'choices'))).size).toBe(0);
  });
});

// ─── C5 for admins (HF5): admin opens a candidate under /admin ──────────
// While MATCHING_ENABLED is false no admin list shows candidate names (the
// only one, BestMatchReport, is gated), so the admin's clickable entry tested
// here is the candidate page's own "Other Applications" list.
test.describe('C5 admin candidate detail', () => {
  const JOB_1 = 'JOB-FLOW-HF5-1';
  const JOB_2 = 'JOB-FLOW-HF5-2';
  const NAME = 'Flow Suite HF5 Admin View';
  const APP_1 = 'APP-FLOW-HF5-1';
  const APP_2 = 'APP-FLOW-HF5-2';

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_1), baseJob(JOB_1, 'Flow Suite HF5 Role One'));
    await setDoc(doc(db, 'Jobs', JOB_2), baseJob(JOB_2, 'Flow Suite HF5 Role Two'));
    await seedApplication(APP_1, JOB_1, 'Flow Suite HF5 Role One', 'flow-hf5-cand', NAME, 'longlisted');
    await seedApplication(APP_2, JOB_2, 'Flow Suite HF5 Role Two', 'flow-hf5-cand', NAME, 'applied');
  });

  test('C5: an admin clicking a candidate name opens that candidate', async ({ page }) => {
    await loginAs(page, 'admin');
    await page.goto(`${BASE_URL}/admin/candidate-detail/${APP_1}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible({ timeout: 8000 });
    await expect(page).toHaveURL(new RegExp(`/admin/candidate-detail/${APP_1}$`));

    await page.getByRole('button', { name: /Flow Suite HF5 Role Two/ }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/candidate-detail/${APP_2}$`));
    await expect(page.getByText('Flow Suite HF5 Role Two').first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();

    await page.getByRole('button', { name: /back/i }).first().click();
    await expect(page).toHaveURL(/\/admin\/dashboard$/);
  });
});

// ─── C1 (HF8): the hiring manager's requisition Confirm button ──────────
// It was styled bg-autumn-green, a class Tailwind v4 never generated (the
// palette lived only in tailwind.config.ts), so it painted white on white.
test.describe('C1 HM Confirm button', () => {
  const REQ_ID = 'REQ-FLOW-HF8';
  const POSITION = 'Flow Suite HF8 Requisition Position';

  test.beforeAll(async () => {
    const hm = await signInAs('hm');
    // SEC-3 M4: an HM may not create a requisition already at
    // pending-confirmation (the recruiter refines it first), so seed the state.
    await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Requisitions', REQ_ID), {
      referenceNumber: REQ_ID, positionId: 'flow-hf8-position', positionTitle: POSITION,
      department: 'QA', grade: '4b', priority: 'medium', vacancies: 1, advertType: 'external',
      questions: [], status: 'pending-confirmation',
      createdById: hm.uid, createdByName: 'Flow HM', hiringManagerId: hm.uid, hiringManagerName: 'Flow HM',
      history: [], createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    }));
  });

  test("C1: the hiring manager's Confirm button is visible", async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/dashboard`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /Approvals Pending/ }).click();
    await page.mouse.move(0, 0); // nothing hovered
    const card = page.locator('div.group', { hasText: POSITION }).last();
    await expect(card).toBeVisible({ timeout: 8000 });
    const confirm = card.getByRole('button', { name: 'Confirm', exact: true });
    await expect(confirm).toHaveCount(1);

    const painted = await confirm.evaluate((el) => {
      let opacity = 1;
      for (let n: Element | null = el; n; n = n.parentElement) opacity *= parseFloat(getComputedStyle(n).opacity);
      return { opacity, bg: getComputedStyle(el).backgroundColor };
    });
    expect(painted.opacity).toBe(1);
    expect(painted.bg).not.toBe('rgba(0, 0, 0, 0)');
    expect(painted.bg).not.toBe('rgb(255, 255, 255)');
  });
});
