// Flow suite — Wave I batch I4: staff job page (C6, LL-3), export by status
// (C14), job alert link (C3), location type-ahead (C2).
// Requirement-row tests are titled "LL-3: ..." (picked up by
// jsonl-reporter.ts and pnpm evidence:regenerate); client-request tests are
// titled "C6: ..." and are regression coverage only.
// Seeds use fixed ids (JOB-FLOW-I4-*, APP-FLOW-I4-*) and every beforeAll
// resets its own state, so the file passes twice against one emulator.
// Runnable alone: `npx playwright test tests/flows/client-changes-i4.spec.ts`.
import { test, expect } from '@playwright/test';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { BASE_URL, emulatorApp, loginAs, signInAs } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/client-changes-i4.spec.ts. Safe to delete.</p>',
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
  await setDoc(doc(db, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: candidateId, byName: candidateName, at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    ...extra,
  });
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
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE, {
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

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    for (const a of [TARGET, OTHER]) await seedApplication(a.id, JOB_ID, JOB_TITLE, a.cand, a.name, 'longlisted');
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
    await expect(page.getByText('1 candidate(s) moved to Shortlisted.')).toBeVisible({ timeout: 8000 });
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
    const lines = (await downloadText(csv)).toString('utf8').replace(/^﻿/, '').trim().split('\r\n');
    expect(lines).toHaveLength(3);
    for (const name of SHORT) expect(lines.some((l) => l.includes(name))).toBe(true);
    for (const line of lines.slice(1)) expect(line).toContain('"Shortlisted"');
    for (const name of OTHERS) expect(lines.some((l) => l.includes(name))).toBe(false);
  });
});
