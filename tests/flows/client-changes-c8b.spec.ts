// Flow suite — batch C8b: bulk move-back actions (C8b.1) and confirmation /
// disabled states (C8b.2). Client-request tests are titled "C8: ..." and are
// regression coverage only (jsonl-reporter.ts picks up requirement IDs).
// Seeds use fixed ids (JOB-FLOW-C8B-*, APP-FLOW-C8B-*) and every beforeAll
// resets its own state, so the file passes twice against one emulator.
// Runnable alone: `npx playwright test tests/flows/client-changes-c8b.spec.ts`.
import { test, expect, type Page } from '@playwright/test';
import { collection, doc, getDoc, getDocs, query, setDoc, Timestamp, where } from 'firebase/firestore';
import { BASE_URL, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

function baseJob(id: string, title: string) {
  return {
    referenceNumber: id, title, department: 'QA', location: 'Remote', jobType: 'Full-time',
    remoteType: 'Remote', description: '<p>Seeded by tests/flows/client-changes-c8b.spec.ts. Safe to delete.</p>',
    status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true,
    isFeatured: false, requireResume: false, requireCoverLetter: false, allowOtherDocuments: false,
    questions: [], hiringTeam: [], closingDate: '2099-12-31',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
  };
}

interface Seed { id: string; cand: string; name: string; status: string }

async function seedJobWith(jobId: string, jobTitle: string, apps: Seed[]) {
  await signInAs('admin');
  const { db } = emulatorApp();
  await setDoc(doc(db, 'Jobs', jobId), baseJob(jobId, jobTitle));
  for (const a of apps) {
    await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', a.id), {
      jobId, jobTitle, department: 'QA', candidateId: a.cand, candidateName: a.name,
      email: `${a.cand}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
      answers: [], prescreenScore: 0, status: a.status, consentGiven: true,
      statusHistory: [{ status: a.status, byId: a.cand, byName: a.name, at: Timestamp.now() }],
      appliedAt: Timestamp.now(), updatedAt: Timestamp.now(),
    }));
  }
  // Notices and audit entries from earlier runs (clients may not delete them).
  await writeWithoutRules(async (rdb) => {
    const { deleteDoc } = await import('firebase/firestore');
    for (const a of apps) {
      for (const d of (await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', a.id)))).docs) await deleteDoc(d.ref);
      for (const d of (await getDocs(query(collection(rdb, 'AuditLog'), where('entityId', '==', a.id)))).docs) await deleteDoc(d.ref);
    }
  });
}

async function readApp(id: string) {
  await signInAs('admin');
  return (await getDoc(doc(emulatorApp().db, 'Applications', id))).data()!;
}

async function noticesAbout(id: string): Promise<number> {
  let n = 0;
  await writeWithoutRules(async (rdb) => {
    n = (await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', id)))).size;
  });
  return n;
}

async function auditDetailsFor(id: string): Promise<string[]> {
  let details: string[] = [];
  await writeWithoutRules(async (rdb) => {
    const snap = await getDocs(query(collection(rdb, 'AuditLog'), where('entityId', '==', id)));
    details = snap.docs.map((d) => String(d.data().detail));
  });
  return details;
}

async function openJobAndSelectAll(page: Page, jobId: string, names: string[]) {
  await loginAs(page, 'recruiter');
  await page.goto(`${BASE_URL}/recruiter/jobs/${jobId}`, { waitUntil: 'load' });
  for (const n of names) await expect(page.locator('tr', { hasText: n })).toBeVisible({ timeout: 8000 });
  await page.getByRole('checkbox', { name: 'Select all candidates' }).check();
  await expect(page.getByText(`${names.length} candidate${names.length === 1 ? '' : 's'} selected`)).toBeVisible();
}

// ─── C8b.1: Return to New ─────────────────────────────────────────────────
test.describe('C8b Return to New', () => {
  const JOB_ID = 'JOB-FLOW-C8B-NEW';
  const APPS: Seed[] = [
    { id: 'APP-FLOW-C8B-NEW-L1', cand: 'flow-c8b-new-l1', name: 'Flow Suite C8b Long One', status: 'longlisted' },
    { id: 'APP-FLOW-C8B-NEW-L2', cand: 'flow-c8b-new-l2', name: 'Flow Suite C8b Long Two', status: 'longlisted' },
    { id: 'APP-FLOW-C8B-NEW-S1', cand: 'flow-c8b-new-s1', name: 'Flow Suite C8b Short One', status: 'shortlisted' },
    { id: 'APP-FLOW-C8B-NEW-O1', cand: 'flow-c8b-new-o1', name: 'Flow Suite C8b Offer One', status: 'offer' },
  ];

  test.beforeAll(() => seedJobWith(JOB_ID, 'Flow Suite C8b Return Role', APPS));

  test('C8: bulk Return to New moves longlisted and shortlisted candidates back and skips the rest', async ({ page }) => {
    await openJobAndSelectAll(page, JOB_ID, APPS.map((a) => a.name));
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Return to New');
    await page.getByRole('button', { name: 'Apply Action' }).click();

    const confirmBox = page.getByRole('alertdialog');
    await expect(confirmBox).toContainText('Return 4 candidates to New? 1 will be skipped (at Offer: never moved by a bulk action).', { timeout: 8000 });
    await expect(confirmBox).toContainText('Flow Suite C8b Offer One');
    await confirmBox.getByRole('button', { name: 'Return to New' }).click();
    await expect(page.getByText('3 candidates moved to New. 1 skipped: 1 at Offer: never moved by a bulk action.')).toBeVisible({ timeout: 8000 });

    for (const a of APPS.slice(0, 3)) {
      const data = await readApp(a.id);
      expect(data.status, a.name).toBe('applied');
      const history = data.statusHistory as { status: string; comment?: string }[];
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({ status: 'applied', comment: 'Returned to New' });
      // One audit entry per candidate.
      const audit = await auditDetailsFor(a.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toContain('Returned to New');
      // The moves are stored (above) before any notice would be: none sent.
      expect(await noticesAbout(a.id)).toBe(0);
    }
    const offer = await readApp(APPS[3].id);
    expect(offer.status).toBe('offer');
    expect(offer.statusHistory).toHaveLength(1);
  });
});

// ─── C8b.1: Return to Shortlist, with a scheduled interview ───────────────
test.describe('C8b Return to Shortlist', () => {
  const JOB_ID = 'JOB-FLOW-C8B-SL';
  const FREE: Seed = { id: 'APP-FLOW-C8B-SL-FREE', cand: 'flow-c8b-sl-free', name: 'Flow Suite C8b Interview Free', status: 'interview' };
  const BOOKED: Seed = { id: 'APP-FLOW-C8B-SL-BOOKED', cand: 'flow-c8b-sl-booked', name: 'Flow Suite C8b Interview Booked', status: 'interview' };

  test.beforeAll(async () => {
    await seedJobWith(JOB_ID, 'Flow Suite C8b Shortlist Role', [FREE, BOOKED]);
    await signInAs('admin');
    const { db } = emulatorApp();
    const interview = (id: string, app: Seed, status: string) => setDoc(doc(db, 'Interviews', id), {
      applicationId: app.id, jobId: JOB_ID, jobTitle: 'Flow Suite C8b Shortlist Role', candidateId: app.cand,
      candidateName: app.name, candidateEmail: `${app.cand}@test.autumhire.local`, scheduledAt: '2027-09-01T10:00',
      durationMinutes: 45, mode: 'video', locationOrLink: 'https://meet.example.com/flow-c8b', candidateInstructions: '',
      panel: [], panelIds: [], status, candidateResponse: 'pending', declineReason: '',
      createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    // FREE's interview is over; BOOKED's is still to come.
    await interview('IV-FLOW-C8B-FREE', FREE, 'completed');
    await interview('IV-FLOW-C8B-BOOKED', BOOKED, 'scheduled');
  });

  test('C8: Return to Shortlist skips a candidate with a scheduled interview and sends no bio-data request', async ({ page }) => {
    await openJobAndSelectAll(page, JOB_ID, [FREE.name, BOOKED.name]);
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Return to Shortlist');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    const confirmBox = page.getByRole('alertdialog');
    await expect(confirmBox).toContainText('Return 2 candidates to Shortlist? 1 will be skipped (has a scheduled interview).', { timeout: 8000 });
    await confirmBox.getByRole('button', { name: 'Return to Shortlist' }).click();
    await expect(page.getByText('1 candidate moved to Shortlist. 1 skipped: 1 has a scheduled interview.')).toBeVisible({ timeout: 8000 });

    const free = await readApp(FREE.id);
    expect(free.status).toBe('shortlisted');
    expect((free.statusHistory as { comment?: string }[]).at(-1)?.comment).toBe('Returned to Shortlist');
    // Stored above; the bio-data request a forward shortlist sends is not.
    expect(await noticesAbout(FREE.id)).toBe(0);
    expect((await readApp(BOOKED.id)).status).toBe('interview');
  });
});

// ─── C8b.2: confirmation, result, disabled when it can't apply ────────────
test.describe('C8b confirmation and disabled states', () => {
  const JOB_ID = 'JOB-FLOW-C8B-CONF';
  const NEW: Seed[] = [1, 2, 3].map((n) => ({ id: `APP-FLOW-C8B-CONF-N${n}`, cand: `flow-c8b-conf-n${n}`, name: `Flow Suite C8b Fresh ${n}`, status: 'applied' }));
  const LONG: Seed[] = [1, 2].map((n) => ({ id: `APP-FLOW-C8B-CONF-L${n}`, cand: `flow-c8b-conf-l${n}`, name: `Flow Suite C8b Listed ${n}`, status: 'longlisted' }));

  test.beforeAll(() => seedJobWith(JOB_ID, 'Flow Suite C8b Confirm Role', [...NEW, ...LONG]));

  test('C8: Move to Longlist asks for confirmation, reports the result, and is disabled when it can\'t apply', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/jobs/${JOB_ID}`, { waitUntil: 'load' });
    for (const a of [...NEW, ...LONG]) await expect(page.locator('tr', { hasText: a.name })).toBeVisible({ timeout: 8000 });

    // Only the two already longlisted: Move to Longlist can't apply.
    for (const a of LONG) await page.locator('tr', { hasText: a.name }).locator('input[type="checkbox"]').check();
    await expect(page.getByText('2 candidates selected')).toBeVisible();
    const bulk = page.getByRole('combobox', { name: 'Bulk action' });
    // Positive control: an action that does apply is enabled.
    await expect(bulk.locator('option', { hasText: 'Return to New' })).toBeEnabled();
    const moveLong = bulk.locator('option', { hasText: 'Move to Longlist' });
    await expect(moveLong).toBeDisabled();
    await expect(moveLong).toHaveAttribute('title', 'all already longlisted');
    await expect(moveLong).toHaveText('Move to Longlist (all already longlisted)');
    expect(await moveLong.evaluate((o) => (o as HTMLOptionElement).disabled)).toBe(true);
    await expect(page.getByRole('button', { name: 'Apply Action' })).toBeDisabled();

    // All five: now it applies, and the confirmation names the skips.
    await page.getByRole('checkbox', { name: 'Select all candidates' }).check();
    await expect(page.getByText('5 candidates selected')).toBeVisible();
    await expect(moveLong).toBeEnabled();
    await bulk.selectOption('Move to Longlist');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    const confirmBox = page.getByRole('alertdialog');
    await expect(confirmBox).toContainText('Move 5 candidates to Longlist? 2 will be skipped (already longlisted).', { timeout: 8000 });

    // Cancel changes nothing.
    await confirmBox.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmBox).toHaveCount(0);
    expect((await readApp(NEW[0].id)).status).toBe('applied');

    await page.getByRole('button', { name: 'Apply Action' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move to Longlist' }).click();
    await expect(page.getByText('3 candidates moved to Longlisted. 2 skipped: 2 already longlisted.')).toBeVisible({ timeout: 8000 });
    for (const a of NEW) expect((await readApp(a.id)).status, a.name).toBe('longlisted');
    for (const a of LONG) expect(((await readApp(a.id)).statusHistory as unknown[]).length, a.name).toBe(1);
  });
});

// ─── Audit C8b #3/#11: enforcement against a stale row ───────────────────
test.describe('C8b stale selection', () => {
  const JOB_ID = 'JOB-FLOW-C8B-STALE';
  const KEEP: Seed = { id: 'APP-FLOW-C8B-STALE-KEEP', cand: 'flow-c8b-stale-keep', name: 'Flow Suite C8b Stale Keep', status: 'longlisted' };
  const RACE: Seed = { id: 'APP-FLOW-C8B-STALE-RACE', cand: 'flow-c8b-stale-race', name: 'Flow Suite C8b Stale Race', status: 'longlisted' };

  test.beforeAll(() => seedJobWith(JOB_ID, 'Flow Suite C8b Stale Role', [KEEP, RACE]));

  test('C8: a candidate moved to Offer after the confirmation opened is skipped, not moved back', async ({ page }) => {
    await openJobAndSelectAll(page, JOB_ID, [KEEP.name, RACE.name]);
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Return to New');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    const confirmBox = page.getByRole('alertdialog');
    // The preview still sees both as longlisted.
    await expect(confirmBox).toContainText('Return 2 candidates to New?', { timeout: 8000 });
    await expect(confirmBox).not.toContainText('will be skipped');

    // Meanwhile another staff member makes RACE an offer.
    await signInAs('admin');
    const { updateDoc } = await import('firebase/firestore');
    await updateDoc(doc(emulatorApp().db, 'Applications', RACE.id), { status: 'offer' });

    await confirmBox.getByRole('button', { name: 'Return to New' }).click();
    await expect(page.getByText('1 candidate moved to New. 1 skipped: 1 at Offer: never moved by a bulk action.')).toBeVisible({ timeout: 8000 });
    expect((await readApp(KEEP.id)).status).toBe('applied');
    const race = await readApp(RACE.id);
    expect(race.status).toBe('offer');
    expect(race.statusHistory).toHaveLength(1);
  });
});

// ─── Audit C8b #11: a forward shortlist still asks for bio-data ──────────
test.describe('C8b forward shortlist notice', () => {
  const JOB_ID = 'JOB-FLOW-C8B-FWD';
  const APP: Seed = { id: 'APP-FLOW-C8B-FWD-1', cand: 'flow-c8b-fwd-1', name: 'Flow Suite C8b Forward One', status: 'longlisted' };

  test.beforeAll(() => seedJobWith(JOB_ID, 'Flow Suite C8b Forward Role', [APP]));

  test('C8: a bulk Move to Shortlist still sends the bio-data request', async ({ page }) => {
    await openJobAndSelectAll(page, JOB_ID, [APP.name]);
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Move to Shortlist');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move to Shortlist' }).click();
    await expect(page.getByText('1 candidate moved to Shortlisted.')).toBeVisible({ timeout: 8000 });
    let bodies: string[] = [];
    await writeWithoutRules(async (rdb) => {
      const snap = await getDocs(query(collection(rdb, 'Notifications'), where('relatedId', '==', APP.id)));
      bodies = snap.docs.map((d) => String(d.data().body));
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('complete your bio-data');
  });
});

// ─── Audit C8b #1: a long skip list is capped in the confirmation ────────
test.describe('C8b long skip list', () => {
  const JOB_ID = 'JOB-FLOW-C8B-MANY';
  const MOVER: Seed = { id: 'APP-FLOW-C8B-MANY-NEW', cand: 'flow-c8b-many-new', name: 'Flow Suite C8b Many New', status: 'applied' };
  const LISTED: Seed[] = Array.from({ length: 10 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return { id: `APP-FLOW-C8B-MANY-L${n}`, cand: `flow-c8b-many-l${n}`, name: `Flow Suite C8b Many Listed ${n}`, status: 'longlisted' };
  });

  test.beforeAll(() => seedJobWith(JOB_ID, 'Flow Suite C8b Many Role', [MOVER, ...LISTED]));

  test('C8: the confirmation names at most 8 skipped candidates and counts the rest', async ({ page }) => {
    await openJobAndSelectAll(page, JOB_ID, [MOVER.name, ...LISTED.map((a) => a.name)]);
    await page.getByRole('combobox', { name: 'Bulk action' }).selectOption('Move to Longlist');
    await page.getByRole('button', { name: 'Apply Action' }).click();
    const confirmBox = page.getByRole('alertdialog');
    await expect(confirmBox).toContainText('Move 11 candidates to Longlist? 10 will be skipped (already longlisted).', { timeout: 8000 });
    await expect(confirmBox).toContainText(', and 2 more.');
    // Every button stays on screen.
    for (const name of ['Cancel', 'Move to Longlist']) await expect(confirmBox.getByRole('button', { name })).toBeInViewport();
    await confirmBox.getByRole('button', { name: 'Cancel' }).click();
  });
});
