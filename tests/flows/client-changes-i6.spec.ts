// Flow suite — Wave I batch I6: the last small Phase 1-5 rows (JE-2, JA-2,
// APP-3, SL-6, JA-11, JA-7) and the I5 follow-up I6.0 (SEC-3: a panel member
// or offer approver can open the candidate). Tests are titled by requirement
// id (picked up by jsonl-reporter.ts and pnpm evidence:regenerate).
// Fixed ids (JOB-FLOW-I6-*, APP-FLOW-I6-*, INT-FLOW-I6-*); every beforeAll
// resets its own state, so the file passes twice on one emulator. Seeds are
// written past the rules only where no client writer may create that shape
// (an application is the candidate's own write, M13).
// Runnable alone: `npx playwright test tests/flows/client-changes-i6.spec.ts`.
import { test, expect, type Page } from '@playwright/test';
import {
  collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, Timestamp, where,
} from 'firebase/firestore';
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/client-changes-i6.spec.ts. Safe to delete.</p>',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], hiringTeamIds: [], closingDate: '2099-12-31', grade: '5a',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

/** An application as the candidate's own submission leaves it (M13: only a candidate creates one). */
function seedApplication(appId: string, jobId: string, jobTitle: string, candidateId: string, candidateName: string, status: string, extra: Record<string, unknown> = {}) {
  return writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true, archived: false,
    statusHistory: [{ status, byId: candidateId, byName: candidateName, at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    ...extra,
  }));
}

async function uidOf(role: keyof typeof CREDS): Promise<string> {
  return (await signInAs(role)).uid;
}

async function adminRead(path: string, id: string) {
  await signInAs('admin');
  return (await getDoc(doc(emulatorApp().db, path, id))).data();
}

const interviewRow = (page: Page, candidateName: string) => page.locator('tr', { hasText: candidateName });

// ─── I6.0 (I5 audit P2-6): a panel member or approver can open the candidate ──
test.describe('I6.0 panel members and offer approvers join the hiring team', () => {
  const JOB_ID = 'JOB-FLOW-I6-PANEL';
  const JOB_TITLE = 'Flow Suite I6 Panel Role';
  const APP_ID = 'APP-FLOW-I6-PANEL';
  const IV_ID = 'INT-FLOW-I6-PANEL';
  const CAND_ID = 'flow-i6-panel-cand';
  const NAME = 'Flow Suite I6 Panel Candidate';
  let panel1 = '';
  let panel2 = '';

  test.beforeAll(async () => {
    panel1 = await uidOf('panel1');
    panel2 = await uidOf('panel2');
    // Nobody on the team: panel2 is out of scope until the recruiter adds them.
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication(APP_ID, JOB_ID, JOB_TITLE, CAND_ID, NAME, 'interview');
    await writeWithoutRules(async (rdb) => {
      for (const o of (await getDocs(query(collection(rdb, 'Offers'), where('applicationId', '==', APP_ID)))).docs) await deleteDoc(o.ref);
      await setDoc(doc(rdb, 'Interviews', IV_ID), {
        applicationId: APP_ID, jobId: JOB_ID, jobTitle: JOB_TITLE, candidateId: CAND_ID, candidateName: NAME,
        candidateEmail: `${CAND_ID}@test.autumhire.local`, scheduledAt: '2027-09-01T10:00', durationMinutes: 45,
        mode: 'video', locationOrLink: 'https://meet.example.com/flow-i6', candidateInstructions: '',
        panel: [{ id: panel1, name: 'Panel Member One' }], panelIds: [panel1],
        status: 'scheduled', candidateResponse: 'pending', declineReason: '',
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      await setDoc(doc(rdb, 'Interviews', IV_ID, 'staff', 'details'), { questions: [] });
    });
  });

  test('SEC-3: an HM added to a panel can open that candidate', async ({ page, browser }) => {
    test.setTimeout(90_000);
    const hmCtx = await browser.newContext();
    const hm = await hmCtx.newPage();
    await loginAs(hm, 'panel2');
    // Before: off the team, the candidate does not open (the denial message
    // is itself the positive control that the page finished loading).
    await hm.goto(`${BASE_URL}/hiring/candidate-detail/${APP_ID}`, { waitUntil: 'load' });
    await expect(hm.getByText(/You can't open this candidate: you are not on the hiring team for their job/)).toBeVisible({ timeout: 8000 });
    await expect(hm.getByRole('heading', { level: 1, name: NAME })).toHaveCount(0);

    // The recruiter adds Panel Member Two to the panel.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/interviews`, { waitUntil: 'load' });
    await interviewRow(page, NAME).getByRole('button', { name: 'Manage' }).click();
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible({ timeout: 8000 });
    await page.getByLabel('Add a panel member').selectOption({ label: 'Panel Member Two' });
    await page.getByRole('button', { name: 'Add to panel' }).click();
    await expect(page.getByText('Panel Member Two added to the panel and invited.')).toBeVisible({ timeout: 8000 });

    // Same commit: the panel and the job's team.
    expect((await adminRead('Interviews', IV_ID))?.panelIds).toEqual([panel1, panel2]);
    const job = await adminRead('Jobs', JOB_ID);
    expect(job?.hiringTeamIds).toEqual([panel2]);
    expect((job?.hiringTeam as { id: string }[]).map((m) => m.id)).toEqual([panel2]);

    // After: the candidate opens for Panel Member Two.
    await hm.goto(`${BASE_URL}/hiring/candidate-detail/${APP_ID}`, { waitUntil: 'load' });
    await expect(hm.getByRole('heading', { level: 1, name: NAME })).toBeVisible({ timeout: 8000 });
    await hmCtx.close();

    // Removing them from the panel leaves them on the team.
    await page.getByRole('button', { name: 'Remove Panel Member Two from the panel' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await expect.poll(async () => (await adminRead('Interviews', IV_ID))?.panelIds, { timeout: 8000 }).toEqual([panel1]);
    expect((await adminRead('Jobs', JOB_ID))?.hiringTeamIds).toEqual([panel2]);
  });

  test('SEC-3: an HM named as offer approver joins the hiring team with the offer', async ({ page }) => {
    // Reset the team so this test stands alone.
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/offers`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /New Offer/ }).click();
    const candidate = page.locator('select').filter({ has: page.locator('option', { hasText: 'Select candidate' }) });
    await expect(candidate.locator(`option[value="${APP_ID}"]`)).toHaveCount(1, { timeout: 8000 });
    await candidate.selectOption(APP_ID);
    await page.getByPlaceholder('e.g. 250,000 / month').fill('150,000 / month');
    await page.locator('select').filter({ has: page.locator('option', { hasText: /No approval needed|Select an approver/ }) }).selectOption(panel1);
    await page.getByRole('button', { name: 'Create Offer' }).click();

    await signInAs('admin');
    await expect.poll(async () => {
      const snap = await getDocs(query(collection(emulatorApp().db, 'Offers'), where('applicationId', '==', APP_ID)));
      return snap.docs[0]?.data().approverId;
    }, { timeout: 10000 }).toBe(panel1);
    expect((await adminRead('Jobs', JOB_ID))?.hiringTeamIds).toEqual([panel1]);
  });
});

// ─── I6.1: job grade (JE-2, JA-2) ────────────────────────────────────────
test.describe('I6.1 job grade', () => {
  const DRAFT_ID = 'JOB-FLOW-I6-GRADE';
  const DRAFT_TITLE = 'Flow Suite I6 Ungraded Draft Role';
  const OLD_ID = 'JOB-FLOW-I6-OLD';
  const OLD_TITLE = 'Flow Suite I6 Pre-Grade Live Role';
  const GRADED_ID = 'JOB-FLOW-I6-GRADED';
  const GRADED_TITLE = 'Flow Suite I6 Graded Live Role';
  let panel1 = '';

  test.beforeEach(async () => {
    panel1 = await uidOf('panel1');
    await signInAs('admin');
    const { db } = emulatorApp();
    const team = [{ id: panel1, name: 'Panel Member One', email: CREDS.panel1, role: 'hiring-manager' }];
    // A complete draft except for the grade (setDoc overwrites: every run starts ungraded).
    const { grade: _g, ...ungraded } = baseJob(DRAFT_ID, DRAFT_TITLE, { status: 'Draft', hiringTeam: team, hiringTeamIds: [panel1], coordinatorId: panel1 });
    void _g;
    await setDoc(doc(db, 'Jobs', DRAFT_ID), ungraded);
    // A live job saved before I6.1 (no grade field at all), and a graded control.
    const { grade: _o, ...old } = baseJob(OLD_ID, OLD_TITLE);
    void _o;
    await setDoc(doc(db, 'Jobs', OLD_ID), old);
    await setDoc(doc(db, 'Jobs', GRADED_ID), baseJob(GRADED_ID, GRADED_TITLE, { grade: '7c' }));
  });

  // The in-page button, not the header's: an error toast sits over the header.
  const nextStep = (page: Page) => page.getByRole('button', { name: /Next Step|Review & Publish/ }).last();

  test('JE-2: a job cannot be published without a grade', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${DRAFT_ID}`, { waitUntil: 'load' });
    // Positive control: the draft has loaded into the form.
    await expect(page.locator(`input[value="${DRAFT_TITLE}"]`).first()).toBeVisible({ timeout: 8000 });
    await expect(page.locator('#job-grade')).toHaveValue('');

    // Blocked on step 1, the grade named.
    await nextStep(page).click();
    await expect(page.getByText('Please enter the Job Grade — a job cannot be published without one.')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#job-grade')).toBeVisible();
    expect((await adminRead('Jobs', DRAFT_ID))?.status).toBe('Draft');

    // With a grade, it proceeds and publishes, and the grade is stored.
    await page.locator('#job-grade').fill('6b');
    for (let i = 0; i < 4; i++) await nextStep(page).click();
    await page.getByRole('button', { name: 'Publish Job' }).last().click();
    await expect(page.getByText('Job updated successfully!')).toBeVisible({ timeout: 10000 });
    const saved = await adminRead('Jobs', DRAFT_ID);
    expect(saved?.status).toBe('Active');
    expect(saved?.grade).toBe('6b');
  });

  test('JA-2: an incomplete advert cannot be posted (location and grade, each named)', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${DRAFT_ID}`, { waitUntil: 'load' });
    await expect(page.locator(`input[value="${DRAFT_TITLE}"]`).first()).toBeVisible({ timeout: 8000 });
    // Location missing: named first, before the grade.
    await page.locator('#job-location').fill('');
    await page.locator('#job-location').press('Escape');
    await nextStep(page).click();
    await expect(page.getByText('Please enter a Location — this is required.')).toBeVisible({ timeout: 5000 });
    // Location back, grade still missing: the grade is named.
    await page.locator('#job-location').fill('Nairobi, Kenya');
    await page.locator('#job-location').press('Escape');
    await nextStep(page).click();
    await expect(page.getByText('Please enter the Job Grade — a job cannot be published without one.')).toBeVisible({ timeout: 5000 });
    // A malformed grade is refused too.
    await page.locator('#job-grade').fill('4 b!');
    await nextStep(page).click();
    await expect(page.getByText('Job Grade must be 1-10 letters or digits, e.g. 4b, 9, Z.')).toBeVisible({ timeout: 5000 });
    expect((await adminRead('Jobs', DRAFT_ID))?.status).toBe('Draft');
  });

  test('JE-2: the staff job page shows the grade, and "Not graded" for a job saved before grades', async ({ page }) => {
    await loginAs(page, 'recruiter');
    // Positive control: a graded job shows its grade.
    await page.goto(`${BASE_URL}/recruiter/jobs/${GRADED_ID}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: GRADED_TITLE })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(`${GRADED_ID} · QA · Grade 7c`)).toBeVisible({ timeout: 8000 });
    // The old job still loads, marked as not graded.
    await page.goto(`${BASE_URL}/recruiter/jobs/${OLD_ID}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: OLD_TITLE })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(`${OLD_ID} · QA · Not graded`)).toBeVisible({ timeout: 8000 });
  });

  test('JE-2: editing a job saved before grades prefills the grade of its requisition', async ({ page }) => {
    const REQ_ID = 'REQ-FLOW-I6-OLDGRADE';
    const JOB_ID = 'JOB-FLOW-I6-OLDREQ';
    const TITLE = 'Flow Suite I6 Pre-Grade Role From Requisition';
    await writeWithoutRules(async (rdb) => {
      await setDoc(doc(rdb, 'Requisitions', REQ_ID), {
        referenceNumber: REQ_ID, positionId: 'flow-i6-position', positionTitle: TITLE, department: 'QA',
        grade: '3a', priority: 'medium', vacancies: 1, advertType: 'external', questions: [],
        jobDescription: '<p>Seeded by client-changes-i6.spec.ts.</p>', status: 'published',
        createdById: panel1, createdByName: 'Panel Member One', hiringManagerId: panel1, hiringManagerName: 'Panel Member One',
        history: [], createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      const { grade: _r, ...noGrade } = baseJob(JOB_ID, TITLE, { requisitionId: REQ_ID });
      void _r;
      await setDoc(doc(rdb, 'Jobs', JOB_ID), noGrade);
    });
    await loginAs(page, 'recruiter');
    // The job page and the edit form agree.
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.getByText(`${JOB_ID} · QA · Grade 3a`)).toBeVisible({ timeout: 8000 });
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator(`input[value="${TITLE}"]`).first()).toBeVisible({ timeout: 8000 });
    await expect(page.locator('#job-grade')).toHaveValue('3a');
  });
});

// ─── I6.2: other supporting documents (APP-3) ────────────────────────────
test.describe('I6.2 other supporting documents', () => {
  const JOB_ID = 'JOB-FLOW-I6-DOCS';
  const JOB_TITLE = 'Flow Suite I6 Supporting Documents Role';
  // candidate5 (seed-test-users.cjs): no other spec finds a row by this
  // name. (candidate6 broke LL-4, which longlists "the first Daniel Kiprop row".)
  const CAND_NAME = 'Zainab Ali';
  let candUid = '';

  test.beforeAll(async () => {
    candUid = await uidOf('candidate5');
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, { allowOtherDocuments: true }));
    // An application is permanent to every client (M13, delete: false) and
    // the one-per-job guard doc is create-only: clear both past the rules
    // so this fixed job can be applied to again on a re-run.
    await writeWithoutRules(async (rdb) => {
      for (const a of (await getDocs(query(collection(rdb, 'Applications'), where('jobId', '==', JOB_ID)))).docs) await deleteDoc(a.ref);
      await deleteDoc(doc(rdb, 'Users', candUid, 'appliedJobs', JOB_ID));
    });
  });

  const pdf = (name: string, body: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${body}\n%%EOF\n`) });

  test('APP-3: a candidate attaches two extra PDFs and staff can download both', async ({ page, browser }) => {
    test.setTimeout(90_000);
    await loginAs(page, 'candidate5');
    await page.goto(`${BASE_URL}/jobs/${JOB_ID}/apply`, { waitUntil: 'load' });
    await expect(page.getByRole('button', { name: 'Submit Application' })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText('Other supporting documents (optional)')).toBeVisible();
    const form = page.locator('form');
    await form.locator('input[type="tel"]').fill('0700000000');
    await form.locator('input[type="date"]').fill('1995-01-01');
    await form.locator('select').first().selectOption({ label: 'Other' });
    const text = form.locator('input[type="text"]');
    await text.nth(0).fill('Testland');
    await text.nth(1).fill('Testville');
    await text.nth(2).fill('Testland');
    await form.locator('input[type="file"][multiple]').setInputFiles([
      pdf('flow-i6-certificate.pdf', 'certificate'),
      pdf('flow-i6-portfolio.pdf', 'portfolio'),
    ]);
    await expect(page.getByText('flow-i6-certificate.pdf')).toBeVisible();
    await expect(page.getByText('flow-i6-portfolio.pdf')).toBeVisible();
    await form.locator('input[type="checkbox"]').last().check();
    await page.getByRole('button', { name: 'Submit Application' }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/apply'), { timeout: 15000 });

    // Stored: both on the application, each its own upload.
    await signInAs('admin');
    const apps = await getDocs(query(collection(emulatorApp().db, 'Applications'), where('jobId', '==', JOB_ID)));
    expect(apps.size).toBe(1);
    const appId = apps.docs[0].id;
    const others = apps.docs[0].data().otherDocsUrls as { name: string; url: string }[];
    expect(others.map((d) => d.name)).toEqual(['flow-i6-certificate.pdf', 'flow-i6-portfolio.pdf']);
    expect(new Set(others.map((d) => d.url)).size).toBe(2);

    // Staff: both listed on candidate detail, and each downloads.
    const recCtx = await browser.newContext();
    const rec = await recCtx.newPage();
    await loginAs(rec, 'recruiter');
    await rec.goto(`${BASE_URL}/recruiter/candidate-detail/${appId}`, { waitUntil: 'load' });
    await expect(rec.getByRole('heading', { level: 1, name: CAND_NAME })).toBeVisible({ timeout: 8000 });
    const bodies: string[] = [];
    const names: string[] = [];
    for (const name of ['flow-i6-certificate.pdf', 'flow-i6-portfolio.pdf']) {
      const row = rec.locator('div.flex.items-center.justify-between', { hasText: name }).filter({ has: rec.getByRole('button', { name: 'Download' }) }).last();
      await expect(row).toContainText('Other');
      const [download] = await Promise.all([
        rec.waitForEvent('download', { timeout: 15000 }),
        row.getByRole('button', { name: 'Download' }).click(),
      ]);
      names.push(download.suggestedFilename());
      const path = await download.path();
      bodies.push((await import('fs')).readFileSync(path!, 'utf8'));
    }
    expect(names).toEqual([`${CAND_NAME} - Document 1.pdf`, `${CAND_NAME} - Document 2.pdf`]);
    expect(bodies[0]).toContain('certificate');
    expect(bodies[1]).toContain('portfolio');
    await recCtx.close();
  });
});

// ─── I6.3: bio-data status (SL-6) ────────────────────────────────────────
test.describe('I6.3 bio-data status', () => {
  const JOB_A = 'JOB-FLOW-I6-BIO-A';
  const TITLE_A = 'Flow Suite I6 Bio-Data Pending Role';
  const APP_A = 'APP-FLOW-I6-BIO-A';
  const JOB_B = 'JOB-FLOW-I6-BIO-B';
  const TITLE_B = 'Flow Suite I6 Bio-Data Already Submitted Role';
  const APP_B = 'APP-FLOW-I6-BIO-B';
  let candUid = '';

  test.beforeAll(async () => {
    candUid = await uidOf('candidate5');
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_A), baseJob(JOB_A, TITLE_A));
    await setDoc(doc(db, 'Jobs', JOB_B), baseJob(JOB_B, TITLE_B));
    // Two shortlisted applications for one candidate (the shape the old
    // note said broke): A has no bio-data yet, B already has it.
    await seedApplication(APP_A, JOB_A, TITLE_A, candUid, 'Zainab Ali', 'shortlisted');
    await seedApplication(APP_B, JOB_B, TITLE_B, candUid, 'Zainab Ali', 'shortlisted');
    await writeWithoutRules(async (rdb) => {
      await deleteDoc(doc(rdb, 'BioData', APP_A));
      await setDoc(doc(rdb, 'BioData', APP_B), {
        applicationId: APP_B, candidateId: candUid, nationalId: 'B-1', postalAddress: 'PO Box 1', submittedAt: Timestamp.now(),
      });
    });
  });

  const card = (page: Page, title: string) =>
    page.locator('div.border.rounded-xl', { has: page.getByRole('heading', { name: title }) });

  test('SL-6: a shortlisted candidate sees bio-data as pending, then submitted', async ({ page }) => {
    await loginAs(page, 'candidate5');
    await page.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    // Positive control: B's existing record has been read and shows submitted.
    await expect(card(page, TITLE_B).getByText('Bio-data submitted.')).toBeVisible({ timeout: 10000 });
    // A is pending (its missing record read cleanly), not an error.
    const a = card(page, TITLE_A);
    await expect(a.getByText("You've been shortlisted — please complete your bio-data.")).toBeVisible();
    await expect(a.getByText(/could not check whether your bio-data was submitted/)).toHaveCount(0);

    await a.getByRole('button', { name: 'Complete Bio-Data' }).click();
    await a.getByPlaceholder('National ID / Passport No. *').fill('FLOW-I6-12345');
    await a.getByPlaceholder('Postal/Physical Address *').fill('PO Box 600, Nairobi');
    await a.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(a.getByText('Bio-data submitted.')).toBeVisible({ timeout: 8000 });

    // After a reload the status comes from the stored record, not local state.
    await page.reload({ waitUntil: 'load' });
    await expect(card(page, TITLE_A).getByText('Bio-data submitted.')).toBeVisible({ timeout: 10000 });
    await expect(card(page, TITLE_B).getByText('Bio-data submitted.')).toBeVisible();
    expect((await adminRead('BioData', APP_A))?.nationalId).toBe('FLOW-I6-12345');
  });
});

// ─── I6.4: re-score answers on the long-listing (Screening) page (JA-11) ─
test.describe('I6.4 re-score answers during long listing', () => {
  const JOB_ID = 'JOB-FLOW-I6-SCORE';
  const JOB_TITLE = 'Flow Suite I6 Re-score Role';
  const APP_ID = 'APP-FLOW-I6-SCORE';
  const NAME = 'Flow Suite I6 Re-score Candidate';
  const Q1 = 'Flow I6: Do you hold a survey licence?';
  const Q2 = 'Flow I6: Describe your fieldwork';

  test.beforeEach(async () => {
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      questions: [
        { id: 'q1', text: Q1, type: 'checkbox', mandatory: true, instructions: '', score: 5, expectedAnswer: 'yes' },
        { id: 'q2', text: Q2, type: 'text', mandatory: false, instructions: '', score: 10 },
      ],
    }));
    await seedApplication(APP_ID, JOB_ID, JOB_TITLE, 'flow-i6-score-cand', NAME, 'longlisted', {
      answers: [
        { questionId: 'q1', question: Q1, answer: 'yes', score: 5 },
        { questionId: 'q2', question: Q2, answer: 'Two seasons of river gauging.', score: 0 },
      ],
      prescreenScore: 5,
    });
  });

  test('JA-11: a recruiter re-scores an answer from the long list and the total updates', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/screening`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: NAME }).first();
    // Positive control: the candidate is listed with the stored total.
    await expect(row).toBeVisible({ timeout: 10000 });
    await expect(row.locator('td').nth(1)).toContainText('5');
    await row.getByRole('button', { name: `Details for ${NAME}` }).click();

    const editor = page.getByRole('group', { name: `Re-score answers for ${NAME}` });
    await expect(editor.getByText(Q2)).toBeVisible();
    await editor.getByLabel(`Points for: ${Q2}`).fill('7');
    // The total recomputes from the answers before saving.
    await expect(editor.getByLabel('Total screening score')).toHaveValue('12');
    await editor.getByRole('button', { name: 'Save score' }).click();
    await expect(page.getByText('Score saved: 12.')).toBeVisible({ timeout: 8000 });
    // The list's total updates in place.
    await expect(row.locator('td').nth(1)).toContainText('12');

    // Stored: that answer's points and the total, nothing else.
    const saved = await adminRead('Applications', APP_ID);
    expect(saved?.prescreenScore).toBe(12);
    expect((saved?.answers as { score: number }[]).map((a) => a.score)).toEqual([5, 7]);
    expect(saved?.status).toBe('longlisted');

    // And after a reload, from the store.
    await page.reload({ waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: NAME }).first().locator('td').nth(1)).toContainText('12', { timeout: 10000 });
  });
});

// ─── I6.5: job auto-close and re-open (JA-7) ─────────────────────────────
// The daily scheduled close (functions/jobAutoClose.js) cannot be fired in
// the emulator (it ignores onSchedule functions without a Pub/Sub emulator);
// its selection logic is unit-tested (tests/jobAutoClose.test.ts) and its
// handler runs against the Firestore emulator (tests/jobAutoClose.emulator.test.ts).
// These cover the app's side: the fallback close on a recruiter's load, and
// re-opening.
test.describe('I6.5 job auto-close and re-open', () => {
  const EXPIRED_ID = 'JOB-FLOW-I6-EXPIRED';
  const EXPIRED_TITLE = 'Flow Suite I6 Expired Role (JA-7)';
  const REOPEN_ID = 'JOB-FLOW-I6-REOPEN';
  const REOPEN_TITLE = 'Flow Suite I6 Re-open Without Date Role (JA-7)';

  test.beforeEach(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', EXPIRED_ID), baseJob(EXPIRED_ID, EXPIRED_TITLE, { closingDate: '2026-01-31' }));
    await setDoc(doc(db, 'Jobs', REOPEN_ID), baseJob(REOPEN_ID, REOPEN_TITLE, { status: 'Closed', closingDate: '2026-01-31' }));
  });

  test('JA-7: a job past its closing date shows as Closed and is stored Closed, with an audit entry', async ({ page }) => {
    const started = Date.now();
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: EXPIRED_TITLE }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row).toContainText('closed');
    await expect.poll(async () => (await adminRead('Jobs', EXPIRED_ID))?.status, { timeout: 8000 }).toBe('Closed');
    // The audit entry follows the status write.
    await expect.poll(async () => {
      await signInAs('admin');
      return (await getDocs(query(collection(emulatorApp().db, 'AuditLog'), where('entityId', '==', EXPIRED_ID)))).docs
        .map((d) => d.data())
        .filter((a) => (a.at?.toMillis?.() ?? 0) >= started - 2000)
        .map((a) => a.detail);
    }, { timeout: 8000 }).toEqual(['Auto-closed: closing date 2026-01-31 has passed (was Active)']);
  });

  test('JA-7: a hiring manager sees an expired job as Closed, and their load writes nothing', async ({ page }) => {
    const HM_ID = 'JOB-FLOW-I6-EXPIRED-HM';
    const HM_TITLE = 'Flow Suite I6 Expired HM Role (JA-7)';
    const hm = await uidOf('hm');
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', HM_ID), baseJob(HM_ID, HM_TITLE, { closingDate: '2026-01-31', hiringTeamIds: [hm] }));
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/jobs`, { waitUntil: 'load' });
    const row = page.getByRole('table', { name: 'My jobs' }).locator('tr', { hasText: HM_TITLE });
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row).toContainText('Closed');
    // M12f: the HM's load does not attempt the close; the stored job is unchanged.
    expect((await adminRead('Jobs', HM_ID))?.status).toBe('Active');
  });

  test('JA-7: a job re-opened with no new closing date stays open, with no deadline', async ({ page, browser }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: REOPEN_TITLE }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row).toContainText('closed');
    await row.getByTitle('Re-open (re-advertise)', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect(row).toContainText('re-advertised', { timeout: 8000 });

    // Stored with no deadline, so a reload (which closes expired jobs) keeps it open.
    await expect.poll(async () => (await adminRead('Jobs', REOPEN_ID))?.status, { timeout: 8000 }).toBe('Re-advertised');
    expect((await adminRead('Jobs', REOPEN_ID))?.closingDate).toBeUndefined();
    await page.reload({ waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: REOPEN_TITLE }).first()).toContainText('re-advertised', { timeout: 8000 });
    expect((await adminRead('Jobs', REOPEN_ID))?.status).toBe('Re-advertised');

    // Candidates can see it again.
    const pub = await (await browser.newContext()).newPage();
    await pub.goto(`${BASE_URL}/jobs`, { waitUntil: 'load' });
    await expect(pub.getByText(REOPEN_TITLE)).toBeVisible({ timeout: 8000 });
    await pub.context().close();
  });
});
