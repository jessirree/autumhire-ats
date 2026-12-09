// Flow suite — Wave I batch I1 client change requests that have no
// docs/requirements-source.md row (C-numbered, see docs/wave-i-brief.md §0).
// Titles carry the client request id ("C7: ..."), which jsonl-reporter.ts's
// /^[A-Z]+-\d+:/ deliberately does not match — these are regression
// coverage for client requests, not traceability rows.
// Runnable alone: `npx playwright test tests/flows/client-changes-i1.spec.ts`.
import { test, expect } from '@playwright/test';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { BASE_URL, emulatorApp, loginAs, signInAs } from './helpers';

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
  await setDoc(doc(db, 'Applications', appId), {
    jobId, jobTitle, department: 'QA', candidateId, candidateName,
    email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
    answers: [], prescreenScore: 0, status, consentGiven: true,
    statusHistory: [{ status, byId: candidateId, byName: candidateName, at: Timestamp.now() }],
    appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    ...extra,
  });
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
    const apply = page.getByRole('button', { name: 'Apply Action' });
    // No silent no-op: Apply is disabled until an action is chosen.
    await expect(apply).toBeDisabled();
    await page.getByRole('combobox').filter({ hasText: 'Bulk Actions' }).selectOption('Move to Longlist');
    await expect(apply).toBeEnabled();
    // A double-click must still produce exactly one history entry each.
    await apply.dblclick();
    await expect(page.getByText('3 candidate(s) moved to Longlisted.')).toBeVisible({ timeout: 8000 });

    await signInAs('admin');
    const { db } = emulatorApp();
    for (const [appId] of APPS) {
      const data = (await getDoc(doc(db, 'Applications', appId))).data()!;
      expect(data.status, appId).toBe('longlisted');
      expect(data.statusHistory, appId).toHaveLength(2);
      expect(data.statusHistory[1].status, appId).toBe('longlisted');
    }
  });
});

// ─── C5: candidate name links to the candidate ──────────────────────────
test.describe('C5 candidate name links', () => {
  const JOB_ID = 'JOB-FLOW-I1-LINK';
  const JOB_TITLE = 'Flow Suite I1 Name Link Role';
  const A = { id: 'APP-FLOW-I1-LINK-A', cand: 'flow-i1-link-a', name: 'Flow Suite I1 Link Alpha' };
  const B = { id: 'APP-FLOW-I1-LINK-B', cand: 'flow-i1-link-b', name: 'Flow Suite I1 Link Bravo' };

  test.beforeAll(async () => {
    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), baseJob(JOB_ID, JOB_TITLE));
    // longlisted so both also appear on the hiring manager's Shortlisting page.
    for (const x of [A, B]) await seedApplication(x.id, JOB_ID, JOB_TITLE, x.cand, x.name, 'longlisted');
  });

  test('C5: clicking a candidate name opens that candidate (applications and shortlisting)', async ({ page, browser }) => {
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

    const hmCtx = await browser.newContext();
    const hm = await hmCtx.newPage();
    await loginAs(hm, 'hm');
    await hm.goto(`${BASE_URL}/hiring/shortlisting`, { waitUntil: 'load' });
    await expect(hm.getByRole('link', { name: B.name, exact: true })).toBeVisible({ timeout: 8000 });
    await hm.getByRole('link', { name: A.name, exact: true }).click();
    await expect(hm).toHaveURL(new RegExp(`/hiring/candidate-detail/${A.id}$`));
    await expect(hm.getByRole('heading', { level: 1, name: A.name })).toBeVisible({ timeout: 8000 });
    await hmCtx.close();
  });
});
