// Flow suite — I6 follow-up: making the I6.0 placeholder ("panel members and
// offer approvers join the hiring team") safe. F1: a job save never drops
// anyone from the hiring team; removing is its own explicit, audited action.
// Fixed ids (JOB-FLOW-I6F-*, APP-FLOW-I6F-*); each test reseeds its own job,
// so the file passes twice on one emulator.
// Runnable alone: `npx playwright test tests/flows/client-changes-i6f.spec.ts`.
import { test, expect, type Page } from '@playwright/test';
import {
  arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, Timestamp, updateDoc, where,
} from 'firebase/firestore';
import { BASE_URL, CREDS, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

function baseJob(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/client-changes-i6f.spec.ts. Safe to delete.</p>',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], hiringTeamIds: [], closingDate: '2099-12-31', grade: '5a',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    ...overrides,
  };
}

async function uidOf(role: keyof typeof CREDS): Promise<string> {
  return (await signInAs(role)).uid;
}

async function adminRead(path: string, id: string) {
  await signInAs('admin');
  return (await getDoc(doc(emulatorApp().db, path, id))).data();
}

async function auditDetails(jobId: string, since: number): Promise<string[]> {
  await signInAs('admin');
  return (await getDocs(query(collection(emulatorApp().db, 'AuditLog'), where('entityId', '==', jobId)))).docs
    .map((d) => d.data())
    .filter((a) => (a.at?.toMillis?.() ?? 0) >= since - 2000)
    .map((a) => String(a.detail));
}

const member = (id: string, name: string, email: string) => ({ id, name, email, role: 'hiring-manager' });
// The in-page button, not the header's (a toast can sit over the header).
const nextStep = (page: Page) => page.getByRole('button', { name: /Next Step|Review & Publish/ }).last();

async function publishEdit(page: Page) {
  for (let i = 0; i < 4; i++) await nextStep(page).click();
  await page.getByRole('button', { name: 'Save Changes' }).last().click();
  await expect(page.getByText('Job updated successfully!')).toBeVisible({ timeout: 10000 });
}

test.describe('I6 follow-up F1: a job save never drops anyone from the hiring team', () => {
  let panel1 = '';
  let panel2 = '';

  test.beforeAll(async () => {
    panel1 = await uidOf('panel1');
    panel2 = await uidOf('panel2');
  });

  test('SEC-3: a stale job edit keeps a panel member on the hiring team', async ({ page, browser }) => {
    test.setTimeout(90_000);
    const JOB_ID = 'JOB-FLOW-I6F-STALE';
    const TITLE = 'Flow Suite I6F Stale Edit Role';
    const APP_ID = 'APP-FLOW-I6F-STALE';
    const NAME = 'Flow Suite I6F Stale Candidate';
    const started = Date.now();
    const p1 = member(panel1, 'Panel Member One', CREDS.panel1);
    const p2 = member(panel2, 'Panel Member Two', CREDS.panel2);
    await writeWithoutRules(async (rdb) => {
      await setDoc(doc(rdb, 'Jobs', JOB_ID), baseJob(JOB_ID, TITLE, { hiringTeam: [p1], hiringTeamIds: [panel1], coordinatorId: panel1 }));
      await setDoc(doc(rdb, 'Applications', APP_ID), {
        jobId: JOB_ID, jobTitle: TITLE, department: 'QA', candidateId: 'flow-i6f-cand', candidateName: NAME,
        email: 'flow-i6f-cand@test.autumhire.local', isInternal: false, workedHereBefore: false,
        answers: [], prescreenScore: 0, status: 'interview', consentGiven: true, archived: false,
        statusHistory: [], appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });

    // The recruiter opens the edit form; it is saved as a sessionStorage draft.
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator(`input[value="${TITLE}"]`).first()).toBeVisible({ timeout: 8000 });
    await expect.poll(() => page.evaluate((k) => sessionStorage.getItem(k), `createJob:${JOB_ID}`), { timeout: 5000 }).toContain('teamBaselineIds');

    // Meanwhile Panel Member Two joins through a panel (ensureOnHiringTeam's write, M12h).
    await signInAs('recruiter');
    await updateDoc(doc(emulatorApp().db, 'Jobs', JOB_ID), { hiringTeam: arrayUnion(p2), hiringTeamIds: arrayUnion(panel2) });

    // The recruiter reloads: the stale draft is restored (no Panel Member Two), and published.
    await page.reload({ waitUntil: 'load' });
    await expect(page.locator(`input[value="${TITLE}"]`).first()).toBeVisible({ timeout: 8000 });
    await publishEdit(page);

    const job = await adminRead('Jobs', JOB_ID);
    expect(job?.hiringTeamIds).toEqual([panel1, panel2]);
    expect((job?.hiringTeam as { id: string }[]).map((m) => m.id)).toEqual([panel1, panel2]);
    await expect.poll(() => auditDetails(JOB_ID, started), { timeout: 8000 })
      .toContainEqual(expect.stringContaining('kept on the hiring team (not in this form): Panel Member Two'));

    // And Panel Member Two can still open the candidate.
    const hmCtx = await browser.newContext();
    const hm = await hmCtx.newPage();
    await loginAs(hm, 'panel2');
    await hm.goto(`${BASE_URL}/hiring/candidate-detail/${APP_ID}`, { waitUntil: 'load' });
    await expect(hm.getByRole('heading', { level: 1, name: NAME })).toBeVisible({ timeout: 8000 });
    await hmCtx.close();
  });

  test('SEC-3: removing someone from the hiring team is explicit and audited, and a stale form does not put them back', async ({ page, browser }) => {
    test.setTimeout(90_000);
    const JOB_ID = 'JOB-FLOW-I6F-REMOVE';
    const TITLE = 'Flow Suite I6F Remove Role';
    const started = Date.now();
    await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Jobs', JOB_ID), baseJob(JOB_ID, TITLE, {
      hiringTeam: [member(panel1, 'Panel Member One', CREDS.panel1), member(panel2, 'Panel Member Two', CREDS.panel2)],
      hiringTeamIds: [panel1, panel2], coordinatorId: panel1,
    })));

    // Recruiter A opens the edit form (it will go stale).
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator(`input[value="${TITLE}"]`).first()).toBeVisible({ timeout: 8000 });

    // Recruiter B removes Panel Member Two on the team step: at once, confirmed.
    const bCtx = await browser.newContext();
    const b = await bCtx.newPage();
    await loginAs(b, 'recruiter');
    await b.goto(`${BASE_URL}/recruiter/post-job?edit=${JOB_ID}&step=4`, { waitUntil: 'load' });
    await b.getByRole('button', { name: 'Remove Panel Member Two from the hiring team' }).click();
    await b.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await expect(b.getByText('Panel Member Two was removed from the hiring team.')).toBeVisible({ timeout: 8000 });
    await bCtx.close();
    await expect.poll(async () => (await adminRead('Jobs', JOB_ID))?.hiringTeamIds, { timeout: 8000 }).toEqual([panel1]);
    expect(await auditDetails(JOB_ID, started)).toContain('Removed Panel Member Two from the hiring team');

    // Recruiter A's stale form still lists Panel Member Two; publishing does not put them back.
    await publishEdit(page);
    const job = await adminRead('Jobs', JOB_ID);
    expect(job?.hiringTeamIds).toEqual([panel1]);
    expect((job?.hiringTeam as { id: string }[]).map((m) => m.id)).toEqual([panel1]);
  });
});

// ─── F2: the offer-response notice goes to the right hiring manager ──────
test.describe('I6 follow-up F2: offer-response notice recipient', () => {
  test("OFF-2: a candidate's answer is sent to the offer's approver, not a panel member first on the team", async ({ page }) => {
    const JOB_ID = 'JOB-FLOW-I6F-OFFER';
    const TITLE = 'Flow Suite I6F Offer Role';
    const APP_ID = 'APP-FLOW-I6F-OFFER';
    const OFFER_ID = 'OFFER-FLOW-I6F';
    const panel1 = await uidOf('panel1');
    const panel2 = await uidOf('panel2');
    const cand = await uidOf('candidate3');
    await writeWithoutRules(async (rdb) => {
      // Panel Member One joined through a panel (first on the team); Panel Member Two approved the offer.
      await setDoc(doc(rdb, 'Jobs', JOB_ID), baseJob(JOB_ID, TITLE, {
        hiringTeam: [member(panel1, 'Panel Member One', CREDS.panel1), member(panel2, 'Panel Member Two', CREDS.panel2)],
        hiringTeamIds: [panel1, panel2],
      }));
      await setDoc(doc(rdb, 'Applications', APP_ID), {
        jobId: JOB_ID, jobTitle: TITLE, department: 'QA', candidateId: cand, candidateName: 'Flow Suite I6F Offer Candidate',
        email: CREDS.candidate3, isInternal: false, workedHereBefore: false, answers: [], prescreenScore: 0,
        status: 'shortlisted', statusHistory: [], consentGiven: true, appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      await setDoc(doc(rdb, 'Offers', OFFER_ID), {
        applicationId: APP_ID, jobId: JOB_ID, jobTitle: TITLE, candidateId: cand, candidateName: 'Flow Suite I6F Offer Candidate',
        candidateEmail: CREDS.candidate3, status: 'sent', approverId: panel2, approverName: 'Panel Member Two',
        createdById: 'flow-i6f-recruiter', createdByName: 'Flow Suite', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      await deleteDoc(doc(rdb, 'Notifications', `offer-response-${OFFER_ID}`));
    });

    await loginAs(page, 'candidate3');
    await page.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
    const card = page.locator('div', { has: page.getByRole('heading', { name: `You have an offer for ${TITLE}!` }) }).last();
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: 'Accept Offer' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm' }).click();

    // notifyOfferResponse (Functions emulator) writes offer-response-{offerId}.
    await expect.poll(async () => (await adminRead('Notifications', `offer-response-${OFFER_ID}`))?.userId, { timeout: 20000 }).toBe(panel2);
  });
});
