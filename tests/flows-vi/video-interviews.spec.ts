// Video interviews Waves 3+4: the candidate flow and the staff review screens,
// through the real UI against the emulator (Firestore, Auth, Functions) and,
// for the one recording test, the real dev bucket (autumhire-v1-dev).
//
// Run: pnpm test:flows:vi (playwright.vi.config.ts). The pages are mounted
// by test-only routes in App.tsx (import.meta.env.MODE === 'test') until
// Wave 5 registers the real ones; the URLs are the final ones.
//
// Fixed seed ids (VI-FLOW-UI-*, JOB-FLOW-VI, APP-FLOW-VI-*), rewritten in
// beforeAll, so the file passes twice on one emulator. Seeds follow the SEC-3
// rules: the job's hiringTeamIds holds panel1 (in scope) and not panel2 (out
// of scope); VideoInterviews are written with the rules disabled because no
// client may write them (M44), exactly as only the functions do in production.
// Every negative assertion has a positive control before it.
import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import { callFunction, CREDS, signInAs, TEST_PASSWORD, writeWithoutRules } from '../flows/helpers';

const BASE = 'http://localhost:5173';
const HAS_R2 = existsSync(path.resolve('functions/.secret.local'));
const DAY = 24 * 3600 * 1000;

const JOB_ID = 'JOB-FLOW-VI';
const JOB_TITLE = 'Flow Suite VI Field Coordinator';
const APP_ID = 'APP-FLOW-VI-1';
const CAND_NAME = 'Asha Wanjiru';
const GENDER = 'Female';
const NATIONALITY = 'Kenyan';

const SUBMITTED_ID = 'VI-FLOW-UI-SUBMITTED';
const OPEN_ID = 'VI-FLOW-UI-OPEN';
const RECORD_ID = 'VI-FLOW-UI-RECORD';

const Q1_TEXT = 'Flow suite question one: describe a field survey you planned.';
const Q2_TEXT = 'Flow suite question two: how do you check data quality?';

interface Uids { recruiter: string; panel1: string; panel2: string; c1: string }
let uids: Uids;

/** helpers.ts loginAs, against this suite's server (:5173, the test-mode build). */
async function loginAs(page: Page, role: keyof typeof CREDS) {
  await page.goto(`${BASE}/login`, { waitUntil: 'load' });
  await page.fill('#email', CREDS[role]);
  await page.fill('#password', TEST_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), { timeout: 8000 });
  await page.waitForTimeout(500);
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const mint = () => crypto.randomBytes(32).toString('base64url');

function snapshot(thinkSeconds: number) {
  return [
    { id: 'q1', order: 1, text: Q1_TEXT, guidance: 'Take your time.', thinkSeconds, maxSeconds: 30, attemptsAllowed: 1 },
    { id: 'q2', order: 2, text: Q2_TEXT, guidance: '', thinkSeconds, maxSeconds: 30, attemptsAllowed: 1 },
  ];
}

function invite(id: string, over: Record<string, unknown>) {
  return {
    applicationId: APP_ID,
    candidateId: uids.c1,
    candidateName: CAND_NAME,
    candidateEmail: 'candidate1@test.autumhire.local',
    jobId: JOB_ID,
    jobTitle: JOB_TITLE,
    kitId: 'VI-FLOW-UI-KIT',
    kitSnapshot: snapshot(20),
    practiceEnabled: false,
    allowAudioOnly: true,
    tokenHash: sha(`unused-${id}`),
    status: 'invited',
    extendedTime: false,
    answers: [],
    attempts: [],
    rateWindow: null,
    invitedAt: Timestamp.now(),
    openedAt: null,
    submittedAt: null,
    expiresAt: Timestamp.fromMillis(Date.now() + 7 * DAY),
    remindersSent: 0,
    resendsUsed: 0,
    cancelledAt: null,
    cancelledBy: null,
    linkedInterviewId: null,
    createdBy: { id: uids.recruiter, name: 'Test Recruiter' },
    updatedAt: Timestamp.now(),
    ...over,
  };
}

function answer(questionId: string, durationSec: number) {
  return {
    questionId, attempt: 1, objectKey: `vi/${SUBMITTED_ID}/${questionId}/a1.webm`, mimeType: 'video/webm',
    durationSec, sizeBytes: 1000, audioOnly: false, lowBandwidth: false,
    startedAt: Timestamp.now(), submittedAt: Timestamp.now(), blurEvents: questionId === 'q1' ? 1 : 0,
    uploadRetries: 0, transcript: null,
  };
}

async function readWithoutRules<T>(read: (db: Firestore) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await writeWithoutRules(async (db) => {
    out = await read(db);
  });
  return out as T;
}

/** Seeds an open invite with a fresh token and returns the raw token (test-only; never stored). */
async function seedOpenInvite(id: string, thinkSeconds: number): Promise<string> {
  const token = mint();
  await writeWithoutRules(async (db) => {
    await setDoc(doc(db, 'VideoInterviews', id), invite(id, { tokenHash: sha(token), kitSnapshot: snapshot(thinkSeconds) }));
    await setDoc(doc(db, 'VideoInterviews', id, 'staff', 'review'), { rubrics: { q1: 'Look for a plan.', q2: '' }, scores: [] });
  });
  return token;
}

test.beforeAll(async () => {
  uids = {
    recruiter: (await signInAs('recruiter')).uid,
    panel1: (await signInAs('panel1')).uid,
    panel2: (await signInAs('panel2')).uid,
    c1: (await signInAs('candidate1')).uid,
  };
  await writeWithoutRules(async (db) => {
    await setDoc(doc(db, 'Jobs', JOB_ID), {
      referenceNumber: JOB_ID, title: JOB_TITLE, department: 'QA', location: 'Remote', jobType: 'Full-time',
      remoteType: 'Remote', description: '<p>Seeded by tests/flows-vi. Safe to delete.</p>',
      status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: false,
      isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
      questions: [], closingDate: '2099-12-31',
      hiringTeam: [{ id: uids.panel1, name: 'Panel Member One', email: 'panel1@test.autumhire.local', role: 'hiring-manager' }],
      hiringTeamIds: [uids.panel1],
      createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'Applications', APP_ID), {
      jobId: JOB_ID, jobTitle: JOB_TITLE, department: 'QA', candidateId: uids.c1, candidateName: CAND_NAME,
      email: 'candidate1@test.autumhire.local', isInternal: false, workedHereBefore: false,
      answers: [], prescreenScore: 0, status: 'shortlisted', consentGiven: true, archived: false,
      dateOfBirth: '1995-04-12', gender: GENDER, nationality: NATIONALITY,
      statusHistory: [{ status: 'shortlisted', byId: uids.recruiter, byName: 'Test Recruiter', at: Timestamp.now() }],
      appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    // A submitted interview with its linked Interviews doc (DM-5), as viFinalizeAnswer leaves them.
    await setDoc(doc(db, 'VideoInterviews', SUBMITTED_ID), invite(SUBMITTED_ID, {
      status: 'submitted', submittedAt: Timestamp.now(), openedAt: Timestamp.now(),
      answers: [answer('q1', 42), answer('q2', 25)], linkedInterviewId: SUBMITTED_ID,
    }));
    await setDoc(doc(db, 'VideoInterviews', SUBMITTED_ID, 'staff', 'review'), {
      rubrics: { q1: 'Look for a plan with dates and owners.', q2: 'Look for concrete checks.' }, scores: [],
    });
    await setDoc(doc(db, 'Interviews', SUBMITTED_ID), {
      applicationId: APP_ID, jobId: JOB_ID, jobTitle: JOB_TITLE, candidateId: uids.c1, candidateName: CAND_NAME,
      candidateEmail: 'candidate1@test.autumhire.local', mode: 'async-video', videoInterviewId: SUBMITTED_ID,
      status: 'completed', scheduledAt: new Date().toISOString(), durationMinutes: 2, candidateResponse: 'confirmed',
      scheduledById: uids.recruiter, scheduledByName: 'Test Recruiter',
      panel: [{ id: uids.recruiter, name: 'Test Recruiter' }], panelIds: [uids.recruiter],
      locationOrLink: '', candidateInstructions: '', declineReason: '', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'Interviews', SUBMITTED_ID, 'staff', 'details'), { questions: [Q1_TEXT, Q2_TEXT], updatedAt: Timestamp.now() });
    for (const s of (await getDocs(collection(db, 'Interviews', SUBMITTED_ID, 'scores'))).docs) await deleteDoc(s.ref);
  });
});

async function passDeviceCheck(page: Page) {
  await page.getByTestId('vi-begin').click();
  await expect(page.getByTestId('vi-screen-device-check')).toBeVisible();
  await page.getByTestId('vi-test-record').click();
  await expect(page.getByTestId('vi-test-playback')).toBeVisible({ timeout: 30_000 });
  const confirm = page.getByTestId('vi-confirm-av');
  await expect(page.getByTestId('vi-continue')).toBeDisabled(); // gated until confirmed (06 D)
  await confirm.click();
  await expect(page.getByTestId('vi-continue')).toBeEnabled();
  await page.getByTestId('vi-continue').click();
}

test.describe('VI-3: the public candidate flow at /vi/:token', () => {
  test('VI-3: /vi/:token renders signed out and never redirects to /login', async ({ page }) => {
    const token = await seedOpenInvite(OPEN_ID, 20);
    await page.goto(`${BASE}/vi/${token}`);
    // Positive control: the landing page rendered from viSession, with no user signed in.
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(JOB_TITLE).first()).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/vi/${token}`);
    await page.waitForTimeout(1500); // a late auth redirect would land here
    expect(new URL(page.url()).pathname).not.toMatch(/^\/login/);
    expect(new URL(page.url()).pathname).toBe(`/vi/${token}`);
    // N7: the referrer meta is set while the flow is mounted.
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  });

  test('VI-3: an invalid token shows the invalid-link screen', async ({ page }) => {
    // Positive control first: a valid token renders the landing page, so the page and the endpoint work.
    const token = await seedOpenInvite(OPEN_ID, 20);
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });

    await page.goto(`${BASE}/vi/${mint()}`);
    await expect(page.getByTestId('vi-screen-invalid')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('vi-screen-landing')).toHaveCount(0);
    expect(new URL(page.url()).pathname).not.toMatch(/^\/login/);
  });

  test("VI-3: a question's text is not in the DOM before its think timer starts", async ({ page }) => {
    const token = await seedOpenInvite(OPEN_ID, 20);
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });
    await passDeviceCheck(page);
    await expect(page.getByTestId('vi-screen-runner')).toBeVisible({ timeout: 20_000 });
    // Positive control: the runner has rendered question 1's frame (counter and the reveal button).
    await expect(page.getByTestId('vi-question-counter')).toContainText('1');
    await expect(page.getByTestId('vi-show-question')).toBeVisible({ timeout: 20_000 });
    // Not yet revealed: neither question's text is anywhere in the DOM.
    await expect(page.getByTestId('vi-question-text')).toHaveCount(0);
    const html = await page.content();
    expect(html).not.toContain(Q1_TEXT);
    expect(html).not.toContain(Q2_TEXT);

    await page.getByTestId('vi-show-question').click();
    await expect(page.getByTestId('vi-question-text')).toHaveText(Q1_TEXT);
    await expect(page.getByTestId('vi-timer')).toBeVisible();
    // Only the current question: question 2's text is still absent.
    expect(await page.content()).not.toContain(Q2_TEXT);
  });

  test('VI-3: a candidate records and submits a 2-question interview against autumhire-v1-dev', async ({ page }) => {
    test.skip(!HAS_R2, 'functions/.secret.local is missing, so the emulator has no R2 keys; the real-bucket recording test is skipped.');
    const token = await seedOpenInvite(RECORD_ID, 0);
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });
    await passDeviceCheck(page);
    await expect(page.getByTestId('vi-screen-runner')).toBeVisible({ timeout: 20_000 });

    for (const [n, text] of [[1, Q1_TEXT], [2, Q2_TEXT]] as const) {
      await expect(page.getByTestId('vi-question-counter')).toContainText(String(n));
      await expect(page.getByTestId('vi-show-question')).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('vi-show-question').click();
      await expect(page.getByTestId('vi-question-text')).toHaveText(text);
      await expect(page.getByTestId('vi-stop')).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(3000);
      await page.getByTestId('vi-stop').click();
    }
    await expect(page.getByTestId('vi-screen-complete')).toBeVisible({ timeout: 90_000 });

    const stored = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', RECORD_ID))).data());
    expect(stored?.status).toBe('submitted');
    const answers = (stored?.answers ?? []) as { questionId: string; etag?: string; sizeBytes: number; durationSec: number }[];
    expect(answers.map((a) => a.questionId).sort()).toEqual(['q1', 'q2']);
    for (const a of answers) {
      expect(a.sizeBytes).toBeGreaterThan(0);
      expect(a.durationSec).toBeGreaterThan(1);
      expect(typeof a.etag).toBe('string'); // VI3.0
    }
    // Re-opening the submitted link shows the completion screen, not a dead end (06 D).
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-complete')).toBeVisible({ timeout: 20_000 });
  });
});

test.describe('Staff review screens', () => {
  test('INT-3: a recruiter scores a submitted video interview and the linked Interview gets the score', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/${SUBMITTED_ID}`);
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(CAND_NAME, { timeout: 20_000 });

    // Question 1 scores 4, question 2 scores 5 (auto-advance moves to question 2 after the first score).
    await page.getByTestId('vi-score-4').click();
    await expect(page.getByTestId('vi-score-4')).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 });
    await page.getByTestId('vi-score-5').click();
    await page.getByTestId('vi-rec-recommended').click();
    await expect(page.getByTestId('vi-submit-scorecard')).toBeEnabled();
    await page.getByTestId('vi-submit-scorecard').click();
    // After submitting, the panel's scores appear (panel isolation lifts for this reviewer).
    await expect(page.getByTestId('vi-panel-scores')).toBeVisible({ timeout: 30_000 });

    const { score, linked } = await readWithoutRules(async (db) => {
      const s = (await getDoc(doc(db, 'Interviews', SUBMITTED_ID, 'scores', uids.recruiter))).data();
      const iv = (await getDoc(doc(db, 'Interviews', SUBMITTED_ID))).data();
      return { score: s, linked: iv };
    });
    // Mean of 4 and 5 is 4.5; x 20 = 90 on the 0-100 scale.
    expect(score).toMatchObject({ panelistId: uids.recruiter, score: 90 });
    expect((linked?.panelIds as string[]) ?? []).toContain(uids.recruiter);
    const review = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', SUBMITTED_ID, 'staff', 'review'))).data());
    const mine = ((review?.scores ?? []) as { panelistId: string; submitted: boolean; recommendation: string; perQuestion: { score: number }[] }[])
      .find((e) => e.panelistId === uids.recruiter);
    expect(mine).toMatchObject({ submitted: true, recommendation: 'recommended' });
    expect(mine?.perQuestion.map((p) => p.score)).toEqual([4, 5]);
  });

  test('SEC-3: an out-of-scope HM cannot open the review page or get a playback URL', async ({ page, browser }) => {
    // Positive control: panel1 is on the job's hiring team and sees the review page.
    await loginAs(page, 'panel1');
    await page.goto(`${BASE}/hiring/video-interviews/${SUBMITTED_ID}`);
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(CAND_NAME, { timeout: 20_000 });
    await signInAs('panel1');
    if (HAS_R2) {
      const ok = await callFunction<{ interviewId: string; questionId: string }, { url: string }>('viPlaybackUrl', { interviewId: SUBMITTED_ID, questionId: 'q1' });
      expect(ok.url).toMatch(/^https:\/\//);
    }

    // panel2 is not on the team: a separate browser context, so nothing of panel1's session carries over.
    const other = await browser.newContext();
    const page2 = await other.newPage();
    await loginAs(page2, 'panel2');
    await page2.goto(`${BASE}/hiring/video-interviews/${SUBMITTED_ID}`);
    await expect(page2.getByTestId('vi-review-denied')).toBeVisible({ timeout: 20_000 });
    await expect(page2.getByTestId('vi-candidate-name')).toHaveCount(0);
    expect(await page2.content()).not.toContain(CAND_NAME);
    await other.close();

    await signInAs('panel2');
    const refused = await callFunction('viPlaybackUrl', { interviewId: SUBMITTED_ID, questionId: 'q1' }).then(
      () => 'issued',
      (err: { code?: string }) => err.code
    );
    expect(refused).toBe('functions/permission-denied');
  });

  test('VI-4: blind mode hides name, gender and nationality', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/${SUBMITTED_ID}`);
    // Positive control: with blind mode off the page shows all three.
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(CAND_NAME, { timeout: 20_000 });
    await expect(page.getByTestId('vi-candidate-gender')).toContainText(GENDER);
    await expect(page.getByTestId('vi-candidate-nationality')).toContainText(NATIONALITY);

    await page.getByTestId('vi-blind-toggle').click();
    await expect(page.getByTestId('vi-blind-banner')).toBeVisible();
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(/^Candidate #/);
    await expect(page.getByTestId('vi-candidate-gender')).toHaveCount(0);
    await expect(page.getByTestId('vi-candidate-nationality')).toHaveCount(0);
    const text = await page.locator('body').innerText();
    expect(text).not.toContain(CAND_NAME);
    expect(text).not.toContain(GENDER);
    expect(text).not.toContain(NATIONALITY);
    expect(await page.title()).not.toContain(CAND_NAME);
  });
});
