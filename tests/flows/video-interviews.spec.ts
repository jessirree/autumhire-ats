// Video interviews Waves 3+4: the candidate flow and the staff review screens,
// through the real UI against the emulator (Firestore, Auth, Functions) and,
// for the one recording test, the real dev bucket (autumhire-v1-dev).
//
// Run: pnpm test:flows:vi (the "video" project of playwright.config.ts, which
// adds Chromium's fake camera and mic), or with the rest via pnpm test:flows.
// Wave 5 (2026-12-11): the real routes in the production build on :4173; the
// test-only routes and tests/flows-vi are gone.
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
import { callFunction, CREDS, signInAs, TEST_PASSWORD, writeWithoutRules } from './helpers';

const BASE = 'http://localhost:4173';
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
const PARTIAL_ID = 'VI-FLOW-UI-PARTIAL';
const SKIP_ID = 'VI-FLOW-UI-SKIP';
// Wave 6 seeds.
const FOCUS_ID = 'VI-FLOW-UI-FOCUS';
// Wave 5 seeds.
const DASH_ID = 'VI-FLOW-UI-DASH';
const RESULT_ID = 'VI-FLOW-UI-RESULT';
const RESULT_CAND = 'Baraka Resultson';

const Q1_TEXT = 'Flow suite question one: describe a field survey you planned.';
const Q2_TEXT = 'Flow suite question two: how do you check data quality?';

interface Uids { recruiter: string; panel1: string; panel2: string; c1: string }
let uids: Uids;

/** helpers.ts loginAs, against the suite's preview server (:4173). */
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

/**
 * The Functions emulator loads the code on the first request, which can take
 * longer than a test's wait for the landing page. Any answer (a 401 for this
 * made-up token) means viSession is loaded.
 */
async function warmTokenEndpoint() {
  const url = 'http://127.0.0.1:5001/autumhire2-4a087/us-central1/viSession';
  for (let i = 0; i < 12; i++) {
    try {
      const res = await fetch(url, { headers: { Authorization: 'Bearer warm-up-not-a-token' }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 401) return;
    } catch {
      // not loaded yet; try again
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await warmTokenEndpoint();
  uids = {
    recruiter: (await signInAs('recruiter')).uid,
    panel1: (await signInAs('panel1')).uid,
    panel2: (await signInAs('panel2')).uid,
    c1: (await signInAs('candidate1')).uid,
  };
  await writeWithoutRules(async (db) => {
    await setDoc(doc(db, 'Jobs', JOB_ID), {
      referenceNumber: JOB_ID, title: JOB_TITLE, department: 'QA', location: 'Remote', jobType: 'Full-time',
      remoteType: 'Remote', description: '<p>Seeded by tests/flows/video-interviews.spec.ts. Safe to delete.</p>',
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

    // AC-19: a partial interview, as viSkipQuestion leaves it: q1 answered, q2 marked not answered, submitted.
    await setDoc(doc(db, 'VideoInterviews', PARTIAL_ID), invite(PARTIAL_ID, {
      status: 'submitted', submittedAt: Timestamp.now(), openedAt: Timestamp.now(),
      answers: [answer('q1', 31)], notAnsweredQuestionIds: ['q2'], linkedInterviewId: PARTIAL_ID,
    }));
    await setDoc(doc(db, 'VideoInterviews', PARTIAL_ID, 'staff', 'review'), {
      rubrics: { q1: 'Look for a plan with dates and owners.', q2: 'Look for concrete checks.' }, scores: [],
    });
    await setDoc(doc(db, 'Interviews', PARTIAL_ID), {
      applicationId: APP_ID, jobId: JOB_ID, jobTitle: JOB_TITLE, candidateId: uids.c1, candidateName: CAND_NAME,
      candidateEmail: 'candidate1@test.autumhire.local', mode: 'async-video', videoInterviewId: PARTIAL_ID,
      status: 'completed', scheduledAt: new Date().toISOString(), durationMinutes: 1, candidateResponse: 'confirmed',
      scheduledById: uids.recruiter, scheduledByName: 'Test Recruiter',
      panel: [{ id: uids.recruiter, name: 'Test Recruiter' }], panelIds: [uids.recruiter],
      locationOrLink: '', candidateInstructions: '', declineReason: '', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    for (const s of (await getDocs(collection(db, 'Interviews', PARTIAL_ID, 'scores'))).docs) await deleteDoc(s.ref);

    // Wave 5. VI5.4: an open invite for candidate1's dashboard, one resend already used.
    await setDoc(doc(db, 'VideoInterviews', DASH_ID), invite(DASH_ID, {
      status: 'opened', openedAt: Timestamp.now(), resendsUsed: 1, expiresAt: Timestamp.fromMillis(Date.now() + 3 * DAY + 3600_000),
    }));
    await setDoc(doc(db, 'VideoInterviews', DASH_ID, 'staff', 'review'), { rubrics: { q1: '', q2: '' }, scores: [] });
    // VI5.5: a completed recorded interview whose panel is the recruiter and panel1 (panel1 joined by scoring), no result yet.
    await setDoc(doc(db, 'Interviews', RESULT_ID), {
      applicationId: APP_ID, jobId: JOB_ID, jobTitle: JOB_TITLE, candidateId: uids.c1, candidateName: RESULT_CAND,
      candidateEmail: 'candidate1@test.autumhire.local', mode: 'async-video', videoInterviewId: RESULT_ID,
      status: 'completed', scheduledAt: new Date().toISOString(), durationMinutes: 1, candidateResponse: 'confirmed',
      scheduledById: uids.recruiter, scheduledByName: 'Test Recruiter',
      panel: [{ id: uids.recruiter, name: 'Test Recruiter' }, { id: uids.panel1, name: 'Panel Member One' }],
      panelIds: [uids.recruiter, uids.panel1],
      locationOrLink: '', candidateInstructions: '', declineReason: '', createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'Interviews', RESULT_ID, 'staff', 'details'), { questions: [Q1_TEXT, Q2_TEXT], updatedAt: Timestamp.now() });
  });
});

/** Presses Tab until the focused element's text is `label` (at most 30 presses), so :focus-visible applies as for a keyboard user. */
async function tabTo(page: Page, label: string) {
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    const text = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText?.trim() ?? '');
    if (text === label) return;
  }
  throw new Error(`Tab never reached "${label}"`);
}

/**
 * Whether the focused element draws a focus ring a sighted keyboard user can
 * see: some box-shadow layer with a spread, a colour at 3:1 or more against
 * the element's background (WCAG 1.4.11), that is either inset, or whose outer edge stays inside every ancestor that clips
 * (overflow other than visible). A ring drawn outside an overflow-hidden
 * parent is painted and then cut away.
 */
async function focusRingVisible(page: Page): Promise<{ focused: string; visible: boolean }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const layers = getComputedStyle(el).boxShadow.split(/,(?![^(]*\))/).map((s) => s.trim());
    const rect = el.getBoundingClientRect();
    const clips: DOMRect[] = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') clips.push(p.getBoundingClientRect());
    }
    // WCAG 1.4.11: a focus indicator needs 3:1 against what it sits on: the element's own
    // background over its ancestors' backgrounds, down to the first opaque one. Computed
    // colours may be oklab()/color() (Tailwind v4's /80), so the browser does the maths:
    // each colour is painted onto a 1x1 canvas, outermost first, and the pixel read back.
    const ctx = document.createElement('canvas').getContext('2d')!;
    const pixel = (colors: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const c of colors) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); }
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const stack: string[] = [];
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      stack.unshift(bg);
      if (pixel([bg])[3] === 255) break;
    }
    const under = pixel(['#ffffff', ...stack]).slice(0, 3);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (ring: string) => {
      const [hi, lo] = [lum(pixel(['#ffffff', ...stack, ring]).slice(0, 3)), lum(under)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const visible = layers.some((layer) => {
      if (layer === 'none') return false;
      const color = /^[a-z-]+\([^)]*\)/i.exec(layer)?.[0] ?? '';
      if (color === '' || pixel([color])[3] === 0) return false;
      if (contrast(color) < 3) return false;
      const lengths = layer.replace(color, '').replace('inset', '').trim().split(/\s+/).map((n) => parseFloat(n));
      const spread = lengths[3] ?? 0;
      if (spread <= 0) return false;
      if (layer.includes('inset')) return true;
      return clips.every((c) =>
        rect.left - spread >= c.left - 0.5 && rect.top - spread >= c.top - 0.5 &&
        rect.right + spread <= c.right + 0.5 && rect.bottom + spread <= c.bottom + 0.5);
    });
    return { focused: el.innerText.trim(), visible };
  });
}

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

  test('VI-3 (06 D10, VER-2): the "Tap here to show your camera" overlay shows a keyboard focus ring that is not clipped', async ({ page }) => {
    // The overlay appears only when the browser refuses to play the live
    // preview (iOS Low Power Mode): refuse play() for a MediaStream source.
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        if (this.srcObject instanceof MediaStream) return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
        return play.call(this);
      };
    });
    const token = await seedOpenInvite(FOCUS_ID, 20);
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });

    await page.getByTestId('vi-begin').click();
    await expect(page.getByTestId('vi-screen-device-check')).toBeVisible();
    const overlay = page.getByRole('button', { name: 'Tap here to show your camera' });
    // Positive control: the overlay is there to focus.
    await expect(overlay).toBeVisible({ timeout: 20_000 });
    await tabTo(page, 'Tap here to show your camera');
    expect(await focusRingVisible(page)).toEqual({ focused: 'Tap here to show your camera', visible: true });

    // The same overlay in the question runner.
    await page.getByTestId('vi-test-record').click();
    await expect(page.getByTestId('vi-test-playback')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('vi-confirm-av').click();
    await page.getByTestId('vi-continue').click();
    await expect(page.getByTestId('vi-screen-runner')).toBeVisible({ timeout: 20_000 });
    await expect(overlay).toBeVisible({ timeout: 20_000 });
    await tabTo(page, 'Tap here to show your camera');
    expect(await focusRingVisible(page)).toEqual({ focused: 'Tap here to show your camera', visible: true });
  });

  test('VI-PARTIAL (AC-19): a candidate whose attempt on a question is used up presses Continue, and the interview is submitted as partial', async ({ page }) => {
    // q2 is already answered; q1's only attempt was issued and its upload retries are spent (no pending attempt).
    const token = mint();
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'VideoInterviews', SKIP_ID), invite(SKIP_ID, {
        tokenHash: sha(token), kitSnapshot: snapshot(0), status: 'in-progress', openedAt: Timestamp.now(),
        answers: [answer('q2', 20)],
        attempts: [
          { questionId: 'q1', attempt: 1, objectKey: `vi/${SKIP_ID}/q1/a1.webm`, mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
            multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.now(), uploadRetries: 2, finalized: false },
          { questionId: 'q2', attempt: 1, objectKey: `vi/${SKIP_ID}/q2/a1.webm`, mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
            multipart: false, uploadId: null, completeTokenHash: null, startedAt: Timestamp.now(), uploadRetries: 0, finalized: true },
        ],
      }));
      await setDoc(doc(db, 'VideoInterviews', SKIP_ID, 'staff', 'review'), { rubrics: { q1: '', q2: '' }, scores: [] });
    });
    await page.goto(`${BASE}/vi/${token}`);
    await expect(page.getByTestId('vi-screen-landing')).toBeVisible({ timeout: 20_000 });
    await passDeviceCheck(page);
    await expect(page.getByTestId('vi-screen-runner')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('vi-question-counter')).toContainText('1'); // q1 is the one left
    await expect(page.getByTestId('vi-screen-complete')).toHaveCount(0);
    const show = page.getByTestId('vi-show-question');
    if (await show.isVisible()) await show.click();
    await page.getByTestId('vi-next-question').click({ timeout: 20_000 });
    await expect(page.getByTestId('vi-screen-complete')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('vi-complete-partial')).toBeVisible();
    const d = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', SKIP_ID))).data());
    expect(d).toMatchObject({ status: 'submitted', notAnsweredQuestionIds: ['q1'], linkedInterviewId: SKIP_ID });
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
    expect(score).toMatchObject({ panelistId: uids.recruiter, score: 88 }); // [4, 5]: (4.5 - 1) / 4 x 100 = 87.5 (D-score)
    expect((linked?.panelIds as string[]) ?? []).toContain(uids.recruiter);
    const review = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', SUBMITTED_ID, 'staff', 'review'))).data());
    const mine = ((review?.scores ?? []) as { panelistId: string; submitted: boolean; recommendation: string; perQuestion: { score: number }[] }[])
      .find((e) => e.panelistId === uids.recruiter);
    expect(mine).toMatchObject({ submitted: true, recommendation: 'recommended' });
    expect(mine?.perQuestion.map((p) => p.score)).toEqual([4, 5]);
  });

  test('VI-PARTIAL (AC-19): a partial interview is badged "Partial, 1 of 2 answered", its unanswered question cannot be scored, and it rolls up from the answered one', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews`);
    const rows = page.getByTestId('vi-tracker-row');
    // Positive control: a complete submitted interview's row renders, without a partial badge.
    await expect(rows.filter({ has: page.locator(`a[href$="/${SUBMITTED_ID}"]`) })).toBeVisible({ timeout: 20_000 });
    await expect(rows.filter({ has: page.locator(`a[href$="/${SUBMITTED_ID}"]`) }).getByTestId('vi-partial-badge')).toHaveCount(0);
    const partialRow = rows.filter({ has: page.locator(`a[href$="/${PARTIAL_ID}"]`) });
    await expect(partialRow.getByTestId('vi-partial-badge')).toHaveText('Partial, 1 of 2 answered');

    await page.goto(`${BASE}/recruiter/video-interviews/${PARTIAL_ID}`);
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(CAND_NAME, { timeout: 20_000 });
    await expect(page.getByTestId('vi-partial-badge')).toHaveText('Partial, 1 of 2 answered');
    await expect(page.getByTestId('vi-question-not-answered')).toHaveText('Not answered');
    await expect(page.getByTestId('vi-overall')).toContainText('0 of 1 scored'); // only the answered question counts

    // Question 2 has nothing to play or score, buttons and the 1-5 keys alike.
    await page.getByTestId('vi-question-item').nth(1).click();
    await expect(page.getByTestId('vi-media-not-answered')).toBeVisible();
    await expect(page.getByTestId('vi-score-disabled')).toContainText('Not answered');
    await expect(page.getByTestId('vi-score-3')).toBeDisabled();
    await page.keyboard.press('3');
    await expect(page.getByTestId('vi-overall')).toContainText('0 of 1 scored');

    // Question 1 scores 3: with a recommendation that is enough to submit, and 3 is 50 on the new roll-up.
    await page.getByTestId('vi-question-item').nth(0).click();
    await expect(page.getByTestId('vi-score-3')).toBeEnabled(); // positive control: q1 is scorable
    await page.getByTestId('vi-score-3').click();
    await expect(page.getByTestId('vi-overall')).toContainText('1 of 1 scored');
    await page.getByTestId('vi-rec-on-hold').click();
    await page.getByTestId('vi-submit-scorecard').click();
    await expect(page.getByTestId('vi-panel-scores')).toBeVisible({ timeout: 30_000 });
    const score = await readWithoutRules(async (db) => (await getDoc(doc(db, 'Interviews', PARTIAL_ID, 'scores', uids.recruiter))).data());
    expect(score).toMatchObject({ panelistId: uids.recruiter, score: 50 }); // (3 - 1) / 4 x 100 (D-score)
  });

  test('AC-20 (D-draft): a draft saved without a recommendation reopens with none chosen, so On hold is never submitted by default', async ({ page }) => {
    // A fresh scorecard for panel1 (in scope) on the complete interview.
    await writeWithoutRules(async (db) => {
      const ref = doc(db, 'VideoInterviews', SUBMITTED_ID, 'staff', 'review');
      const cur = (await getDoc(ref)).data() ?? { scores: [] };
      await setDoc(ref, { ...cur, scores: ((cur.scores ?? []) as { panelistId: string }[]).filter((e) => e.panelistId !== uids.panel1) });
    });
    await loginAs(page, 'panel1');
    await page.goto(`${BASE}/hiring/video-interviews/${SUBMITTED_ID}`);
    await expect(page.getByTestId('vi-candidate-name')).toHaveText(CAND_NAME, { timeout: 20_000 });
    await page.getByTestId('vi-auto-advance').click(); // stay on question 1
    await page.getByTestId('vi-score-2').click();
    await page.getByTestId('vi-save-draft').click();
    await expect.poll(async () => {
      const review = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', SUBMITTED_ID, 'staff', 'review'))).data());
      return ((review?.scores ?? []) as { panelistId: string; recommendation: string; recommendationChosen?: boolean }[]).find((e) => e.panelistId === uids.panel1);
    }, { timeout: 20_000 }).toMatchObject({ recommendation: 'on-hold', recommendationChosen: false });

    await page.reload();
    await expect(page.getByTestId('vi-score-2')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 }); // positive control: the draft loaded
    for (const id of ['vi-rec-recommended', 'vi-rec-on-hold', 'vi-rec-not-recommended']) {
      await expect(page.getByTestId(id)).toHaveAttribute('aria-pressed', 'false');
    }
    await expect(page.getByTestId('vi-submit-scorecard')).toBeDisabled();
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

test.describe('Wave 5: wiring the module into the app', () => {
  test('SEC-3 / VI5.2: a recruiter sees Video interviews and Video kits in the sidebar; an HM sees Video interviews only', async ({ page }) => {
    await loginAs(page, 'recruiter');
    const nav = page.locator('aside nav');
    await expect(nav.getByRole('button', { name: 'Video interviews' })).toBeVisible({ timeout: 20_000 });
    await expect(nav.getByRole('button', { name: 'Video kits' })).toBeVisible();
    await nav.getByRole('button', { name: 'Video kits' }).click();
    await expect(page).toHaveURL(/\/recruiter\/video-kits$/);
    await nav.getByRole('button', { name: 'Video interviews' }).click();
    await expect(page).toHaveURL(/\/recruiter\/video-interviews$/);
    await expect(page.getByTestId('vi-tracker-row').first()).toBeVisible({ timeout: 20_000 });

    await loginAs(page, 'panel1');
    // Positive control: the HM's nav rendered, with the tracker entry.
    await expect(nav.getByRole('button', { name: 'Video interviews' })).toBeVisible({ timeout: 20_000 });
    await expect(nav.getByRole('button', { name: 'Interviews', exact: true })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Video kits' })).toHaveCount(0);
  });

  test('INT-2 / VI5.3: a recruiter selects a candidate on the job page and "Video interview" opens the invite dialog with that selection; an HM has no such button', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/jobs/${JOB_ID}`);
    await page.getByRole('checkbox', { name: `Select ${CAND_NAME}` }).check({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Video interview', exact: true }).click();
    const dialog = page.getByTestId('vi-invite-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('1 candidate selected');
    await page.keyboard.press('Escape');

    // Applications: the same button in the bulk bar.
    await page.goto(`${BASE}/recruiter/applications?job=${JOB_ID}`);
    await page.getByRole('checkbox', { name: `Select ${CAND_NAME}` }).check({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Video interview', exact: true })).toBeVisible();

    // An HM in scope selects the same candidate: the bulk bar shows (positive control), the video button does not (M45).
    await loginAs(page, 'panel1');
    await page.goto(`${BASE}/hiring/jobs/${JOB_ID}`);
    await page.getByRole('checkbox', { name: `Select ${CAND_NAME}` }).check({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Send via Autumhire' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Video interview', exact: true })).toHaveCount(0);
  });

  test('INT-2 / VI5.4: the candidate dashboard shows an open video interview with its deadline, status and resends left, and submitted ones; it never links to /vi', async ({ page }) => {
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'VideoInterviews', DASH_ID), invite(DASH_ID, {
        status: 'opened', openedAt: Timestamp.now(), resendsUsed: 1, expiresAt: Timestamp.fromMillis(Date.now() + 3 * DAY + 3600_000),
      }));
    });
    await loginAs(page, 'candidate1');
    const card = page.getByTestId(`vi-dashboard-card-${DASH_ID}`);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText(`Video interview: ${JOB_TITLE}`);
    await expect(card).toContainText('Opened');
    await expect(card.getByTestId('vi-dashboard-countdown')).toHaveText('Closes in 3 days');
    await expect(card.getByTestId('vi-dashboard-resends')).toHaveText('2 of 3 resends left');
    await expect(page.getByTestId(`vi-dashboard-card-${SUBMITTED_ID}`)).toContainText('Submitted');
    await expect(page.getByTestId(`vi-dashboard-card-${PARTIAL_ID}`)).toContainText('Submitted (not every question was recorded)');
    // The dashboard has no token, so no link to the recording page (after the cards above rendered).
    await expect(page.locator('a[href*="/vi/"]')).toHaveCount(0);

    // Mail is off on the emulator, so the resend fails: the error is shown and the count is unchanged.
    await card.getByRole('button', { name: 'Send me my link again' }).click();
    await expect(card.getByRole('alert')).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId('vi-dashboard-resends')).toHaveText('2 of 3 resends left');
    const d = await readWithoutRules(async (db) => (await getDoc(doc(db, 'VideoInterviews', DASH_ID))).data());
    expect(d?.resendsUsed).toBe(1);
  });

  test('INT-3: an HM on the panel records the result of a completed video interview', async ({ page, browser }) => {
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'Interviews', RESULT_ID, 'staff', 'details'), { questions: [Q1_TEXT, Q2_TEXT], updatedAt: Timestamp.now() });
    });
    await loginAs(page, 'panel1');
    await page.goto(`${BASE}/hiring/interviews`);
    const row = page.getByRole('row').filter({ hasText: RESULT_CAND });
    await expect(row.getByTestId('interview-mode')).toHaveText('Video interview (recorded)', { timeout: 20_000 });
    await row.getByRole('button', { name: 'Manage' }).click();
    const form = page.getByTestId('record-video-result');
    await expect(form).toBeVisible();
    await expect(form.getByRole('button', { name: 'Record result' })).toBeDisabled(); // nothing preselected
    await form.getByLabel('Result', { exact: true }).selectOption('recommended');
    await form.getByLabel('Result notes').fill('Clear and structured; move to the panel interview.');
    await form.getByRole('button', { name: 'Record result' }).click();
    await expect.poll(async () => readWithoutRules(async (db) => (await getDoc(doc(db, 'Interviews', RESULT_ID, 'staff', 'details'))).data()), { timeout: 20_000 })
      .toMatchObject({ result: 'recommended', notes: 'Clear and structured; move to the panel interview.', questions: [Q1_TEXT, Q2_TEXT] });
    await expect(page.getByText('Result: recommended')).toBeVisible({ timeout: 20_000 });
    const audit = await readWithoutRules(async (db) =>
      (await getDocs(collection(db, 'AuditLog'))).docs.map((x) => x.data()).filter((a) => a.entityId === RESULT_ID && a.actorId === uids.panel1)
    );
    expect(audit.map((a) => a.detail)).toContain('Video interview result recorded: recommended');

    // An HM not on the panel opens the same interview: the report shows (positive control), the form does not.
    const other = await browser.newContext();
    const page2 = await other.newPage();
    await loginAs(page2, 'panel2');
    await page2.goto(`${BASE}/hiring/interviews`);
    await page2.getByRole('row').filter({ hasText: RESULT_CAND }).getByRole('button', { name: 'Manage' }).click({ timeout: 20_000 });
    await expect(page2.getByText('Interview Report')).toBeVisible();
    await expect(page2.getByTestId('record-video-result')).toHaveCount(0);
    await other.close();
  });

  test('INT-4 / VI5.6: a recorded interview is labelled and opens its review page from Interviews; CandidateDetail lists its video interviews', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/interviews`);
    const row = page.getByRole('row').filter({ hasText: RESULT_CAND });
    await expect(row.getByTestId('interview-mode')).toHaveText('Video interview (recorded)', { timeout: 20_000 });
    await expect(row).not.toContainText('In-Person');
    await row.getByTestId('interview-video-review').click();
    await expect(page).toHaveURL(new RegExp(`/recruiter/video-interviews/${RESULT_ID}$`));

    // No panel edits on a recorded interview (positive control: the panel list rendered).
    await page.goto(`${BASE}/recruiter/interviews`);
    await page.getByRole('row').filter({ hasText: RESULT_CAND }).getByRole('button', { name: 'Manage' }).click({ timeout: 20_000 });
    await expect(page.getByRole('list', { name: 'Panel members on this interview' })).toContainText('Panel Member One');
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await expect(page.getByLabel('Add a panel member')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.goto(`${BASE}/recruiter/candidate-detail/${APP_ID}`);
    const lines = page.getByTestId('candidate-video-interviews');
    await expect(lines).toBeVisible({ timeout: 20_000 });
    await expect(lines).toContainText('Partial, 1 of 2 answered');
    await expect(lines.locator(`a[href="/recruiter/video-interviews/${SUBMITTED_ID}"]`)).toBeVisible();
    await expect(page.getByText(/Video interview \(recorded\) • Panel:/).first()).toBeVisible();
  });

  test('VI5.8: no console errors on the first paint of any new route', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${page.url()}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
    const settle = async (testId: string) => {
      await expect(page.getByTestId(testId).first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1000);
    };

    const token = await seedOpenInvite(OPEN_ID, 20);
    await page.goto(`${BASE}/vi/${token}`);
    await settle('vi-screen-landing');

    await loginAs(page, 'recruiter');
    for (const path of ['/recruiter/video-interviews', `/recruiter/video-interviews/${SUBMITTED_ID}`, `/recruiter/video-interviews/compare?job=${JOB_ID}&question=q1`, '/recruiter/video-kits']) {
      await page.goto(`${BASE}${path}`);
      // Not 'networkidle': Firestore keeps a connection open. The shell, then time for the page's reads to land.
      await expect(page.locator('main h1, main h2').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(2500);
    }
    await loginAs(page, 'admin');
    for (const path of ['/admin/video-kits', '/admin/video-interviews']) {
      await page.goto(`${BASE}${path}`);
      // Not 'networkidle': Firestore keeps a connection open. The shell, then time for the page's reads to land.
      await expect(page.locator('main h1, main h2').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(2500);
    }
    await loginAs(page, 'panel1');
    await page.goto(`${BASE}/hiring/video-interviews/${SUBMITTED_ID}`);
    await settle('vi-candidate-name');
    await loginAs(page, 'candidate1');
    await settle(`vi-dashboard-card-${SUBMITTED_ID}`);
    expect(errors).toEqual([]);
  });
});

/** Two submitted answers on their own job whose recordings were never uploaded (06 E11, VER-5). */
const E11_JOB = 'JOB-FLOW-VI-E11';
const E11_IDS = ['VI-FLOW-UI-E11-A', 'VI-FLOW-UI-E11-B'];
async function seedE11() {
  const job = E11_JOB;
  const ids = E11_IDS;
  await writeWithoutRules(async (db) => {
    await setDoc(doc(db, 'Jobs', job), {
      referenceNumber: job, title: 'Flow Suite VI E11 Role', department: 'QA', location: 'Remote', jobType: 'Full-time',
      remoteType: 'Remote', description: '<p>Seeded by tests/flows/video-interviews.spec.ts. Safe to delete.</p>',
      status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: false,
      isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
      questions: [], closingDate: '2099-12-31', hiringTeam: [], hiringTeamIds: [],
      createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    });
    // Two submitted answers whose recordings are not in the bucket (never uploaded): neither can play.
    for (const [n, id] of ids.entries()) {
      await setDoc(doc(db, 'VideoInterviews', id), invite(id, {
        jobId: job, jobTitle: 'Flow Suite VI E11 Role', candidateName: `E11 Candidate ${n + 1}`,
        status: 'submitted', submittedAt: Timestamp.now(), openedAt: Timestamp.now(),
        answers: [{ ...answer('q1', 20 + n), objectKey: `vi/${id}/q1/a1.webm` }],
      }));
      await setDoc(doc(db, 'VideoInterviews', id, 'staff', 'review'), { rubrics: { q1: '', q2: '' }, scores: [] });
    }
  });
}

test.describe('Wave 6: vi-verifier fixes', () => {
  test('VI-4 (06 E11, VER-5): play all in sequence moves past an answer that cannot be played', async ({ page }) => {
    const job = E11_JOB;
    const ids = E11_IDS;
    await seedE11();

    const requested = new Set<string>();
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/viPlaybackUrl')) {
        const body = req.postDataJSON() as { data?: { interviewId?: string } } | null;
        if (body?.data?.interviewId) requested.add(body.data.interviewId);
      }
    });
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/compare?job=${job}&question=q1`);
    // Positive control: both cards are there.
    await expect(page.getByTestId('vi-compare-card')).toHaveCount(2, { timeout: 20_000 });
    await page.getByTestId('vi-play-all').click();
    // The first answer fails (no recording); the sequence asks for the second instead of stopping.
    await expect.poll(() => requested.size, { timeout: 30_000 }).toBe(2);
    expect([...requested].sort()).toEqual([...ids].sort());
  });

  test('VI-4 (06 E11, VER-5): play all in sequence moves past an answer whose media fails to play', async ({ page }) => {
    // The URL is issued and the media element itself fails (a decode error, an expired or deleted
    // object): the playback URL points at a page, not a recording.
    const job = E11_JOB;
    const ids = E11_IDS;
    await seedE11();
    const cors = { 'Access-Control-Allow-Origin': BASE, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    const requested = new Set<string>();
    await page.route('**/viPlaybackUrl', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = req.postDataJSON() as { data?: { interviewId?: string } } | null;
      if (body?.data?.interviewId) requested.add(body.data.interviewId);
      return route.fulfill({
        status: 200, headers: cors, contentType: 'application/json',
        body: JSON.stringify({ result: { url: `${BASE}/no-such-recording.webm`, expiresInSec: 900, mimeType: 'video/webm', audioOnly: false } }),
      });
    });
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/compare?job=${job}&question=q1`);
    await expect(page.getByTestId('vi-compare-card')).toHaveCount(2, { timeout: 20_000 });
    await page.getByTestId('vi-play-all').click();
    await expect.poll(() => requested.size, { timeout: 30_000 }).toBe(2);
    expect([...requested].sort()).toEqual([...ids].sort());
    // Both cards end on the retry button, and the sequence has stopped.
    await expect(page.getByTestId('vi-card-play')).toHaveCount(2, { timeout: 15_000 });
    await expect(page.getByTestId('vi-play-all')).toBeVisible();
  });

  test('VI-4 (06 E11, VER-5): play all in sequence moves past an answer whose playback URL is refused', async ({ page }) => {
    // The other half of VER-5: viPlaybackUrl itself fails (here a 500), so no media element is mounted.
    const job = E11_JOB;
    const ids = E11_IDS;
    await seedE11();
    const cors = { 'Access-Control-Allow-Origin': BASE, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    const requested = new Set<string>();
    await page.route('**/viPlaybackUrl', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = req.postDataJSON() as { data?: { interviewId?: string } } | null;
      if (body?.data?.interviewId) requested.add(body.data.interviewId);
      return route.fulfill({
        status: 500, headers: cors, contentType: 'application/json',
        body: JSON.stringify({ error: { status: 'INTERNAL', message: 'test: playback refused' } }),
      });
    });
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/compare?job=${job}&question=q1`);
    await expect(page.getByTestId('vi-compare-card')).toHaveCount(2, { timeout: 20_000 });
    await page.getByTestId('vi-play-all').click();
    await expect.poll(() => requested.size, { timeout: 30_000 }).toBe(2);
    expect([...requested].sort()).toEqual([...ids].sort());
  });

  test('VI-4 (06 E11, re-verify P2-1): a second play-all goes past answers already refused as changed after submission', async ({ page }) => {
    await seedE11();
    const cors = { 'Access-Control-Allow-Origin': BASE, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    let calls = 0;
    // Both recordings were overwritten after submission (AC-18): viPlaybackUrl refuses with this message.
    await page.route('**/viPlaybackUrl', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      calls += 1;
      return route.fulfill({
        status: 400, headers: cors, contentType: 'application/json',
        body: JSON.stringify({ error: { status: 'FAILED_PRECONDITION', message: 'answer changed after submission' } }),
      });
    });
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/compare?job=${E11_JOB}&question=q1`);
    await expect(page.getByTestId('vi-compare-card')).toHaveCount(2, { timeout: 20_000 });
    // First run: both are asked for, both refused, the sequence ends (Play all is back).
    await page.getByTestId('vi-play-all').click();
    await expect.poll(() => calls, { timeout: 30_000 }).toBe(2);
    await expect(page.getByText('This recording changed after it was submitted', { exact: false })).toHaveCount(2);
    await expect(page.getByTestId('vi-play-all')).toBeVisible({ timeout: 10_000 });
    // Second run: nothing is asked for again (both are known to be changed); the sequence must still end, not hang on Stop.
    await page.getByTestId('vi-play-all').click();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('vi-play-all')).toBeVisible();
    await expect(page.getByTestId('vi-stop-all')).toHaveCount(0);
    expect(calls).toBe(2);
  });

  test('VI-4 (06 E1, VER-15): closing a kit with unsaved changes asks before discarding them', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-kits`);
    await page.getByRole('button', { name: 'New kit' }).first().click();
    await page.locator('#kit-title').fill('Flow Suite VER-15 unsaved kit');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText('Discard your changes?')).toBeVisible({ timeout: 5_000 });
    // Keep editing: the draft is still there.
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#kit-title')).toHaveValue('Flow Suite VER-15 unsaved kit');
  });

  test('VI-4 (06 E4, VER-4): the tracker countdown keeps ticking while the page stays open', async ({ page }) => {
    const id = 'VI-FLOW-UI-TICK';
    const name = 'Tara Ticking';
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'VideoInterviews', id), invite(id, {
        candidateName: name, status: 'opened', openedAt: Timestamp.now(),
        expiresAt: Timestamp.fromMillis(Date.now() + 2.5 * 3600_000),
      }));
      await setDoc(doc(db, 'VideoInterviews', id, 'staff', 'review'), { rubrics: { q1: '', q2: '' }, scores: [] });
    });
    await page.clock.install();
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews`);
    const row = page.locator('tr', { hasText: name });
    await expect(row).toContainText('in 2 h', { timeout: 20_000 });
    // Three hours later, with no reload: the deadline has passed and the row says so.
    await page.clock.fastForward('03:00:00');
    await expect(row).toContainText('passed', { timeout: 5_000 });
  });

  test('VI-4 (06 E3, VER-3): a bulk invite reports every selected candidate, created or skipped with a reason, including those the dialog filtered out', async ({ page }) => {
    const job = 'JOB-FLOW-VI-E3';
    const okName = 'Esther Eligible';
    const outName = 'Ruth Rejected';
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'Jobs', job), {
        referenceNumber: job, title: 'Flow Suite VI E3 Role', department: 'QA', location: 'Remote', jobType: 'Full-time',
        remoteType: 'Remote', description: '<p>Seeded by tests/flows/video-interviews.spec.ts. Safe to delete.</p>',
        status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: false,
        isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
        questions: [], closingDate: '2099-12-31', hiringTeam: [], hiringTeamIds: [],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
      });
      for (const [id, name, status] of [['APP-FLOW-VI-E3-OK', okName, 'shortlisted'], ['APP-FLOW-VI-E3-OUT', outName, 'rejected']] as const) {
        await setDoc(doc(db, 'Applications', id), {
          jobId: job, jobTitle: 'Flow Suite VI E3 Role', department: 'QA', candidateId: uids.c1, candidateName: name,
          email: 'candidate1@test.autumhire.local', isInternal: false, workedHereBefore: false,
          answers: [], prescreenScore: 0, status, consentGiven: true, archived: false,
          statusHistory: [{ status, byId: uids.recruiter, byName: 'Test Recruiter', at: Timestamp.now() }],
          appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
      }
      await setDoc(doc(db, 'VideoKits', 'VI-FLOW-UI-KIT-E3'), {
        title: 'Flow Suite E3 kit', description: '', jobId: null,
        questions: [{ id: 'q1', order: 1, text: 'Tell us about a survey.', guidance: '', rubric: '', thinkSeconds: 30, maxSeconds: 60, attemptsAllowed: 1 }],
        practiceEnabled: false, allowAudioOnly: false, retentionDays: 365,
        createdBy: { id: uids.recruiter, name: 'Test Recruiter' }, createdAt: Timestamp.now(), updatedAt: Timestamp.now(), archived: false,
      });
    });

    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/jobs/${job}`);
    await page.getByRole('checkbox', { name: `Select ${okName}` }).check({ timeout: 20_000 });
    await page.getByRole('checkbox', { name: `Select ${outName}` }).check();
    await page.getByRole('button', { name: 'Video interview', exact: true }).click();
    const dialog = page.getByTestId('vi-invite-dialog');
    await expect(dialog).toContainText('2 candidates selected');
    await expect(page.getByTestId('vi-invite-ineligible')).toContainText(outName);
    await page.getByTestId('vi-invite-kit').click();
    await page.getByRole('option', { name: /Flow Suite E3 kit/ }).click();
    await dialog.getByRole('button', { name: 'Send 1 invite' }).click();

    // The emulator has MAIL_ENABLED=false, so the server skips the eligible one as email-failed (AC-4).
    const result = page.getByTestId('vi-invite-result');
    await expect(result).toBeVisible({ timeout: 60_000 });
    await expect(result).toContainText('Invited (0)');
    await expect(result).toContainText(`${okName}: The email could not be sent`);
    // Every selected candidate is accounted for: the one filtered out before sending too, with its reason.
    await expect(result).toContainText('Skipped (2)');
    await expect(result).toContainText(`${outName}: Not at a stage that can be invited`);
  });
});

// VER-1 (Delta 2026-12-11b): restarts before submitting are shown to reviewers.
const RESTART_JOB = 'JOB-FLOW-VI-RESTART';
const RESTART_IDS = ['VI-FLOW-UI-RESTART-A', 'VI-FLOW-UI-RESTART-B'];
test.describe('VER-1: restarts before submitting', () => {
  test('VI-4 (VER-1): the review page badges an answer restarted before submitting, the compare card shows it, and an answer saved without restarts has neither', async ({ page }) => {
    await writeWithoutRules(async (db) => {
      await setDoc(doc(db, 'Jobs', RESTART_JOB), {
        referenceNumber: RESTART_JOB, title: 'Flow Suite VI Restart Role', department: 'QA', location: 'Remote', jobType: 'Full-time',
        remoteType: 'Remote', description: '<p>Seeded by tests/flows/video-interviews.spec.ts. Safe to delete.</p>',
        status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: false,
        isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
        questions: [], closingDate: '2099-12-31', hiringTeam: [], hiringTeamIds: [],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
      });
      // A: q1 restarted twice, q2 saved before VER-1 (no restarts field). B: q1 with restarts: 0.
      const answers = [
        [{ ...answer('q1', 20), restarts: 2 }, answer('q2', 21)],
        [{ ...answer('q1', 22), restarts: 0 }],
      ];
      for (const [n, id] of RESTART_IDS.entries()) {
        await setDoc(doc(db, 'VideoInterviews', id), invite(id, {
          jobId: RESTART_JOB, jobTitle: 'Flow Suite VI Restart Role', candidateName: `Restart Candidate ${n + 1}`,
          status: 'submitted', submittedAt: Timestamp.now(), openedAt: Timestamp.now(),
          answers: answers[n].map((a) => ({ ...a, objectKey: `vi/${id}/${a.questionId}/a1.webm` })),
        }));
        await setDoc(doc(db, 'VideoInterviews', id, 'staff', 'review'), { rubrics: { q1: '', q2: '' }, scores: [] });
      }
    });
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE}/recruiter/video-interviews/${RESTART_IDS[0]}`);
    const badges = page.getByTestId('vi-integrity');
    await expect(badges).toContainText('Attempt 1 of', { timeout: 20_000 });
    const restarted = badges.getByText('Answer re-sent or restarted 2 times before submitting', { exact: true });
    await expect(restarted).toBeVisible();
    await restarted.focus();
    await expect(page.getByRole('tooltip')).toContainText(
      "The candidate's answer was sent again, or started again before it was saved — for example after a dropped connection or closing the page. This is allowed and doesn't use up a take."
    );
    // q2 has no restarts field: the badges render (positive control), with no restart badge.
    await page.getByTestId('vi-question-item').nth(1).click();
    await expect(badges).toContainText('Attempt 1 of');
    await expect(badges).not.toContainText('Upload retried'); // still the same seeded shape
    await expect(badges.getByText(/re-sent or restarted/)).toHaveCount(0);

    await page.goto(`${BASE}/recruiter/video-interviews/compare?job=${RESTART_JOB}&question=q1`);
    await expect(page.getByTestId('vi-compare-card')).toHaveCount(2, { timeout: 20_000 });
    await expect(page.getByTestId('vi-card-restarts')).toHaveCount(1);
    await expect(page.getByTestId('vi-compare-card').filter({ has: page.getByTestId('vi-card-restarts') }).getByTestId('vi-card-name')).toHaveText('Restart Candidate 1');
    await expect(page.getByTestId('vi-card-restarts')).toHaveText('Answer re-sent or restarted 2 times before submitting');
  });
});
