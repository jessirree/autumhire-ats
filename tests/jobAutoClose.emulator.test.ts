// JA-7 (Wave I batch I6.5): the scheduled auto-close handler, run against the
// Firestore emulator with the Admin SDK, exactly as the scheduled function
// calls it. The Functions emulator does not trigger onSchedule functions, so
// this calls closeExpiredJobs(db, now) directly with a fixed `now`.
// Run with `pnpm test:scripts` (starts the Firestore emulator).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
// CommonJS module from functions/.
import { closeExpiredJobs, SYSTEM_ACTOR } from '../functions/jobAutoCloseCore.js';

const PROJECT = 'demo-i6-autoclose';
let app: App;
let db: Firestore;

// 00:15 on 11 Dec 2026 in Nairobi: the run after 10 Dec's closing day.
const RUN_AT = new Date('2026-12-10T21:15:00Z');

async function clearProject() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) throw new Error('FIRESTORE_EMULATOR_HOST is not set: run via pnpm test:scripts');
  const res = await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Could not clear the emulator: ${res.status}`);
}

beforeAll(() => {
  app = initializeApp({ projectId: PROJECT }, 'job-auto-close-test');
  db = getFirestore(app);
});

afterAll(async () => {
  await deleteApp(app);
});

beforeEach(async () => {
  await clearProject();
  const jobs: Record<string, Record<string, unknown>> = {
    'JOB-EXPIRED': { title: 'Expired', status: 'Active', closingDate: '2026-12-10' },
    'JOB-READV-EXPIRED': { title: 'Re-advertised, new date over', status: 'Re-advertised', closingDate: '2026-12-09' },
    'JOB-TODAY': { title: 'Closes today', status: 'Active', closingDate: '2026-12-11' },
    'JOB-READV-FUTURE': { title: 'Re-opened to a new date', status: 'Re-advertised', closingDate: '2027-01-15' },
    'JOB-READV-NODATE': { title: 'Re-opened with no deadline', status: 'Re-advertised' },
    'JOB-DRAFT': { title: 'Draft', status: 'Draft', closingDate: '2026-11-01' },
    'JOB-CANCELLED': { title: 'Cancelled', status: 'Cancelled', closingDate: '2026-11-01' },
  };
  const batch = db.batch();
  for (const [id, data] of Object.entries(jobs)) batch.set(db.collection('Jobs').doc(id), data);
  await batch.commit();
});

async function statusOf(id: string) {
  return (await db.collection('Jobs').doc(id).get()).data()?.status;
}

describe('JA-7: the scheduled auto-close handler (emulator)', () => {
  it('JA-7: closes Active and Re-advertised jobs past their closing date, with an audit entry each', async () => {
    const result = await closeExpiredJobs(db, RUN_AT);
    expect(result.today).toBe('2026-12-11');
    expect(result.closed.sort()).toEqual(['JOB-EXPIRED', 'JOB-READV-EXPIRED']);
    expect(await statusOf('JOB-EXPIRED')).toBe('Closed');
    expect(await statusOf('JOB-READV-EXPIRED')).toBe('Closed');

    const audit = (await db.collection('AuditLog').get()).docs.map((d) => d.data());
    expect(audit.map((a) => a.entityId).sort()).toEqual(['JOB-EXPIRED', 'JOB-READV-EXPIRED']);
    for (const a of audit) {
      expect(a.actorId).toBe(SYSTEM_ACTOR.id);
      expect(a.entity).toBe('Job');
      expect(a.action).toBe('update');
    }
    expect(audit.find((a) => a.entityId === 'JOB-EXPIRED')?.detail).toBe('Auto-closed: closing date 2026-12-10 has passed (was Active)');
  });

  it('JA-7: leaves a job closing today, re-opened jobs before their new date or with none, drafts and cancelled jobs alone', async () => {
    await closeExpiredJobs(db, RUN_AT);
    expect(await statusOf('JOB-TODAY')).toBe('Active');
    expect(await statusOf('JOB-READV-FUTURE')).toBe('Re-advertised');
    expect(await statusOf('JOB-READV-NODATE')).toBe('Re-advertised');
    expect(await statusOf('JOB-DRAFT')).toBe('Draft');
    expect(await statusOf('JOB-CANCELLED')).toBe('Cancelled');
  });

  it('JA-7: a second run the same day changes nothing and writes no second audit entry', async () => {
    await closeExpiredJobs(db, RUN_AT);
    const again = await closeExpiredJobs(db, RUN_AT);
    expect(again.closed).toEqual([]);
    expect((await db.collection('AuditLog').get()).size).toBe(2);
  });
});
