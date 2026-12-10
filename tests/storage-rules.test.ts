// SEC-3 (batch I5 stage B): storage.rules cells S1, S3, S4 of
// docs/sec-3-permission-matrix.md §3. Runs with pnpm test:rules (Storage
// emulator). Roles come from the `role` custom claim, as in production.
import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { ref, uploadBytes, deleteObject, getBytes } from 'firebase/storage';

let testEnv: RulesTestEnvironment;

const CAND = 'st-cand';
const CAND2 = 'st-cand2';
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"
const meta = { contentType: 'application/pdf' };

const storageAs = (uid: string, role: string) =>
  testEnv.authenticatedContext(uid, { role }).storage();

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-sec3-storage',
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearStorage();
});

describe('SEC-3 S1: application documents are create-only (SEC-1)', () => {
  // A fresh object path per test: the deny test must start from "not there
  // yet", independent of clearStorage() and of earlier runs.
  let path = '';
  beforeEach(() => {
    path = `applications/JOB-ST/${CAND}/cv-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-cv.pdf`;
  });

  it('S1 allow: the candidate uploads a PDF into their own folder, and reads it back', async () => {
    const st = storageAs(CAND, 'candidate');
    await assertSucceeds(uploadBytes(ref(st, path), PDF, meta));
    await assertSucceeds(getBytes(ref(st, path)));
  });

  it('S1 deny: the candidate may not overwrite or delete a submitted document', async () => {
    const st = storageAs(CAND, 'candidate');
    await assertSucceeds(uploadBytes(ref(st, path), PDF, meta));
    await assertFails(uploadBytes(ref(st, path), PDF, meta));
    await assertFails(deleteObject(ref(st, path)));
  });

  it('S1 deny: another candidate, or staff, may not write into a candidate\'s folder', async () => {
    await assertFails(uploadBytes(ref(storageAs(CAND2, 'candidate'), path), PDF, meta));
    await assertFails(uploadBytes(ref(storageAs('st-rec', 'recruiter'), path), PDF, meta));
  });

  it('S1 deny: not a PDF', async () => {
    await assertFails(uploadBytes(ref(storageAs(CAND, 'candidate'), path), PDF, { contentType: 'text/html' }));
  });
});

describe('SEC-3 S3: job descriptions (unchanged)', () => {
  it('S3 allow: an HM uploads a requisition\'s job description', async () => {
    await assertSucceeds(uploadBytes(ref(storageAs('st-hm', 'hiring-manager'), 'job-descriptions/REQ-1/jd.pdf'), PDF, meta));
  });
  it('S3 deny: a candidate may not', async () => {
    await assertFails(uploadBytes(ref(storageAs(CAND, 'candidate'), 'job-descriptions/REQ-1/jd.pdf'), PDF, meta));
  });
});

describe('SEC-3 S4: the public feed', () => {
  it('S4 allow: a recruiter and an admin write the feed', async () => {
    await assertSucceeds(uploadBytes(ref(storageAs('st-rec', 'recruiter'), 'public/jobs-feed.xml'), PDF, { contentType: 'application/rss+xml' }));
    await assertSucceeds(uploadBytes(ref(storageAs('st-admin', 'admin'), 'public/jobs-feed.xml'), PDF, { contentType: 'application/rss+xml' }));
  });
  it('S4 deny: an HM or candidate may not', async () => {
    await assertFails(uploadBytes(ref(storageAs('st-hm', 'hiring-manager'), 'public/jobs-feed.xml'), PDF, { contentType: 'application/rss+xml' }));
    await assertFails(uploadBytes(ref(storageAs(CAND, 'candidate'), 'public/jobs-feed.xml'), PDF, { contentType: 'application/rss+xml' }));
  });
});
