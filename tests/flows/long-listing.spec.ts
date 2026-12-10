// Flow suite — "Long Listing" stage (docs/requirements-source.md).
// Runnable alone: `npx playwright test tests/flows/long-listing.spec.ts`.
import { test, expect } from '@playwright/test';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { BASE_URL, emulatorApp, loginAs, signInAs, writeWithoutRules } from './helpers';

// Relies on the standard seed (scripts/seed-test-users.cjs): APP-TEST-06
// (Daniel Kiprop, candidate6) is seeded at status 'applied' on
// JOB-TEST-9001, so this needs no bespoke setup beyond the seed that
// package.json's test:flows script always runs first.
test("LL-4: a staff status change is reflected to the candidate as online tracking through the stage", async ({ browser }) => {
  // This test longlists APP-TEST-06; put it back to the seeded status so a
  // re-run against the same emulator starts from the same place (HF9).
  await signInAs('admin');
  await updateDoc(doc(emulatorApp().db, 'Applications', 'APP-TEST-06'), { status: 'applied' });

  // Before: candidate6's own dashboard timeline must show "Longlisted" as
  // upcoming, not reached yet — the real starting state, not an assumption.
  const candidateContext = await browser.newContext();
  const candidatePage = await candidateContext.newPage();
  await loginAs(candidatePage, 'candidate6');
  await candidatePage.goto(`${BASE_URL}/candidate/dashboard`, { waitUntil: 'load' });
  // The timeline step label (<p>), not the status badge (<span>), which
  // since C7 also reads "Longlisted" once the application gets there.
  // Scoped to this application's card: other specs give candidate6 more
  // applications (OFF-2, OFF-4), each with its own timeline.
  const seededCard = candidatePage.locator('div.rounded-xl', {
    has: candidatePage.getByRole('heading', { name: 'Research Data Analyst (TEST)' }),
  }).last(); // innermost: an outer wrapper may also match
  const longlistedLabel = seededCard.locator('p', { hasText: /^Longlisted$/ });
  await expect(longlistedLabel).toBeVisible({ timeout: 8000 });
  await expect(longlistedLabel).toHaveClass(/text-gray-400/);

  // The staff action: recruiter moves the application to Longlist via the
  // bulk-action control (the same path row 5.4's "online tracking" promise
  // depends on actually notifying/recording the change).
  const staffContext = await browser.newContext();
  const staffPage = await staffContext.newPage();
  await loginAs(staffPage, 'recruiter');
  await staffPage.goto(`${BASE_URL}/recruiter/applications`, { waitUntil: 'load' });
  const row = staffPage.locator('tr', { hasText: 'Daniel Kiprop' }).first();
  await expect(row).toBeVisible({ timeout: 8000 });
  await row.locator('input[type="checkbox"]').check();
  await staffPage.getByRole('combobox').filter({ hasText: 'Bulk Actions' }).selectOption('Move to Longlist');
  await staffPage.getByRole('button', { name: 'Apply Action' }).click();
  // C8b.2: bulk moves ask for confirmation.
  await staffPage.getByRole('alertdialog').getByRole('button', { name: 'Move to Longlist' }).click();
  await expect(row).toContainText('Longlisted', { timeout: 8000 });
  await staffContext.close();

  // After: the candidate's OWN view, reloaded, must now show the step as
  // current — this is the "online tracking" requirement from the
  // candidate's side, not just a staff-side status column.
  await candidatePage.reload({ waitUntil: 'load' });
  const longlistedLabelAfter = seededCard.locator('p', { hasText: /^Longlisted$/ });
  await expect(longlistedLabelAfter).toHaveClass(/text-gray-900/, { timeout: 8000 });
  await candidateContext.close();
});

// ─── LL-10: candidate-name document file names (Wave I batch I1.5, C10) ───
test.describe('LL-10 document file names', () => {
  const JOB_ID = 'JOB-FLOW-I1-DOCS';
  const JOB_TITLE = 'Flow Suite I1 Document Names Role';
  const SHARED_NAME = 'Flow Suite Jane Doe';
  const APP_A = 'APP-FLOW-I1-DOCS-A';
  const APP_B = 'APP-FLOW-I1-DOCS-B';
  const APP_C = 'APP-FLOW-I1-DOCS-C';

  /** Uploads as the candidate (storage.rules: a candidate writes only their own folder). */
  async function uploadPdf(candidateUid: string, filename: string): Promise<string> {
    const { storage } = emulatorApp();
    // SEC-3 S1: storage.rules refuses overwriting an application document, so
    // each run uploads under a fresh object name (the file name the app shows
    // comes from the Application's *FileName fields, not this path).
    const fileRef = ref(storage, `applications/${JOB_ID}/${candidateUid}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-${filename}`);
    await uploadBytes(fileRef, new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: 'application/pdf' }));
    return getDownloadURL(fileRef);
  }

  async function seedApp(id: string, candidateId: string, name: string, docs: Record<string, unknown>) {
    const { db } = emulatorApp();
    await writeWithoutRules((rdb) => setDoc(doc(rdb, 'Applications', id), {
      jobId: JOB_ID, jobTitle: JOB_TITLE, department: 'QA', candidateId, candidateName: name,
      email: `${candidateId}@test.autumhire.local`, isInternal: false, workedHereBefore: false,
      answers: [], prescreenScore: 0, status: 'longlisted', statusHistory: [], consentGiven: true,
      appliedAt: Timestamp.now(), updatedAt: Timestamp.now(), ...docs,
    }));
  }

  test.beforeAll(async () => {
    const c1 = await signInAs('candidate1');
    const a = {
      cvUrl: await uploadPdf(c1.uid, 'i1-cv.pdf'), cvFileName: 'i1-cv.pdf',
      coverLetterUrl: await uploadPdf(c1.uid, 'i1-cover.pdf'), coverLetterFileName: 'i1-cover.pdf',
      otherDocsUrls: [{ name: 'i1-cert.pdf', url: await uploadPdf(c1.uid, 'i1-cert.pdf') }],
    };
    const c2 = await signInAs('candidate2');
    const b = { cvUrl: await uploadPdf(c2.uid, 'i1-cv.pdf'), cvFileName: 'i1-cv.pdf' };
    const c3 = await signInAs('candidate3');
    const c = { cvUrl: await uploadPdf(c3.uid, 'i1-cv.pdf'), cvFileName: 'i1-cv.pdf' };

    await signInAs('admin');
    const { db } = emulatorApp();
    await setDoc(doc(db, 'Jobs', JOB_ID), {
      referenceNumber: JOB_ID, title: JOB_TITLE, department: 'QA', location: 'Remote', jobType: 'Full-time',
      remoteType: 'Remote', description: 'Seeded by tests/flows/long-listing.spec.ts. Safe to delete.',
      status: 'Active', advertType: 'external', isConfidential: false, showOnCareerSite: true, isFeatured: false,
      requireResume: false, requireCoverLetter: false, allowOtherDocuments: true, questions: [], hiringTeam: [],
      closingDate: '2099-12-31', createdAt: Timestamp.now(), updatedAt: Timestamp.now(), postedAt: Timestamp.now(),
    });
    await seedApp(APP_A, c1.uid, SHARED_NAME, a);
    await seedApp(APP_B, c2.uid, SHARED_NAME, b);
    await seedApp(APP_C, c3.uid, 'Flow: Suite/Ann*', c);
  });

  test('LL-10: zip and single download use candidate-name file names', async ({ page }) => {
    await loginAs(page, 'recruiter');
    await page.goto(`${BASE_URL}/recruiter/applications?job=${JOB_ID}`, { waitUntil: 'load' });
    await expect(page.locator('tr', { hasText: SHARED_NAME })).toHaveCount(2, { timeout: 8000 });
    await expect(page.locator('tr', { hasText: 'Flow: Suite/Ann*' })).toHaveCount(1);

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.getByRole('button', { name: 'Download all documents' }).click(),
    ]);
    // The zip's own name is unchanged: job reference + date.
    expect(zipDownload.suggestedFilename()).toMatch(new RegExp(`^${JOB_ID}-documents-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
    const chunks: Buffer[] = [];
    for await (const chunk of (await zipDownload.createReadStream())!) chunks.push(chunk as Buffer);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    expect(Object.keys(zip.files).sort()).toEqual([
      '_summary.txt',
      'Flow Suite Ann - CV.pdf',
      `${SHARED_NAME} - CV (2).pdf`,
      `${SHARED_NAME} - CV.pdf`,
      `${SHARED_NAME} - Cover Letter.pdf`,
      `${SHARED_NAME} - Document 1.pdf`,
    ].sort());

    // Row-level CV icon on the Applications list: same naming.
    const [rowCv] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('button', { name: 'Download CV for Flow: Suite/Ann*' }).click(),
    ]);
    expect(rowCv.suggestedFilename()).toBe('Flow Suite Ann - CV.pdf');

    // Single download from candidate detail: same naming, via downloadBlob.
    await page.goto(`${BASE_URL}/recruiter/candidate-detail/${APP_A}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 1, name: SHARED_NAME })).toBeVisible({ timeout: 8000 });
    const expected: [string, string][] = [
      ['Resume', `${SHARED_NAME} - CV.pdf`],
      ['Cover Letter', `${SHARED_NAME} - Cover Letter.pdf`],
      ['Other', `${SHARED_NAME} - Document 1.pdf`],
    ];
    for (const [type, filename] of expected) {
      // Innermost match: the document's own row, not a container holding all three.
      const row = page.locator('div.bg-gray-50', { has: page.getByText(type, { exact: true }) }).last();
      const [single] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        row.getByRole('button', { name: 'Download' }).click(),
      ]);
      expect(single.suggestedFilename()).toBe(filename);
    }
  });
});
