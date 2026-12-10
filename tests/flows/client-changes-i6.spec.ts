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
