// Flow suite — Wave I batch I5 stage B: SEC-3 permission matrix walkthroughs
// (docs/sec-3-permission-matrix.md). A hiring manager and a recruiter take
// one vacancy from requisition to offer approval, each doing only what the
// matrix lets their role do, through the real UI against the real rules.
// Then the negative side: an HM cannot see the candidates of a job whose
// hiring team they are not on (positive control: their own job first).
// Tests are titled "SEC-3: ..." (picked up by jsonl-reporter.ts).
// Fixed ids (REQ-FLOW-SEC3, APP-FLOW-SEC3-*, JOB-FLOW-SEC3-*); beforeAll
// clears what an earlier run left (the published job, interview and offer
// get auto ids, found by their links), so the file passes twice on one
// emulator. Runnable alone: `npx playwright test tests/flows/sec-3-roles.spec.ts`.
import { test, expect, type Page } from '@playwright/test';
import {
  collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, Timestamp, where,
} from 'firebase/firestore';
import { BASE_URL, callFunction, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

const REQ_ID = 'REQ-FLOW-SEC3';
const POSITION = 'Flow Suite SEC-3 Field Analyst';
const DESCRIPTION = 'Flow Suite SEC-3: collects and checks field survey data.';
const APP_ID = 'APP-FLOW-SEC3-WALK';
const CAND_ID = 'flow-sec3-walk';
const CAND_NAME = 'Flow Suite SEC-3 Walk Candidate';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/sec-3-roles.spec.ts. Safe to delete.</p>',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

/** An application as the candidate's own submission leaves it (M13: only a candidate creates one). */
function seedApplication(appId: string, jobId: string, jobTitle: string, candidateId: string, candidateName: string, status: string) {
  return writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true, archived: false,
    statusHistory: [{ status, byId: candidateId, byName: candidateName, at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
  }));
}

function member(uid: string, name: string, email: string) {
  return { id: uid, name, email, role: 'hiring-manager' };
}

async function adminRead(path: string, id: string) {
  await signInAs('admin');
  return (await getDoc(doc(emulatorApp().db, path, id))).data();
}

async function publishedJob(): Promise<{ id: string; data: Record<string, unknown> } | null> {
  await signInAs('admin');
  const snap = await getDocs(query(collection(emulatorApp().db, 'Jobs'), where('requisitionId', '==', REQ_ID)));
  return snap.empty ? null : { id: snap.docs[0].id, data: snap.docs[0].data() };
}

/** Clicks OK on the app's prompt dialog, if this action opens one. */
async function okDialog(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'OK' }).click();
}

// ─── The walkthrough: requisition → job → longlist → shortlist → rate →
// interview → offer approval. Serial: each step starts where the last ended.
test.describe.serial('SEC-3 walkthrough: a hiring manager and a recruiter', () => {
  let hmUid = '';
  let panel1Uid = '';
  let jobId = '';

  test.beforeAll(async () => {
    hmUid = (await signInAs('hm')).uid;
    panel1Uid = (await signInAs('panel1')).uid;
    // Clear the last run: the job published from the requisition, its
    // application, interview and offer, then the requisition itself.
    await writeWithoutRules(async (rdb) => {
      for (const j of (await getDocs(query(collection(rdb, 'Jobs'), where('requisitionId', '==', REQ_ID)))).docs) await deleteDoc(j.ref);
      for (const col of ['Interviews', 'Offers']) {
        for (const d of (await getDocs(query(collection(rdb, col), where('applicationId', '==', APP_ID)))).docs) await deleteDoc(d.ref);
      }
      for (const r of (await getDocs(collection(rdb, 'Applications', APP_ID, 'ratings'))).docs) await deleteDoc(r.ref);
      await deleteDoc(doc(rdb, 'Applications', APP_ID));
      await deleteDoc(doc(rdb, 'Requisitions', REQ_ID));
      for (const n of (await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', REQ_ID)))).docs) await deleteDoc(n.ref);
    });
  });

  test('SEC-3: an HM raises a requisition, the recruiter refines it, the named HM confirms and the admin approves', async ({ browser }) => {
    // M4: the HM raises it for themselves; it goes to the recruiter. Written
    // as the HM through the rules (the raise form's own write).
    await signInAs('hm');
    await setDoc(doc(emulatorApp().db, 'Requisitions', REQ_ID), {
      referenceNumber: REQ_ID, positionId: 'flow-sec3-position', positionTitle: POSITION,
      department: 'QA', grade: '', priority: 'medium', vacancies: 1, advertType: 'external',
      questions: [], jobDescription: `<p>${DESCRIPTION}</p>`, status: 'with-recruiter',
      createdById: hmUid, createdByName: 'Test Hiring Manager', hiringManagerId: hmUid, hiringManagerName: 'Test Hiring Manager',
      history: [], createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });

    // M5/M6: the recruiter sets the grade and sends it back for confirmation.
    const rec = await (await browser.newContext()).newPage();
    await loginAs(rec, 'recruiter');
    await rec.goto(`${BASE_URL}/recruiter/requisitions`, { waitUntil: 'load' });
    const recRow = rec.locator('div', { hasText: REQ_ID }).filter({ has: rec.getByRole('button', { name: 'Review & Edit' }) }).last();
    await expect(recRow).toBeVisible({ timeout: 8000 });
    await recRow.getByRole('button', { name: 'Review & Edit' }).click();
    await rec.getByPlaceholder('e.g. 3b, 9, Z').fill('4b');
    await rec.getByRole('button', { name: /Save & Send for Confirmation/ }).click();
    await expect.poll(async () => (await adminRead('Requisitions', REQ_ID))?.status, { timeout: 10000 }).toBe('pending-confirmation');
    await rec.context().close();
    // JE-3: the named HM is notified of the grade they are asked to confirm.
    await signInAs('admin');
    const notices = (await getDocs(query(collection(emulatorApp().db, 'Notifications'), where('relatedId', '==', REQ_ID))))
      .docs.map((d) => d.data()).filter((n) => n.title === 'Requisition ready for your confirmation');
    expect(notices.map((n) => n.userId)).toEqual([hmUid]);
    expect(notices[0].body).toContain('grade 4b');

    // M7: the named HM confirms (recruiters do not approve requisitions).
    const hm = await (await browser.newContext()).newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/requisitions`, { waitUntil: 'load' });
    const hmRow = hm.locator('div', { hasText: POSITION }).filter({ has: hm.getByRole('button', { name: /Confirm — send to Admin/ }) }).last();
    await expect(hmRow).toBeVisible({ timeout: 8000 });
    await hmRow.getByRole('button', { name: /Confirm — send to Admin/ }).click();
    await expect.poll(async () => (await adminRead('Requisitions', REQ_ID))?.status, { timeout: 10000 }).toBe('pending-admin');
    await hm.context().close();

    // M9: the admin approves.
    const admin = await (await browser.newContext()).newPage();
    await loginAs(admin, 'admin');
    await admin.goto(`${BASE_URL}/admin/requisition-approvals`, { waitUntil: 'load' });
    const adminRow = admin.locator('div', { hasText: POSITION }).filter({ has: admin.getByRole('button', { name: 'Approve', exact: true }) }).last();
    await expect(adminRow).toBeVisible({ timeout: 8000 });
    await adminRow.getByRole('button', { name: 'Approve', exact: true }).click();
    await okDialog(admin);
    await expect.poll(async () => (await adminRead('Requisitions', REQ_ID))?.status, { timeout: 10000 }).toBe('approved');
    await admin.context().close();
  });

  test('SEC-3: the recruiter publishes the job and the requisition\'s HM lands on its hiring team', async ({ browser, page }) => {
    await loginAs(page, 'recruiter');
    // Audit I5 P1: a Post New Job draft left in this tab must not be restored
    // into the publish from the requisition (it would decide the job's
    // requisitionId, and so which HM is in scope). Opening the editor saves one.
    await page.goto(`${BASE_URL}/recruiter/post-job`, { waitUntil: 'load' });
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('createJob:new') !== null), { timeout: 8000 }).toBe(true);
    await page.goto(`${BASE_URL}/recruiter/requisitions`, { waitUntil: 'load' });
    const row = page.locator('div', { hasText: REQ_ID }).filter({ has: page.getByRole('button', { name: 'Publish Job' }) }).last();
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.getByRole('button', { name: 'Publish Job' }).click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/post-job\\?req=${REQ_ID}$`));

    // Prefilled from the requisition (title, description); add the location.
    await expect(page.locator(`input[value="${POSITION}"]`).first()).toBeVisible({ timeout: 8000 });
    // JE-2 (I6.1): the grade the HM confirmed on the requisition is prefilled.
    await expect(page.locator('#job-grade')).toHaveValue('4b');
    await page.locator('#job-location').fill('Nairobi, Kenya');
    await page.locator('#job-location').press('Escape');
    // Walk the steps; on the team step add only panel1 (the HM is not added
    // by hand: publishing must put the requisition's HM on the team).
    const addMember = page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a team member' }) });
    for (let i = 0; i < 4; i++) {
      await page.getByRole('button', { name: /Next Step|Review & Publish/ }).first().click();
      if (await addMember.isVisible()) {
        await addMember.selectOption(panel1Uid);
        await page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a coordinator' }) }).selectOption(panel1Uid);
      }
    }
    await page.getByRole('button', { name: /Publish Job/ }).first().click();
    await expect(page.getByText('Job posted successfully!')).toBeVisible({ timeout: 10000 });

    const job = await publishedJob();
    expect(job, 'the job published from the requisition').not.toBeNull();
    jobId = job!.id;
    expect((job!.data.hiringTeam as { id: string }[]).map((m) => m.id)).toEqual([panel1Uid]);
    expect(job!.data.hiringTeamIds).toEqual(expect.arrayContaining([panel1Uid, hmUid]));
    expect(job!.data.hiringTeamIds).toHaveLength(2);
    expect((await adminRead('Requisitions', REQ_ID))?.status).toBe('published');

    // Q1: the job is on the HM's own jobs list.
    const hm = await (await browser.newContext()).newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/jobs`, { waitUntil: 'load' });
    await expect(hm.getByRole('link', { name: POSITION })).toBeVisible({ timeout: 8000 });
    await hm.context().close();
  });

  test('SEC-3: the recruiter longlists, the HM shortlists and rates', async ({ browser, page }) => {
    expect(jobId).not.toBe('');
    await seedApplication(APP_ID, jobId, POSITION, CAND_ID, CAND_NAME, 'applied');

    // M14: the recruiter longlists from candidate detail.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/candidate-detail/${APP_ID}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 1, name: CAND_NAME })).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'Move to Longlist' }).click();
    await expect.poll(async () => (await adminRead('Applications', APP_ID))?.status, { timeout: 10000 }).toBe('longlisted');

    // M14 (HM: longlisted → shortlisted on an in-scope job) and M19b/M17.
    const hm = await (await browser.newContext()).newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/shortlisting`, { waitUntil: 'load' });
    const row = hm.locator('tr', { hasText: CAND_NAME }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.getByRole('button', { name: '2', exact: true }).click();
    await expect.poll(async () => (await adminRead('Applications', APP_ID))?.panelRatingAvg, { timeout: 10000 }).toBe(2);
    await signInAs('admin');
    const rating = await getDoc(doc(emulatorApp().db, 'Applications', APP_ID, 'ratings', hmUid));
    expect(rating.data()?.score).toBe(2);

    await row.getByRole('button', { name: `Shortlist ${CAND_NAME}` }).click();
    await okDialog(hm);
    await expect.poll(async () => (await adminRead('Applications', APP_ID))?.status, { timeout: 10000 }).toBe('shortlisted');
    await hm.context().close();
  });

  test('SEC-3: the recruiter schedules the interview and the HM on its panel completes it', async ({ browser, page }) => {
    // M20: the recruiter schedules, with the HM on the panel.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Schedule Interview' }).click();
    await expect(page.locator('#schedule-job')).toBeEnabled({ timeout: 10000 });
    await page.locator('#schedule-job').selectOption(jobId);
    await page.locator('[aria-label="Eligible candidates"]').getByText(CAND_NAME).click();
    await page.locator('#schedule-at').fill('2027-07-01T10:00');
    await page.locator('#schedule-mode').selectOption('in-person');
    await page.locator('#schedule-location').fill('Flow Suite SEC-3 Room');
    await page.locator('[aria-label="Panel members"]').getByText('Test Hiring Manager').click();
    await page.getByRole('button', { name: 'Schedule & Notify' }).click();
    await expect(page.getByText('Scheduled 1 interview and sent the invitations.')).toBeVisible({ timeout: 15000 });

    await signInAs('admin');
    const ivs = await getDocs(query(collection(emulatorApp().db, 'Interviews'), where('applicationId', '==', APP_ID)));
    expect(ivs.size).toBe(1);
    const ivId = ivs.docs[0].id;
    expect(ivs.docs[0].data().panelIds).toContain(hmUid);

    // M22: the HM (on the panel) completes it with a result and notes. The
    // HM sees no Schedule or Cancel (matrix §4).
    const hm = await (await browser.newContext()).newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/interviews`, { waitUntil: 'load' });
    const row = hm.locator('tr', { hasText: CAND_NAME }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(hm.getByRole('button', { name: 'Schedule Interview' })).toHaveCount(0);
    await row.getByRole('button', { name: 'Manage' }).click();
    const notes = hm.getByPlaceholder('Summary / report notes…');
    await expect(notes).toBeVisible({ timeout: 8000 });
    await expect(hm.getByRole('button', { name: /Cancel Interview/ })).toHaveCount(0);
    await hm.locator('select').filter({ has: hm.locator('option', { hasText: 'Not recommended' }) }).selectOption('recommended');
    await notes.fill('Flow Suite SEC-3: strong on survey data.');
    await hm.getByRole('button', { name: 'Mark Completed' }).click();
    await expect.poll(async () => (await adminRead('Interviews', ivId))?.status, { timeout: 10000 }).toBe('completed');
    await signInAs('admin');
    const details = await getDoc(doc(emulatorApp().db, 'Interviews', ivId, 'staff', 'details'));
    expect(details.data()?.result).toBe('recommended');
    await hm.context().close();
  });

  test('SEC-3: the recruiter drafts an offer naming the HM as approver, and the HM approves it', async ({ browser, page }) => {
    // M28: the recruiter creates it pending approval, naming the HM.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/offers`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /New Offer/ }).click();
    const candidate = page.locator('select').filter({ has: page.locator('option', { hasText: 'Select candidate' }) });
    await expect(candidate.locator(`option[value="${APP_ID}"]`)).toHaveCount(1, { timeout: 8000 });
    await candidate.selectOption(APP_ID);
    await page.getByPlaceholder('e.g. 250,000 / month').fill('180,000 / month');
    await page.locator('select').filter({ has: page.locator('option', { hasText: /No approval needed|Select an approver/ }) }).selectOption(hmUid);
    await page.getByRole('button', { name: 'Create Offer' }).click();

    await signInAs('admin');
    let offerId = '';
    await expect.poll(async () => {
      const snap = await getDocs(query(collection(emulatorApp().db, 'Offers'), where('applicationId', '==', APP_ID)));
      offerId = snap.docs[0]?.id ?? '';
      return snap.docs[0]?.data().status;
    }, { timeout: 10000 }).toBe('pending-approval');
    expect((await adminRead('Offers', offerId))?.approverId).toBe(hmUid);

    // M29: the named approver approves.
    const hm = await (await browser.newContext()).newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/approvals`, { waitUntil: 'load' });
    const card = hm.locator('div', { hasText: CAND_NAME }).filter({ has: hm.getByRole('button', { name: /Approve Offer/ }) }).last();
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: /Approve Offer/ }).click();
    await expect.poll(async () => (await adminRead('Offers', offerId))?.status, { timeout: 10000 }).toBe('approved');
    await hm.context().close();
  });
});

// ─── PR-3 / M4, M7: a recruiter-raised requisition reaches its named HM ───
test.describe('SEC-3 recruiter-raised requisition', () => {
  const REC_REQ = 'REQ-FLOW-SEC3-REC';
  const REC_POSITION = 'Flow Suite SEC-3 Recruiter-Raised Role';

  test.beforeAll(async () => {
    await writeWithoutRules((rdb) => deleteDoc(doc(rdb, 'Requisitions', REC_REQ)));
  });

  test('SEC-3: a recruiter-raised requisition reaches the named HM on the dashboard, who confirms it', async ({ page }) => {
    const hm = await signInAs('hm');
    // M4: the recruiter raises it for the HM, straight to their confirmation
    // (the raise form's write, through the rules as the recruiter).
    const rec = await signInAs('recruiter');
    await setDoc(doc(emulatorApp().db, 'Requisitions', REC_REQ), {
      referenceNumber: REC_REQ, positionId: 'flow-sec3-rec-position', positionTitle: REC_POSITION,
      department: 'QA', grade: '5a', priority: 'medium', vacancies: 1, advertType: 'external',
      questions: [], status: 'pending-confirmation',
      createdById: rec.uid, createdByName: 'Test Recruiter', hiringManagerId: hm.uid, hiringManagerName: 'Test Hiring Manager',
      history: [], createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });

    // M7: the HM it names (not its creator) sees it on the dashboard and confirms.
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/dashboard`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /Approvals Pending/ }).click();
    const card = page.locator('div.group', { hasText: REC_POSITION }).last();
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(async () => (await adminRead('Requisitions', REC_REQ))?.status, { timeout: 10000 }).toBe('pending-admin');
  });
});

// ─── Q7: an HM sees only the candidates of jobs they are on ───────────────
test.describe('SEC-3 hiring manager scope', () => {
  const OWN = { job: 'JOB-FLOW-SEC3-OWN', title: 'Flow Suite SEC-3 Own Role', app: 'APP-FLOW-SEC3-OWN', cand: 'flow-sec3-own', name: 'Flow Suite SEC-3 Own Candidate' };
  const OUT = { job: 'JOB-FLOW-SEC3-OUT', title: 'Flow Suite SEC-3 Other Team Role', app: 'APP-FLOW-SEC3-OUT', cand: 'flow-sec3-out', name: 'Flow Suite SEC-3 Other Team Candidate' };
  const LEGACY = { job: 'JOB-FLOW-SEC3-LEGACY', title: 'Flow Suite SEC-3 Not Backfilled Role', app: 'APP-FLOW-SEC3-LEGACY', cand: 'flow-sec3-legacy', name: 'Flow Suite SEC-3 Not Backfilled Candidate' };

  test.beforeAll(async () => {
    const hm = await signInAs('hm');
    const panel2 = await signInAs('panel2');
    await signInAs('admin');
    const { db } = emulatorApp();
    const hmMember = member(hm.uid, 'Test Hiring Manager', 'hm@test.autumhire.local');
    await setDoc(doc(db, 'Jobs', OWN.job), baseJob(OWN.job, OWN.title, { hiringTeam: [hmMember], hiringTeamIds: [hm.uid] }));
    await setDoc(doc(db, 'Jobs', OUT.job), baseJob(OUT.job, OUT.title, {
      hiringTeam: [member(panel2.uid, 'Panel Member Two', 'panel2@test.autumhire.local')], hiringTeamIds: [panel2.uid],
    }));
    for (const x of [OWN, OUT]) await seedApplication(x.app, x.job, x.title, x.cand, x.name, 'longlisted');
  });

  test("SEC-3: an HM's Shortlisting lists their own job's candidates and not another team's", async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/shortlisting`, { waitUntil: 'load' });
    // Positive control: the HM's own job's candidate has rendered.
    await expect(page.locator('tr', { hasText: OWN.name })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(OUT.name)).toHaveCount(0);
  });

  test("SEC-3: an HM opening another team's job sees no candidates, and their own job's candidates do show", async ({ page }) => {
    await loginAs(page, 'hm');
    // Positive control: the HM's own job page lists its candidate.
    await page.goto(`${BASE_URL}/hiring/jobs/${OWN.job}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: OWN.title })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(OWN.name)).toBeVisible({ timeout: 8000 });

    await page.goto(`${BASE_URL}/hiring/jobs/${OUT.job}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: OUT.title })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(/You are not on this job's hiring team/)).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(OUT.name)).toHaveCount(0);
  });

  test("SEC-3: an HM cannot open another team's candidate, or read it directly", async ({ page }) => {
    await loginAs(page, 'hm');
    // Positive control: their own candidate opens.
    await page.goto(`${BASE_URL}/hiring/candidate-detail/${OWN.app}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 1, name: OWN.name })).toBeVisible({ timeout: 8000 });

    await page.goto(`${BASE_URL}/hiring/candidate-detail/${OUT.app}`, { waitUntil: 'load' });
    await expect(page.getByText(/You can't open this candidate: you are not on the hiring team for their job/)).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole('heading', { level: 1, name: OUT.name })).toHaveCount(0);

    // The rules, not only the page: the same read as the HM is refused.
    await signInAs('hm');
    const { db } = emulatorApp();
    expect((await getDoc(doc(db, 'Applications', OWN.app))).exists()).toBe(true);
    await expect(getDoc(doc(db, 'Applications', OUT.app))).rejects.toMatchObject({ code: 'permission-denied' });
  });

  test("SEC-3: every hiring-manager page states the HM's duties (SL-7)", async ({ page }) => {
    await loginAs(page, 'hm');
    const pages: [string, RegExp | string][] = [
      ['/hiring/dashboard', /Test Hiring Manager!/],
      ['/hiring/requisitions', 'Requisition Confirmations'],
      ['/hiring/jobs', 'My Jobs'],
      [`/hiring/jobs/${OWN.job}`, OWN.title],
      ['/hiring/shortlisting', 'Candidate Shortlisting'],
      [`/hiring/candidate-detail/${OWN.app}`, OWN.name],
      ['/hiring/interviews', /Interviews/],
      ['/hiring/approvals', /Offer Approvals?/],
    ];
    for (const [path, heading] of pages) {
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'load' });
      // Positive control: the page itself has rendered its heading.
      await expect(page.getByRole('heading', { level: 1, name: heading }).first(), path).toBeVisible({ timeout: 8000 });
      await expect(page.getByText(/Your dut(y|ies) here:/).first(), path).toBeVisible();
    }
  });

  test("SEC-3: an HM may not share another team's candidates (F6)", async () => {
    await signInAs('hm');
    // Positive control: their own job's candidate shares (no SMTP in the
    // emulator, so the function reports it skipped the send).
    const ok = await callFunction<Record<string, unknown>, { status: string }>('shareCandidateProfiles', {
      applicationIds: [OWN.app], recipients: ['panel.reviewer@example.com'], note: '',
    });
    expect(ok.status).toBe('skipped');
    await expect(
      callFunction('shareCandidateProfiles', { applicationIds: [OUT.app], recipients: ['panel.reviewer@example.com'], note: '' }),
    ).rejects.toMatchObject({ code: 'functions/permission-denied' });
  });

  test('SEC-3: a job the rules do not yet scope (not backfilled) is named on Shortlisting, and the rest still loads', async ({ page }) => {
    const hm = await signInAs('hm');
    // The HM is on hiringTeam but the job has no hiringTeamIds: the shape
    // of a job the backfill has not reached. The page lists the job by the
    // team (pre-backfill fallback); the rules refuse its candidates.
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', LEGACY.job), baseJob(LEGACY.job, LEGACY.title, {
      hiringTeam: [member(hm.uid, 'Test Hiring Manager', 'hm@test.autumhire.local')],
    }));
    await seedApplication(LEGACY.app, LEGACY.job, LEGACY.title, LEGACY.cand, LEGACY.name, 'longlisted');
    try {
      await loginAs(page, 'hm');
      await page.goto(`${BASE_URL}/hiring/shortlisting`, { waitUntil: 'load' });
      // The in-scope job's candidate still renders: one refused job does not blank the list.
      await expect(page.locator('tr', { hasText: OWN.name })).toBeVisible({ timeout: 8000 });
      await expect(page.getByRole('status').filter({ hasText: `Candidates for ${LEGACY.title} could not be loaded` })).toBeVisible();
      await expect(page.getByText(LEGACY.name)).toHaveCount(0);
    } finally {
      // Leave no unscoped job behind for other specs' HM pages.
      await writeWithoutRules((rdb) => deleteDoc(doc(rdb, 'Jobs', LEGACY.job)));
    }
  });
});
