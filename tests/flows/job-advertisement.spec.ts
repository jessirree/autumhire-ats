// Flow suite — "Job advertisement" stage (docs/requirements-source.md).
// Runnable alone: `npx playwright test tests/flows/job-advertisement.spec.ts`.
import { test, expect } from '@playwright/test';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { BASE_URL, emulatorApp, loginAs, signInAs } from './helpers';

const JA1_TEMPLATE_CONTENT = 'Flow Suite JA-1 template content marker — this paragraph came from a Job Ad template, not typed in.';

const JA6_JOB_ID = 'JOB-FLOW-JA6';
const JA12_JOB_ID = 'JOB-FLOW-JA12';
const JA12_CONTROL_JOB_ID = 'JOB-FLOW-JA12-CONTROL';
const JA12_TITLE = 'Flow Suite Confidential Role (JA-12)';
const JA12_CONTROL_TITLE = 'Flow Suite Public Control Role (JA-12)';

function baseJob(overrides: Record<string, unknown>) {
  return {
    department: 'QA',
    location: 'Remote',
    jobType: 'Full-time',
    // JE-2 (I6.1): the wizard will not proceed past step 1 without a grade.
    grade: '5a',
    remoteType: 'Remote',
    description: 'Seeded by tests/flows/job-advertisement.spec.ts. Safe to delete.',
    advertType: 'external',
    isFeatured: false,
    requireResume: false,
    requireCoverLetter: false,
    allowOtherDocuments: false,
    questions: [],
    hiringTeam: [],
    closingDate: '2099-12-31',
    createdBy: 'flow-suite',
    createdByName: 'Flow Suite',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

test.beforeAll(async () => {
  await signInAs('admin');
  const { db } = emulatorApp();
  await setDoc(doc(db, 'Jobs', JA6_JOB_ID), baseJob({
    referenceNumber: JA6_JOB_ID,
    title: 'Flow Suite Closed Role (JA-6)',
    status: 'Closed',
    isConfidential: false,
    showOnCareerSite: true,
  }));
  await setDoc(doc(db, 'Jobs', JA12_JOB_ID), baseJob({
    referenceNumber: JA12_JOB_ID,
    title: JA12_TITLE,
    status: 'Active',
    isConfidential: true,
    showOnCareerSite: true,
    postedAt: Timestamp.now(),
  }));
  // A same-shaped, non-confidential job — the test waits for THIS to
  // render before asserting the confidential one is absent, so a slow or
  // not-yet-resolved getPublicJobs() fetch can't make the absence
  // assertion pass trivially before the page has actually finished
  // loading anything at all.
  await setDoc(doc(db, 'Jobs', JA12_CONTROL_JOB_ID), baseJob({
    referenceNumber: JA12_CONTROL_JOB_ID,
    title: JA12_CONTROL_TITLE,
    status: 'Active',
    isConfidential: false,
    showOnCareerSite: true,
    postedAt: Timestamp.now(),
  }));
  // Fixed id: an auto id added another copy per run, so toHaveCount(1) on
  // the picker failed on any re-run against the same emulator (HF9).
  await setDoc(doc(db, 'Templates', 'TPL-FLOW-JA1'), {
    name: 'Flow Suite JA-1 Template',
    category: 'Job Ad',
    content: JA1_TEMPLATE_CONTENT,
    status: 'Active',
    updatedAt: Timestamp.now(),
    updatedBy: 'Flow Suite',
  });
});

test('JA-6: re-opening a closed job automatically sets status to Re-advertised', async ({ page }) => {
  await loginAs(page, 'recruiter');
  await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });

  const row = page.locator('tr', { hasText: 'Flow Suite Closed Role (JA-6)' }).first();
  await expect(row).toBeVisible({ timeout: 8000 });
  await expect(row).toContainText('closed');

  await row.getByTitle('Re-open (re-advertise)', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'OK' }).click();

  await expect(row).toContainText('re-advertised', { timeout: 8000 });
  await page.reload({ waitUntil: 'load' });
  const rowAfterReload = page.locator('tr', { hasText: 'Flow Suite Closed Role (JA-6)' }).first();
  await expect(rowAfterReload).toContainText('re-advertised', { timeout: 8000 });
});

test('JA-12: a confidential job is hidden from the public advert but visible to staff', async ({ browser }) => {
  const publicContext = await browser.newContext();
  const publicPage = await publicContext.newPage();
  await publicPage.goto(`${BASE_URL}/jobs`, { waitUntil: 'load' });
  // Wait for the control job first — proves getPublicJobs() has actually
  // resolved and rendered, not just that the confidential title hasn't
  // shown up YET because the async fetch is still in flight.
  await expect(publicPage.getByText(JA12_CONTROL_TITLE)).toBeVisible({ timeout: 8000 });
  await expect(publicPage.getByText(JA12_TITLE)).toHaveCount(0);
  await publicContext.close();

  const staffContext = await browser.newContext();
  const staffPage = await staffContext.newPage();
  await loginAs(staffPage, 'recruiter');
  await staffPage.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
  await expect(staffPage.getByText(JA12_TITLE)).toBeVisible({ timeout: 8000 });
  await staffContext.close();
});

test('JA-1: the job builder loads an authored Job Ad template into the description field', async ({ page }) => {
  await loginAs(page, 'recruiter');
  await page.goto(`${BASE_URL}/recruiter/post-job`, { waitUntil: 'load' });

  // Positive control: the template must actually be an option in the
  // picker (proves getTemplates() resolved) before selecting it — the
  // same shape as JA-12's control job, applied to a dropdown instead of
  // a list.
  const templatePicker = page.getByRole('combobox').filter({ has: page.locator('option', { hasText: 'Load from template' }) });
  await expect(templatePicker.locator('option', { hasText: 'Flow Suite JA-1 Template' })).toHaveCount(1, { timeout: 8000 });
  await expect(page.getByText(JA1_TEMPLATE_CONTENT)).toHaveCount(0);

  await templatePicker.selectOption({ label: 'Flow Suite JA-1 Template' });
  await expect(page.getByText(JA1_TEMPLATE_CONTENT)).toBeVisible({ timeout: 8000 });
});

// ─── Wave I batch I1.1: C1 (Close job button invisible) + JA-4 (Cancelled) ───
test.describe('I1.1 job row actions and Cancel job', () => {
  const CANCEL_JOB_ID = 'JOB-FLOW-I1-CANCEL';
  const CANCEL_TITLE = 'Flow Suite I1 Cancel Role (JA-4)';
  const CONTROL_JOB_ID = 'JOB-FLOW-I1-CANCEL-CONTROL';
  const CONTROL_TITLE = 'Flow Suite I1 Active Control Role (JA-4)';

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    // setDoc overwrites, so a re-run starts from Active again.
    for (const [id, title] of [[CANCEL_JOB_ID, CANCEL_TITLE], [CONTROL_JOB_ID, CONTROL_TITLE]]) {
      await setDoc(doc(db, 'Jobs', id), baseJob({
        referenceNumber: id, title, status: 'Active', isConfidential: false,
        showOnCareerSite: true, postedAt: Timestamp.now(),
      }));
    }
  });

  /** Product of every ancestor's computed opacity: what the user actually sees. */
  async function effectiveOpacity(locator: import('@playwright/test').Locator): Promise<number> {
    return locator.evaluate((el) => {
      let o = 1;
      for (let n: Element | null = el; n; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
      return o;
    });
  }

  test('C1: job row actions are visible without hovering', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    await page.mouse.move(0, 0); // nothing hovered

    const row = page.locator('tr', { hasText: CONTROL_TITLE }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    const closeBtn = row.getByRole('button', { name: 'Close', exact: true });
    await expect(closeBtn).toHaveCount(1);
    // toBeVisible() treats opacity:0 as visible, so check what is painted.
    expect(await effectiveOpacity(closeBtn)).toBe(1);
    expect(await effectiveOpacity(row.getByRole('button', { name: 'Cancel job' }))).toBe(1);
    expect(await effectiveOpacity(row.getByRole('button', { name: 'Applications' }))).toBe(1);

    // The destructive confirm button used to have no background
    // (--destructive was undefined), so its white label vanished.
    await closeBtn.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    const confirmBg = await dialog.getByRole('button', { name: 'Confirm' })
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(confirmBg).not.toBe('rgba(0, 0, 0, 0)');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('JA-4: cancelling a job marks it Cancelled for staff and removes it from the public board', async ({ page, browser }) => {
    // Before: the job is on the public board (so its later absence means something).
    const pub = await browser.newContext();
    const pubPage = await pub.newPage();
    await pubPage.goto(`${BASE_URL}/jobs`, { waitUntil: 'load' });
    await expect(pubPage.getByText(CONTROL_TITLE)).toBeVisible({ timeout: 8000 });
    await expect(pubPage.getByText(CANCEL_TITLE)).toBeVisible();

    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    const row = page.locator('tr', { hasText: CANCEL_TITLE }).first();
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.getByRole('button', { name: 'Cancel job' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await dialog.getByRole('button', { name: 'Cancel job' }).click();
    await expect(row).toContainText('cancelled', { timeout: 8000 });

    // Stored value, not just the label.
    const { db } = emulatorApp();
    await signInAs('admin');
    const snap = await getDoc(doc(db, 'Jobs', CANCEL_JOB_ID));
    expect(snap.data()?.status).toBe('Cancelled');

    // Staff Cancelled filter: control first (Active job hidden), then the cancelled one shown.
    await page.reload({ waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: CONTROL_TITLE })).toHaveCount(1, { timeout: 8000 });
    const statusSelect = page.locator('select').filter({ has: page.locator('option', { hasText: 'All Statuses' }) });
    await statusSelect.selectOption('cancelled');
    await expect(page.locator('tr', { hasText: CANCEL_TITLE })).toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('tr', { hasText: CONTROL_TITLE })).toHaveCount(0);
    // No Cancel action on an already-cancelled job.
    await expect(page.locator('tr', { hasText: CANCEL_TITLE }).getByRole('button', { name: 'Cancel job' })).toHaveCount(0);

    // Public board: control renders first, then the cancelled title is gone.
    await pubPage.reload({ waitUntil: 'load' });
    await expect(pubPage.getByText(CONTROL_TITLE)).toBeVisible({ timeout: 8000 });
    await expect(pubPage.getByText(CANCEL_TITLE)).toHaveCount(0);
    await pub.close();
  });
});

// ─── JA-4: the last two statuses (HF7) ───────────────────────────────────
test.describe('JA-4 Pending and Internal', () => {
  const PENDING_JOB_ID = 'JOB-FLOW-HF7-PENDING';
  const PENDING_TITLE = 'Flow Suite Live Role To Edit (JA-4 Pending)';
  const INTERNAL_JOB_ID = 'JOB-FLOW-HF7-INTERNAL';
  const INTERNAL_TITLE = 'Flow Suite Internal Role (JA-4 Internal)';
  const CONTROL_JOB_ID = 'JOB-FLOW-HF7-EXTERNAL-CONTROL';
  const CONTROL_TITLE = 'Flow Suite External Control Role (JA-4 Internal)';
  const TEAM = [{ id: 'flow-suite', name: 'Flow Suite', email: 'flow-suite@test.autumhire.local', role: 'recruiter' }];

  test.beforeEach(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    // Reset every run: the Pending test changes this job's status.
    await setDoc(doc(db, 'Jobs', PENDING_JOB_ID), baseJob({
      referenceNumber: PENDING_JOB_ID, title: PENDING_TITLE, status: 'Active',
      isConfidential: false, showOnCareerSite: true, postedAt: Timestamp.now(),
      hiringTeam: TEAM, coordinatorId: 'flow-suite',
    }));
    await setDoc(doc(db, 'Jobs', INTERNAL_JOB_ID), baseJob({
      referenceNumber: INTERNAL_JOB_ID, title: INTERNAL_TITLE, status: 'Active', advertType: 'internal',
      isConfidential: false, showOnCareerSite: true, postedAt: Timestamp.now(),
    }));
    await setDoc(doc(db, 'Jobs', CONTROL_JOB_ID), baseJob({
      referenceNumber: CONTROL_JOB_ID, title: CONTROL_TITLE, status: 'Active', advertType: 'external',
      isConfidential: false, showOnCareerSite: true, postedAt: Timestamp.now(),
    }));
  });

  test('JA-4: editing a live job puts it in Pending', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${PENDING_JOB_ID}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: 'Edit Job' })).toBeVisible({ timeout: 8000 });
    const statusSelect = page.locator('select').filter({ has: page.locator('option[value="Closed"]') });
    // Positive control: the edit form loaded the live job.
    await expect(statusSelect).toHaveValue('Active', { timeout: 8000 });
    await statusSelect.selectOption('Pending');

    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: /Next Step|Review & Publish/ }).first().click();
    await page.getByRole('button', { name: /Save Changes/ }).first().click();
    await expect(page.getByText('Job updated successfully!')).toBeVisible({ timeout: 8000 });

    const { db } = emulatorApp();
    const data = (await getDoc(doc(db, 'Jobs', PENDING_JOB_ID))).data()!;
    expect(data.status).toBe('Pending');
    expect(data.title).toBe(PENDING_TITLE);
  });

  test('JA-4: an internal advert is visible to staff and absent from the public board', async ({ browser }) => {
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    await publicPage.goto(`${BASE_URL}/jobs`, { waitUntil: 'load' });
    // Positive control: the external job proves the board's fetch resolved.
    await expect(publicPage.getByText(CONTROL_TITLE)).toBeVisible({ timeout: 8000 });
    await expect(publicPage.getByText(INTERNAL_TITLE)).toHaveCount(0);
    await publicContext.close();

    const staffContext = await browser.newContext();
    const staffPage = await staffContext.newPage();
    await loginAs(staffPage, 'recruiter');
    await staffPage.goto(`${BASE_URL}/recruiter/adverts`, { waitUntil: 'load' });
    await expect(staffPage.getByText(INTERNAL_TITLE)).toBeVisible({ timeout: 8000 });
    await staffContext.close();
  });
});
