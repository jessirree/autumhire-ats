// Flow suite — Wave I batch I4: staff job page (C6, LL-3), export by status
// (C14), job alert link (C3), location type-ahead (C2).
// Requirement-row tests are titled "LL-3: ..." (picked up by
// jsonl-reporter.ts and pnpm evidence:regenerate); client-request tests are
// titled "C6: ..." and are regression coverage only.
// Seeds use fixed ids (JOB-FLOW-I4-*, APP-FLOW-I4-*) and every beforeAll
// resets its own state, so the file passes twice against one emulator.
// Runnable alone: `npx playwright test tests/flows/client-changes-i4.spec.ts`.
import { test, expect } from '@playwright/test';
import { collection, doc, getDoc, getDocs, query, setDoc, Timestamp, where } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { BASE_URL, callFunction, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/client-changes-i4.spec.ts. Safe to delete.</p>',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    grade: '5a', // JE-2 (I6.1): the wizard will not proceed past step 1 without one
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

/** SEC-3: puts a hiring manager on the job's team, as jobService.createJob would. */
function teamOf(uid: string, name: string, email: string) {
  return { hiringTeam: [{ id: uid, name, email, role: 'hiring-manager' }], hiringTeamIds: [uid] };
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

// ─── LL-3: the hiring manager reads the job from candidate detail ─────────
test.describe('LL-3 staff job page', () => {
  const JOB_ID = 'JOB-FLOW-I4-LL3';
  const JOB_TITLE = 'Flow Suite I4 Job Page Role';
  const DESCRIPTION = 'Flow Suite I4: maintains the regional reporting pipeline.';
  const QUESTION = 'Flow Suite I4: do you hold a valid driving licence?';
  const APPS = [
    { id: 'APP-FLOW-I4-LL3-A', cand: 'flow-i4-ll3-a', name: 'Flow Suite I4 Page Alpha', status: 'longlisted' },
    { id: 'APP-FLOW-I4-LL3-B', cand: 'flow-i4-ll3-b', name: 'Flow Suite I4 Page Bravo', status: 'longlisted' },
    { id: 'APP-FLOW-I4-LL3-C', cand: 'flow-i4-ll3-c', name: 'Flow Suite I4 Page Charlie', status: 'shortlisted' },
  ];

  test.beforeAll(async () => {
    const hm = await signInAs('hm');
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      ...teamOf(hm.uid, 'Test Hiring Manager', 'hm@test.autumhire.local'),
      description: `<p>${DESCRIPTION}</p>`,
      questions: [{
        id: 'q-licence', text: QUESTION, type: 'checkbox', mandatory: true, instructions: '',
        choices: [{ label: 'Yes', points: 10 }, { label: 'No', points: 0 }],
      }],
    }));
    for (const a of APPS) await seedApplication(a.id, JOB_ID, JOB_TITLE, a.cand, a.name, a.status);
  });

  test("LL-3: a hiring manager opens a job's read-only page from candidate detail", async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/candidate-detail/${APPS[0].id}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: APPS[0].name })).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'View Job Specification' }).click();

    // Not bounced by a route guard: the HM's own job page, read-only.
    await expect(page).toHaveURL(new RegExp(`/hiring/jobs/${JOB_ID}$`), { timeout: 8000 });
    await expect(page.getByRole('heading', { name: JOB_TITLE })).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(DESCRIPTION)).toBeVisible();
    // Screening question with its scoring.
    const questions = page.locator('[aria-label="Screening questions"]');
    await expect(questions).toContainText(QUESTION);
    await expect(questions.getByTestId('question-scoring')).toHaveText('Yes: 10 pts · No: 0 pts');
    // Counts by status, and the applicant list.
    const counts = page.locator('[aria-label="Applicants by status"]');
    await expect(counts.locator('[data-status="longlisted"]')).toContainText('2');
    await expect(counts.locator('[data-status="shortlisted"]')).toContainText('1');
    for (const a of APPS) await expect(page.locator('tr', { hasText: a.name })).toBeVisible();
    // Positive control above (the page rendered its data); the HM has no editor.
    await expect(page.getByRole('button', { name: 'Edit job' })).toHaveCount(0);

    // Back returns to the candidate it came from.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(new RegExp(`/hiring/candidate-detail/${APPS[0].id}$`));
  });
});

// ─── C6: staff shortlist from the job page ────────────────────────────────
test.describe('C6 shortlist from the job page', () => {
  const JOB_ID = 'JOB-FLOW-I4-C6';
  const JOB_TITLE = 'Flow Suite I4 Shortlist Role';
  const TARGET = { id: 'APP-FLOW-I4-C6-A', cand: 'flow-i4-c6-a', name: 'Flow Suite I4 Shortlist Alpha' };
  const OTHER = { id: 'APP-FLOW-I4-C6-B', cand: 'flow-i4-c6-b', name: 'Flow Suite I4 Shortlist Bravo' };
  const NEW = { id: 'APP-FLOW-I4-C6-NEW', cand: 'flow-i4-c6-new', name: 'Flow Suite I4 Shortlist New' };
  const REJ = { id: 'APP-FLOW-I4-C6-REJ', cand: 'flow-i4-c6-rej', name: 'Flow Suite I4 Shortlist Reject' };

  test.beforeAll(async () => {
    const hm = await signInAs('hm');
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, teamOf(hm.uid, 'Test Hiring Manager', 'hm@test.autumhire.local')));
    for (const a of [TARGET, OTHER, REJ]) await seedApplication(a.id, JOB_ID, JOB_TITLE, a.cand, a.name, 'longlisted');
    await seedApplication(NEW.id, JOB_ID, JOB_TITLE, NEW.cand, NEW.name, 'applied');
    // Notices from earlier runs (clients may not delete notifications).
    await writeWithoutRules(async (rdb) => {
      const { deleteDoc } = await import('firebase/firestore');
      const old = await getDocs(query(collection(rdb, 'Notifications'), where('userId', '==', REJ.cand)));
      for (const d of old.docs) await deleteDoc(d.ref);
    });
  });

  test("C6: a hiring manager cannot move a candidate their Shortlisting page doesn't offer", async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/jobs/${JOB_ID}`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: NEW.name });
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.locator('input[type="checkbox"]').check();
    // C8b.2: with only a New candidate selected, the HM's actions are greyed
    // out, saying why. Positive control: the select itself is there and on.
    const bulk = page.getByRole('combobox', { name: 'Bulk action' });
    await expect(bulk).toBeEnabled();
    const shortlist = bulk.locator('option', { hasText: 'Move to Shortlist' });
    await expect(shortlist).toBeDisabled();
    await expect(shortlist).toHaveAttribute('title', 'all at New: not moved by Move to Shortlist');
    await expect(page.getByRole('button', { name: 'Apply Action' })).toBeDisabled();

    await signInAs('admin');
    const data = (await getDoc(doc(emulatorApp().db, 'Applications', NEW.id))).data()!;
    expect(data.status).toBe('applied');
  });

  test('C6: a hiring manager rejecting from the job page sends the regret notice', async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/jobs/${JOB_ID}`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: REJ.name });
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.locator('input[type="checkbox"]').check();
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Reject Candidates');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reject Candidates' }).click();
    await expect(page.getByText('1 candidate moved to Rejected.')).toBeVisible({ timeout: 8000 });

    let notices: { type?: string }[] = [];
    await writeWithoutRules(async (rdb) => {
      const snap = await getDocs(query(collection(rdb, 'Notifications'), where('userId', '==', REJ.cand)));
      notices = snap.docs.map((d) => d.data());
    });
    expect(notices.map((n) => n.type)).toContain('regret');
  });

  test('C6: a hiring manager shortlists a candidate from the job page', async ({ page }) => {
    await loginAs(page, 'hm');
    await page.goto(`${BASE_URL}/hiring/jobs/${JOB_ID}`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: TARGET.name });
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.locator('input[type="checkbox"]').check();
    await expect(page.getByText('1 candidate selected')).toBeVisible();

    // The HM's actions today: shortlist or reject, not the recruiter's full set.
    const bulk = page.getByRole('combobox', { name: 'Bulk action' });
    await expect(bulk.locator('option', { hasText: 'Move to Shortlist' })).toHaveCount(1);
    await expect(bulk.locator('option', { hasText: 'Move to Interview' })).toHaveCount(0);
    await bulk.selectOption('Move to Shortlist');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move to Shortlist' }).click();
    await expect(page.getByText('1 candidate moved to Shortlisted.')).toBeVisible({ timeout: 8000 });
    await expect(row).toContainText('Shortlisted');

    // The stored Application, not the toast.
    const { db } = emulatorApp();
    await signInAs('admin');
    const data = (await getDoc(doc(db, 'Applications', TARGET.id))).data()!;
    expect(data.status).toBe('shortlisted');
    const history = data.statusHistory as { status: string; byName: string }[];
    expect(history[history.length - 1].status).toBe('shortlisted');
    // Only the selected candidate moved.
    expect((await getDoc(doc(db, 'Applications', OTHER.id))).data()!.status).toBe('longlisted');
  });

  test('C6: a recruiter opens the job page from a Job Adverts row', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    await page.getByRole('button', { name: `View ${JOB_TITLE}` }).click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/jobs/${JOB_ID}$`), { timeout: 8000 });
    await expect(page.getByRole('heading', { name: JOB_TITLE })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('tr', { hasText: TARGET.name })).toBeVisible();
    // Recruiters keep the editor, from an Edit button.
    await page.getByRole('button', { name: 'Edit job' }).click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/post-job\\?edit=${JOB_ID}$`));
  });
});

// ─── C14: export candidates by status ─────────────────────────────────────
test.describe('C14 export by status', () => {
  const JOB_ID = 'JOB-FLOW-I4-C14';
  const JOB_TITLE = 'Flow Suite I4 Export Role';
  const SHORT = ['Flow Suite I4 Export Short One', 'Flow Suite I4 Export Short Two'];
  const OTHERS = ['Flow Suite I4 Export Longlisted', 'Flow Suite I4 Export New'];

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    await seedApplication('APP-FLOW-I4-C14-S1', JOB_ID, JOB_TITLE, 'flow-i4-c14-s1', SHORT[0], 'shortlisted');
    await seedApplication('APP-FLOW-I4-C14-S2', JOB_ID, JOB_TITLE, 'flow-i4-c14-s2', SHORT[1], 'shortlisted');
    await seedApplication('APP-FLOW-I4-C14-L', JOB_ID, JOB_TITLE, 'flow-i4-c14-l', OTHERS[0], 'longlisted');
    await seedApplication('APP-FLOW-I4-C14-A', JOB_ID, JOB_TITLE, 'flow-i4-c14-a', OTHERS[1], 'applied');
  });

  async function chooseOnly(page: import('@playwright/test').Page, label: string) {
    await page.getByRole('button', { name: 'Export statuses: All statuses' }).click();
    await page.getByRole('checkbox', { name: label, exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: `Export statuses: ${label}` })).toBeVisible();
  }

  async function downloadText(download: import('@playwright/test').Download): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of (await download.createReadStream())!) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  test('C14: a status with no applicants exports nothing and says so', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    for (const name of [...SHORT, ...OTHERS]) await expect(page.locator('tr', { hasText: name })).toBeVisible({ timeout: 8000 });
    await chooseOnly(page, 'Hired');
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    for (const button of ['Export to CSV', 'Export to Excel']) {
      await page.getByRole('button', { name: button }).click();
      // Positive control: the click was handled and the export decided.
      await expect(page.getByText('No Hired applications on this job; nothing was exported.').first()).toBeVisible({ timeout: 8000 });
    }
    expect(downloads).toBe(0);
  });

  test('C14: exporting only Shortlisted yields only shortlisted rows', async ({ page }) => {
    await loginAs(page, 'recruiter');

    // Excel, from the staff job page.
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    for (const name of [...SHORT, ...OTHERS]) await expect(page.locator('tr', { hasText: name })).toBeVisible({ timeout: 8000 });
    await chooseOnly(page, 'Shortlisted');
    const [xlsx] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'Export to Excel' }).click(),
    ]);
    expect(xlsx.suggestedFilename()).toMatch(new RegExp(`^${JOB_ID}-applications-shortlisted-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
    const JSZip = (await import('jszip')).default;
    const book = await JSZip.loadAsync(await downloadText(xlsx));
    const sheetPaths = Object.keys(book.files).filter((f) => /^xl\/worksheets\/sheet\d*\.xml$/.test(f)).sort();
    const shared = book.file('xl/sharedStrings.xml') ? await book.file('xl/sharedStrings.xml')!.async('text') : '';
    const firstSheet = (await book.file(sheetPaths[0])!.async('text')) + shared;
    // Positive control: both shortlisted candidates and their status are there.
    for (const name of SHORT) expect(firstSheet).toContain(name);
    expect(firstSheet).toContain('Shortlisted');
    for (const name of OTHERS) expect(firstSheet).not.toContain(name);
    // Header + exactly two data rows on the Applications sheet.
    const sheetXml = await book.file(sheetPaths[0])!.async('text');
    expect(sheetXml.match(/<row /g)).toHaveLength(3);

    // CSV, from the Applications page.
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    for (const name of [...SHORT, ...OTHERS]) await expect(page.locator('tr', { hasText: name })).toBeVisible({ timeout: 8000 });
    await chooseOnly(page, 'Shortlisted');
    const [csv] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'Export to CSV' }).click(),
    ]);
    expect(csv.suggestedFilename()).toMatch(/^applications-shortlisted-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = (await downloadText(csv)).toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(3);
    for (const name of SHORT) expect(lines.some((l) => l.includes(name))).toBe(true);
    for (const line of lines.slice(1)) expect(line).toContain('"Shortlisted"');
    for (const name of OTHERS) expect(lines.some((l) => l.includes(name))).toBe(false);
  });
});

// ─── LL-9: share a profile with its documents ─────────────────────────────
test.describe('LL-9 share profiles with documents', () => {
  const JOB_ID = 'JOB-FLOW-I4-LL9';
  const JOB_TITLE = 'Flow Suite I4 Share Role';
  const A = { id: 'APP-FLOW-I4-LL9-A', name: 'Flow Suite I4 Share Alpha' };
  const B = { id: 'APP-FLOW-I4-LL9-B', name: 'Flow Suite I4 Share Bravo' };
  const RECIPIENT = 'panel.reviewer@example.com';
  const QUESTION = 'Flow Suite I4: years of field experience?';
  const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.4\n% ${label}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`);
  const sizes: Record<string, number> = {};

  /** Upload as the candidate (storage.rules: own folder, PDF only) and return the download URL the app stores. */
  async function upload(role: 'candidate5' | 'candidate6', uid: string, name: string): Promise<string> {
    await signInAs(role);
    const { storage } = emulatorApp();
    const bytes = pdf(name);
    sizes[name] = bytes.length;
    // SEC-3 S1: storage.rules refuses overwriting an application document, so
    // each run uploads under a fresh object name (the file name the app shows
    // comes from the Application's *FileName fields, not this path).
    const r = ref(storage, `applications/${JOB_ID}/${uid}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-${name}`);
    await uploadBytes(r, bytes, { contentType: 'application/pdf' });
    return getDownloadURL(r);
  }

  async function sharesFor(appId: string) {
    await signInAs('admin');
    const snap = await getDocs(query(collection(emulatorApp().db, 'ProfileShares'), where('applicationIds', 'array-contains', appId)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown> & { id: string });
  }

  test.beforeAll(async () => {
    const candA = await signInAs('candidate5');
    const candB = await signInAs('candidate6');
    const cvA = await upload('candidate5', candA.uid, 'cv-alpha.pdf');
    const coverA = await upload('candidate5', candA.uid, 'cover-alpha.pdf');
    const cvB = await upload('candidate6', candB.uid, 'cv-bravo.pdf');
    // SEC-3 F6: panel2 shares as a hiring manager, so is on this job's team.
    const panel2 = await signInAs('panel2');

    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      ...teamOf(panel2.uid, 'Panel Member Two', 'panel2@test.autumhire.local'),
      questions: [{ id: 'q-exp', text: QUESTION, type: 'number', mandatory: true, instructions: '', score: 5 }],
    }));
    await seedApplication(A.id, JOB_ID, JOB_TITLE, candA.uid, A.name, 'shortlisted', {
      cvUrl: cvA, cvFileName: 'cv-alpha.pdf', coverLetterUrl: coverA, coverLetterFileName: 'cover-alpha.pdf',
      answers: [{ questionId: 'q-exp', question: QUESTION, answer: '6', score: 5 }],
    });
    await seedApplication(B.id, JOB_ID, JOB_TITLE, candB.uid, B.name, 'shortlisted', { cvUrl: cvB, cvFileName: 'cv-bravo.pdf' });

    // Shares from earlier runs: only the function may write them, so clear without rules.
    await writeWithoutRules(async (rdb) => {
      const { deleteDoc } = await import('firebase/firestore');
      for (const id of [A.id, B.id]) {
        const snap = await getDocs(query(collection(rdb, 'ProfileShares'), where('applicationIds', 'array-contains', id)));
        for (const d of snap.docs) await deleteDoc(d.ref);
      }
    });
  });

  test("LL-9: sharing a candidate sends their CV and cover letter", async ({ page }) => {
    // The first call cold-starts the function in the emulator (about 15 s here).
    test.setTimeout(90_000);
    expect(await sharesFor(A.id)).toHaveLength(0);
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/candidate-detail/${A.id}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: A.name })).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'Send via Autumhire' }).click();
    await page.locator('#share-recipients').fill(RECIPIENT);
    await page.locator('#share-note').fill('Flow Suite I4: please review.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // Mail is off in the emulator (functions/.env.local), and the UI says so.
    await expect(page.getByText('Email sending is switched off on this server')).toBeVisible({ timeout: 60000 });

    // What the function would have sent, from its ProfileShares record.
    const shares = await sharesFor(A.id);
    expect(shares).toHaveLength(1);
    const share = shares[0];
    expect(share.emailStatus).toBe('skipped');
    expect(share.emailSkipReason).toBe('mail-disabled');
    expect(share.recipients).toEqual([RECIPIENT]);
    expect(share.subject).toBe(`Candidate profile: ${A.name} (${JOB_TITLE})`);
    expect(share.attachments).toEqual([
      { applicationId: A.id, filename: `${A.name} - CV.pdf`, size: sizes['cv-alpha.pdf'] },
      { applicationId: A.id, filename: `${A.name} - Cover Letter.pdf`, size: sizes['cover-alpha.pdf'] },
    ]);
    expect(share.skipped).toEqual([]);

    // One audit entry for the share.
    const audit = await getDocs(query(collection(emulatorApp().db, 'AuditLog'), where('entityId', '==', A.id)));
    const entries = audit.docs.map((d) => d.data()).filter((e) => e.action === 'share' && String(e.detail).includes(share.id));
    expect(entries).toHaveLength(1);
    expect(entries[0].detail).toContain('2 document(s) attached');
  });

  test('LL-9: several candidates share in one email from a bulk selection', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    for (const x of [A, B]) {
      const row = page.locator('tr', { hasText: x.name });
      await expect(row).toBeVisible({ timeout: 8000 });
      await row.locator('input[type="checkbox"]').check();
    }
    await expect(page.getByText('2 candidates selected')).toBeVisible();
    await page.getByRole('button', { name: 'Send via Autumhire' }).click();
    await page.locator('#share-recipients').fill(RECIPIENT);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Email sending is switched off on this server')).toBeVisible({ timeout: 20000 });

    const both = (await sharesFor(B.id)).filter((s) => (s.applicationIds as string[]).includes(A.id));
    expect(both).toHaveLength(1);
    expect(both[0].subject).toBe('2 candidate profiles from Autumhire');
    // Each candidate's documents, CV first; candidates in the list's order.
    expect((both[0].attachments as { filename: string }[]).map((a) => a.filename).sort()).toEqual([
      `${A.name} - CV.pdf`, `${A.name} - Cover Letter.pdf`, `${B.name} - CV.pdf`,
    ]);
  });

  test('LL-9: more than 25 candidates are refused before sending', async ({ page }) => {
    const JOB_ID = 'JOB-FLOW-I4-LL9-MANY';
    const TITLE = 'Flow Suite I4 Share Many Role';
    await signInAs('admin');
    await setDoc(doc(emulatorApp().db, 'Jobs', JOB_ID), baseJob(JOB_ID, TITLE));
    for (let i = 1; i <= 26; i++) {
      const n = String(i).padStart(2, '0');
      await seedApplication(`APP-FLOW-I4-LL9-MANY-${n}`, JOB_ID, TITLE, `flow-i4-ll9-many-${n}`, `Flow Suite I4 Many ${n}`, 'longlisted');
    }
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: 'Flow Suite I4 Many 26' })).toBeVisible({ timeout: 8000 });
    await page.getByRole('checkbox', { name: 'Select all candidates' }).check();
    await expect(page.getByText('26 candidates selected')).toBeVisible();
    await page.getByRole('button', { name: 'Send via Autumhire' }).click();
    const dialog = page.getByRole('dialog', { name: 'Send via Autumhire' });
    await expect(dialog.getByRole('alert')).toHaveText('26 candidates are selected. Send up to 25 at a time.');
    await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  });

  test('LL-9: only staff may call the share function', async () => {
    // Positive control: a recruiter's direct call goes through.
    await signInAs('recruiter');
    const ok = await callFunction<Record<string, unknown>, { status: string; attached: string[] }>('shareCandidateProfiles', {
      applicationIds: [B.id], recipients: [RECIPIENT], note: '',
    });
    expect(ok.status).toBe('skipped');
    expect(ok.attached).toEqual([`${B.name} - CV.pdf`]);

    // The candidate whose own application it is gets refused.
    await signInAs('candidate6');
    await expect(
      callFunction('shareCandidateProfiles', { applicationIds: [B.id], recipients: ['me@example.com'], note: '' }),
    ).rejects.toMatchObject({ code: 'functions/permission-denied' });
  });

  test('LL-9: a staff member demoted to candidate may not share while the old claim lasts', async () => {
    // Positive control: panel2 (hiring manager) can share.
    const hm = await signInAs('panel2');
    const ok = await callFunction<Record<string, unknown>, { status: string }>('shareCandidateProfiles', {
      applicationIds: [B.id], recipients: [RECIPIENT], note: '',
    });
    expect(ok.status).toBe('skipped');

    // Demote on the Users doc only, then reuse the still-valid token
    // (no sign-in): its claim still says hiring-manager.
    let before: unknown;
    await writeWithoutRules(async (rdb) => {
      before = (await getDoc(doc(rdb, 'Users', hm.uid))).data()?.role;
      await setDoc(doc(rdb, 'Users', hm.uid), { role: 'candidate' }, { merge: true });
    });
    try {
      await expect(
        callFunction('shareCandidateProfiles', { applicationIds: [B.id], recipients: [RECIPIENT], note: '' }),
      ).rejects.toMatchObject({ code: 'functions/permission-denied' });
    } finally {
      await writeWithoutRules(async (rdb) => {
        await setDoc(doc(rdb, 'Users', hm.uid), { role: before ?? 'hiring-manager' }, { merge: true });
      });
      // syncUserRoleClaim rewrites the claim on each change: wait until it is
      // back, so later tests signing in as panel2 get a staff token.
      await expect.poll(async () => {
        const u = await signInAs('panel2');
        return (await u.getIdTokenResult(true)).claims.role;
      }, { timeout: 20_000 }).toBe(before ?? 'hiring-manager');
    }
  });

  test('LL-9: a deactivated staff account may not share, even with its role claim', async () => {
    // panel2 is a hiring manager: staff by claim. Positive control first.
    const hm = await signInAs('panel2');
    const ok = await callFunction<Record<string, unknown>, { status: string }>('shareCandidateProfiles', {
      applicationIds: [B.id], recipients: [RECIPIENT], note: '',
    });
    expect(ok.status).toBe('skipped');

    let before: unknown;
    await writeWithoutRules(async (rdb) => {
      before = (await getDoc(doc(rdb, 'Users', hm.uid))).data()?.status;
      await setDoc(doc(rdb, 'Users', hm.uid), { status: 'inactive' }, { merge: true });
    });
    try {
      await signInAs('panel2');
      await expect(
        callFunction('shareCandidateProfiles', { applicationIds: [B.id], recipients: [RECIPIENT], note: '' }),
      ).rejects.toMatchObject({ code: 'functions/permission-denied' });
    } finally {
      await writeWithoutRules(async (rdb) => {
        await setDoc(doc(rdb, 'Users', hm.uid), { status: before ?? 'active' }, { merge: true });
      });
    }
  });
});

// ─── C3: the job alert links to the job ───────────────────────────────────
test.describe('C3 job alert link', () => {
  const JOB_ID = 'JOB-FLOW-I4-C3';
  const JOB_TITLE = 'Flow Suite I4 Alert Role';

  async function alertsFor(uid: string) {
    await signInAs('candidate4');
    const snap = await getDocs(query(collection(emulatorApp().db, 'Notifications'), where('userId', '==', uid)));
    return snap.docs.map((d) => d.data()).filter((n) => n.relatedId === JOB_ID);
  }

  test.beforeAll(async () => {
    const subscriber = await signInAs('candidate4');
    const { db } = emulatorApp();
    // The subscriber writes their own JobAlerts doc (doc id = uid), as JobBoard does.
    await setDoc(doc(db, 'JobAlerts', subscriber.uid), {
      userId: subscriber.uid, email: 'candidate4@test.autumhire.local', name: 'Candidate Four', createdAt: Timestamp.now(),
    });
    const recruiter = await signInAs('recruiter');
    await signInAs('admin');
    // A draft, so saving it from the editor publishes it (Draft → Active).
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
      status: 'Draft', location: 'Kisumu, Kenya',
      hiringTeam: [{ id: recruiter.uid, name: 'Rita Recruiter', email: 'recruiter@test.autumhire.local', role: 'Recruiter' }],
      coordinatorId: recruiter.uid,
    }));
    // Alerts from earlier runs (clients may not delete notifications).
    await writeWithoutRules(async (rdb) => {
      const { deleteDoc } = await import('firebase/firestore');
      const snap = await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', JOB_ID)));
      for (const d of snap.docs) await deleteDoc(d.ref);
    });
  });

  test('C3: a confidential job is not announced to subscribers', async ({ page }) => {
    const CONF = { id: 'JOB-FLOW-I4-C3-CONF', title: 'Flow Suite I4 Confidential Alert Role' };
    const CTRL = { id: 'JOB-FLOW-I4-C3-CTRL', title: 'Flow Suite I4 Public Alert Control' };
    const recruiter = await signInAs('recruiter');
    await signInAs('admin');
    const { db } = emulatorApp();
    const team = {
      hiringTeam: [{ id: recruiter.uid, name: 'Rita Recruiter', email: 'recruiter@test.autumhire.local', role: 'Recruiter' }],
      coordinatorId: recruiter.uid, location: 'Kisumu, Kenya',
    };
    await setDoc(doc(db, 'Jobs', CONF.id), baseJob(CONF.id, CONF.title, { ...team, status: 'Draft', isConfidential: true }));
    await setDoc(doc(db, 'Jobs', CTRL.id), baseJob(CTRL.id, CTRL.title, { ...team, status: 'Draft' }));
    const subscriber = await signInAs('candidate4');
    const alertsAbout = async (jobId: string) => {
      let n = 0;
      await writeWithoutRules(async (rdb) => {
        const snap = await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', jobId)));
        n = snap.docs.filter((d) => d.data().userId === subscriber.uid).length;
      });
      return n;
    };
    await writeWithoutRules(async (rdb) => {
      const { deleteDoc } = await import('firebase/firestore');
      for (const id of [CONF.id, CTRL.id]) {
        const snap = await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', id)));
        for (const d of snap.docs) await deleteDoc(d.ref);
      }
    });

    await loginAs(page, 'recruiter');
    // Publish the confidential job first, then the public control.
    for (const job of [CONF, CTRL]) {
      await page.goto(`${BASE_URL}/recruiter/post-job?edit=${job.id}`, { waitUntil: 'load' });
      await expect(page.locator('input[value="' + job.title + '"]').first()).toBeVisible({ timeout: 8000 });
      for (let i = 0; i < 4; i++) await page.getByRole('button', { name: /Next Step|Review & Publish/ }).first().click();
      await page.getByRole('button', { name: /Save Changes/ }).first().click();
      await expect(page.getByText('Job updated successfully!')).toBeVisible({ timeout: 8000 });
    }
    // Positive control: the public job, published after, was announced.
    await expect.poll(() => alertsAbout(CTRL.id), { timeout: 10000 }).toBe(1);
    expect(await alertsAbout(CONF.id)).toBe(0);
  });

  test('C3: a job alert contains a link to the job', async ({ page }) => {
    const subscriber = await signInAs('candidate4');
    expect(await alertsFor(subscriber.uid)).toHaveLength(0);

    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: 'Edit Job' })).toBeVisible({ timeout: 8000 });
    await expect(page.locator('input[value="' + JOB_TITLE + '"]').first()).toBeVisible({ timeout: 8000 });
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: /Next Step|Review & Publish/ }).first().click();
    await page.getByRole('button', { name: /Save Changes/ }).first().click();
    await expect(page.getByText('Job updated successfully!')).toBeVisible({ timeout: 8000 });

    // The subscriber's notification (also the alert email's body).
    await expect.poll(async () => (await alertsFor(subscriber.uid)).length, { timeout: 10000 }).toBe(1);
    const [alert] = await alertsFor(subscriber.uid);
    expect(alert.title).toContain(JOB_TITLE);
    expect(alert.body).toContain(JOB_TITLE);
    const url = /https?:\/\/\S+/.exec(alert.body as string)?.[0];
    expect(url, 'a link in the alert body').toBeTruthy();
    expect(new URL(url!).pathname).toBe(`/jobs/${JOB_ID}`);
    // The link opens the public job page.
    await page.goto(url!, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: JOB_TITLE })).toBeVisible({ timeout: 8000 });
  });
});

// ─── C2: location type-ahead ──────────────────────────────────────────────
test.describe('C2 location type-ahead', () => {
  const JOB_ID = 'JOB-FLOW-I4-C2';
  const JOB_TITLE = 'Flow Suite I4 Location Role';
  const BOARD_OLD = { id: 'JOB-FLOW-I4-C2-OLD', title: 'Flow Suite I4 Old Free Text Nakuru Role', location: 'Nakuru town' };
  const BOARD_CONTROL = { id: 'JOB-FLOW-I4-C2-CONTROL', title: 'Flow Suite I4 Remote Control Role', location: 'Remote' };

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, { status: 'Draft', location: 'Somewhere old' }));
    for (const j of [BOARD_OLD, BOARD_CONTROL]) await setDoc(doc(db, 'Jobs', j.id), baseJob(j.id, j.title, { location: j.location }));
  });

  test('C2: typing a city suggests it and saves the chosen location on the job', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    const field = page.locator('#job-location');
    // The old free-text value shows and is editable.
    await expect(field).toHaveValue('Somewhere old', { timeout: 8000 });
    await field.fill('');
    await field.pressSequentially('nairo');
    const option = page.getByRole('option', { name: 'Nairobi, Kenya' });
    await expect(option).toBeVisible({ timeout: 8000 });
    // Record whether each Enter's default action (a form's implicit submit)
    // was prevented, read once dispatch is over.
    await page.evaluate(() => {
      const w = window as unknown as { enterPrevented: boolean[] };
      w.enterPrevented = [];
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') setTimeout(() => w.enterPrevented.push(e.defaultPrevented), 0);
      }, true);
    });
    // Keyboard: the first suggestion is highlighted; Enter takes it.
    await field.press('Enter');
    // Positive control: this Enter was handled (it picked the suggestion).
    await expect(field).toHaveValue('Nairobi, Kenya');
    await expect(option).toHaveCount(0);
    // Enter with the list closed keeps the value.
    await field.press('Enter');
    await expect(field).toHaveValue('Nairobi, Kenya');
    // Both Enters, list open then closed, had their default prevented: in a
    // <form>, neither would submit it.
    await expect.poll(() => page.evaluate(() => (window as unknown as { enterPrevented: boolean[] }).enterPrevented)).toEqual([true, true]);

    // Neither Enter, list open or closed, submitted the job: still on the
    // editor, no save message, and the stored job still has the old value
    // (the Save Draft below shows a save does reach it).
    const { db } = emulatorApp();
    await expect(page).toHaveURL(new RegExp(`/recruiter/post-job\\?edit=${JOB_ID}$`));
    await expect(page.getByText(/Draft saved successfully!|Job updated successfully!/)).toHaveCount(0);
    await signInAs('admin');
    expect((await getDoc(doc(db, 'Jobs', JOB_ID))).data()!.location).toBe('Somewhere old');

    await page.getByRole('button', { name: 'Save Draft' }).first().click();
    await expect(page.getByText('Draft saved successfully!')).toBeVisible({ timeout: 8000 });
    expect((await getDoc(doc(db, 'Jobs', JOB_ID))).data()!.location).toBe('Nairobi, Kenya');
  });

  test('C2: when the place list cannot load, the field says so and still takes free text', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.route('**/assets/locations-*.js', (route) => route.abort());
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    const field = page.locator('#job-location');
    // The editor loads the job, then fills the field: wait for that, or it
    // overwrites what is typed.
    await expect(field).not.toHaveValue('', { timeout: 8000 });
    await field.fill('');
    await field.pressSequentially('Nair');
    await expect(page.getByText('The place list could not be loaded; type the location.')).toBeVisible({ timeout: 8000 });
    await expect(field).toHaveValue('Nair');
  });

  test('C2: free text not in the list is kept', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    const field = page.locator('#job-location');
    await expect(field).toHaveValue(/./, { timeout: 8000 });
    await field.fill('');
    await field.pressSequentially('Multiple locations');
    await field.press('Tab');
    await expect(field).toHaveValue('Multiple locations');
    await page.getByRole('button', { name: 'Save Draft' }).first().click();
    await expect(page.getByText('Draft saved successfully!')).toBeVisible({ timeout: 8000 });
    await signInAs('admin');
    expect((await getDoc(doc(emulatorApp().db, 'Jobs', JOB_ID))).data()!.location).toBe('Multiple locations');
  });

  test('C2: the job board filter suggests places and still matches an old free-text location', async ({ page }) => {
    await page.goto(`${BASE_URL}/jobs`, { waitUntil: 'load' });
    // Positive control: both seeded jobs are on the board before filtering.
    await expect(page.getByText(BOARD_CONTROL.title).first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByText(BOARD_OLD.title).first()).toBeVisible();
    const filter = page.getByRole('combobox', { name: 'Filter by location' });
    await filter.pressSequentially('nakur');
    await page.getByRole('option', { name: 'Nakuru, Kenya' }).click();
    await expect(filter).toHaveValue('Nakuru, Kenya');
    await expect(page.getByText(BOARD_OLD.title).first()).toBeVisible();
    await expect(page.getByText(BOARD_CONTROL.title)).toHaveCount(0);
  });
});
