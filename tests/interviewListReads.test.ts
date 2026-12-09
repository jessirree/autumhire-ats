import { beforeEach, describe, expect, it, vi } from 'vitest';

// Audit I3 #13 (I4.6): a list read loads only what the screen shows. The
// Firestore SDK is mocked so the test counts the reads the service makes:
// one query for the list, plus one scores-subcollection query and one
// staff/details get per interview only when asked for.
const calls = vi.hoisted(() => ({ getDocs: [] as string[], getDoc: [] as string[] }));
const N = 3;

vi.mock('../src/lib/firebase', () => ({ db: {}, functions: {}, storage: {}, auth: {} }));
vi.mock('firebase/firestore', () => {
  const path = (...parts: unknown[]) => parts.filter((p) => typeof p === 'string').join('/');
  const docs = Array.from({ length: N }, (_, i) => ({
    id: `iv${i}`,
    data: () => ({ jobId: 'J', candidateId: 'c', applicationId: `a${i}`, scheduledAt: '2027-01-01T10:00', status: 'scheduled', panel: [], panelIds: [] }),
  }));
  return {
    collection: (_db: unknown, ...parts: string[]) => ({ path: path(...parts) }),
    doc: (_db: unknown, ...parts: string[]) => ({ path: path(...parts) }),
    query: (ref: { path: string }) => ref,
    where: () => ({}),
    orderBy: () => ({}),
    getDocs: vi.fn(async (ref: { path: string }) => {
      calls.getDocs.push(ref.path);
      return ref.path === 'Interviews' ? { docs } : { docs: [{ data: () => ({ panelistId: 'p', panelistName: 'P', score: 80 }) }] };
    }),
    getDoc: vi.fn(async (ref: { path: string }) => {
      calls.getDoc.push(ref.path);
      return { exists: () => true, data: () => ({ questions: ['Q1'], notes: 'n', result: 'pass' }) };
    }),
    updateDoc: vi.fn(), setDoc: vi.fn(), runTransaction: vi.fn(), writeBatch: vi.fn(), serverTimestamp: vi.fn(),
    Timestamp: { now: () => ({}), fromDate: () => ({}) },
    deleteField: vi.fn(), arrayUnion: vi.fn(), addDoc: vi.fn(), limit: vi.fn(), increment: vi.fn(),
  };
});
vi.mock('firebase/storage', () => ({ ref: vi.fn(), uploadBytes: vi.fn(), getDownloadURL: vi.fn() }));
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));

const svc = await import('../src/services/interviewService');

beforeEach(() => {
  calls.getDocs.length = 0;
  calls.getDoc.length = 0;
});

describe('interview list reads (I4.6, audit I3 #13)', () => {
  it('by default reads the Interview documents only: no scores, no staff/details', async () => {
    const list = await svc.getInterviews();
    expect(list).toHaveLength(N); // positive control: the list itself was read
    expect(calls.getDocs).toEqual(['Interviews']);
    expect(calls.getDoc).toEqual([]);
    expect(list[0].scores).toEqual([]);
  });

  it('the same for the per-job and per-candidate reads', async () => {
    await svc.getInterviewsForJob('J');
    await svc.getInterviewsForCandidate('c');
    expect(calls.getDocs).toEqual(['Interviews', 'Interviews']);
    expect(calls.getDoc).toEqual([]);
  });

  it('reads the scores subcollection, once per interview, only when asked', async () => {
    const list = await svc.getInterviewsForJob('J', { scores: true });
    expect(calls.getDocs.filter((p) => p.endsWith('/scores'))).toHaveLength(N);
    expect(calls.getDoc).toEqual([]);
    expect(list[0].scores).toEqual([{ panelistId: 'p', panelistName: 'P', score: 80 }]);
  });

  it('reads staff/details, once per interview, only when asked', async () => {
    const list = await svc.getInterviews({ staffDetails: true });
    expect(calls.getDocs).toEqual(['Interviews']);
    expect(calls.getDoc).toEqual(['Interviews/iv0/staff/details', 'Interviews/iv1/staff/details', 'Interviews/iv2/staff/details']);
    expect(list[0]).toMatchObject({ questions: ['Q1'], notes: 'n', result: 'pass' });
  });

  it('both together: 1 + 2N reads, as before I4.6', async () => {
    await svc.getInterviews({ scores: true, staffDetails: true });
    expect(calls.getDocs.length + calls.getDoc.length).toBe(1 + 2 * N);
  });
});
