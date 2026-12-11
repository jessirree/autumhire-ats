// Video interviews Wave 1 (VI1.2): the server's pure decisions, from the
// CommonJS module the Cloud Functions use. No emulator, no functions/node_modules.
import { describe, it, expect } from 'vitest';
import * as L from '../functions/videoInterviewsLogic.js';
import { partUrlCount as clientPartUrlCount, extendSeconds as clientExtend, maxUploadBytes as clientMaxUploadBytes, VI_TERMINAL_APPLICATION_STATUSES } from '../src/lib/videoInterviewPolicy';

type Attempt = {
  questionId: string;
  attempt: number;
  finalized: boolean;
  uploadRetries: number;
  restartCount?: number;
  multipart?: boolean;
  uploadId?: string | null;
  objectKey?: string;
  mimeType?: string;
  audioOnly?: boolean;
  startedAt?: unknown;
};
const att = (questionId: string, attempt: number, extra: Partial<Attempt> = {}): Attempt => ({
  questionId,
  attempt,
  finalized: false,
  uploadRetries: 0,
  ...extra,
});
// The upload a reissue writes (viStartAnswer's arguments to reissuedAttempt).
const upload = (extra: Record<string, unknown> = {}) => ({
  objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', audioOnly: false, lowBandwidth: false,
  multipart: false, uploadId: null, completeTokenHash: null, dataReceived: true, ...extra,
});

describe('VI-LOGIC mime allowlist and extensions', () => {
  it('VI-LOGIC-1: accepts exactly the eight contract mime types and maps each extension', () => {
    expect(L.MIME_ALLOWLIST).toHaveLength(8);
    expect(L.mimeExtension('video/webm;codecs=vp9,opus')).toBe('webm');
    expect(L.mimeExtension('video/webm;codecs=vp8,opus')).toBe('webm');
    expect(L.mimeExtension('video/webm')).toBe('webm');
    expect(L.mimeExtension('video/mp4;codecs=avc1.42E01E,mp4a.40.2')).toBe('mp4');
    expect(L.mimeExtension('video/mp4')).toBe('mp4');
    expect(L.mimeExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(L.mimeExtension('audio/webm')).toBe('webm');
    expect(L.mimeExtension('audio/mp4')).toBe('m4a');
  });

  it('VI-LOGIC-2: refuses anything else, including near misses and prototype keys', () => {
    expect(L.isAllowedMime('video/webm')).toBe(true); // control
    for (const bad of ['text/html', 'video/quicktime', 'video/webm; codecs=vp9,opus', 'VIDEO/WEBM', 'application/octet-stream', '', 'toString', '__proto__', null, 42]) {
      expect(L.isAllowedMime(bad)).toBe(false);
      expect(L.mimeExtension(bad)).toBeNull();
    }
  });
});

describe('VI-LOGIC object keys', () => {
  it('VI-LOGIC-3: builds vi/{interviewId}/{questionId}/a{attempt}.{ext}', () => {
    expect(L.buildObjectKey('8kQ2xN', 'q_intro', 1, 'video/webm')).toBe('vi/8kQ2xN/q_intro/a1.webm');
    expect(L.buildObjectKey('VI-FLOW-1', 'q-2', 3, 'audio/mp4')).toBe('vi/VI-FLOW-1/q-2/a3.m4a');
  });

  it('VI-LOGIC-4: refuses ids outside [A-Za-z0-9_-]{1,40}, bad attempts and unlisted mimes', () => {
    expect(() => L.buildObjectKey('a'.repeat(40), 'q', 1, 'video/mp4')).not.toThrow(); // control
    expect(() => L.buildObjectKey('a'.repeat(41), 'q', 1, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('../x', 'q', 1, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q/1', 1, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', '', 1, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q.1', 1, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q', 0, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q', 4, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q', 1.5, 'video/mp4')).toThrow();
    expect(() => L.buildObjectKey('id', 'q', 1, 'text/html')).toThrow();
  });
});

describe('VI-LOGIC part URLs and extended time', () => {
  it('VI-LOGIC-5: partUrlCount follows A4 and matches the client copy', () => {
    expect(L.partUrlCount(0)).toBe(3); // floor of 3
    expect(L.partUrlCount(30)).toBe(4); // ceil(6.375e6 / 5 MiB) + 2
    expect(L.partUrlCount(120)).toBe(Math.ceil((120 * 1.7e6) / 8 / (5 * 1024 * 1024)) + 2);
    expect(L.partUrlCount(300)).toBe(15);
    expect(L.partUrlCount(450)).toBe(21); // 300 s extended
    for (const s of [30, 45, 60, 120, 180, 300, 450]) expect(L.partUrlCount(s)).toBe(clientPartUrlCount(s));
    expect(L.PART_SIZE_BYTES).toBe(5 * 1024 * 1024);
  });

  it('VI-LOGIC-35 (D-size): maxUploadBytes is the AC-7 limit (+5 s) at double the standard bitrate plus 1 MiB, and matches the client copy', () => {
    // 120 s: ceil(125 x 2 x 1,596,000 / 8) + 1 MiB = 49,875,000 + 1,048,576
    expect(L.maxUploadBytes(120)).toBe(50_923_576);
    for (const s of [30, 45, 60, 68, 120, 180, 300, 450]) {
      expect(L.maxUploadBytes(s)).toBe(clientMaxUploadBytes(s));
      // An honest full-length answer at the standard bitrate, at the slack limit, always fits.
      expect(Math.ceil(((s + 5) * 1_596_000) / 8)).toBeLessThan(L.maxUploadBytes(s));
    }
  });

  it('VI-LOGIC-36 (D-size part 2): finalize refuses more bytes than the cap, and treats none as missing', () => {
    const cap = L.maxUploadBytes(120);
    expect(L.uploadSizeCheck(cap, 120)).toBe('ok'); // control: exactly the cap fits
    expect(L.uploadSizeCheck(1, 120)).toBe('ok');
    expect(L.uploadSizeCheck(cap + 1, 120)).toBe('too-large');
    expect(L.uploadSizeCheck(0, 120)).toBe('missing');
    expect(L.uploadSizeCheck(Number.NaN, 120)).toBe('missing');
  });

  it('VI-LOGIC-6: extended time is 1.5x rounded up, and only when extendedTime is set', () => {
    expect(L.extendSeconds(30, true)).toBe(45);
    expect(L.extendSeconds(45, true)).toBe(68);
    expect(L.extendSeconds(1, true)).toBe(2);
    expect(L.extendSeconds(0, true)).toBe(0);
    expect(L.extendSeconds(45, false)).toBe(45);
    for (const s of [0, 1, 29, 45, 121, 300]) expect(L.extendSeconds(s, true)).toBe(clientExtend(s, true));
  });

  it('VI-LOGIC-7: the session payload carries extended times and never a rubric', () => {
    const snapshot = [
      { id: 'q2', order: 2, text: 'Second', guidance: '', thinkSeconds: 30, maxSeconds: 45, attemptsAllowed: 2, rubric: 'SECRET' },
      { id: 'q1', order: 1, text: 'First', guidance: 'Be brief', thinkSeconds: 0, maxSeconds: 120, attemptsAllowed: 1 },
    ];
    const qs = L.sessionQuestions(snapshot, true);
    expect(qs.map((q: { id: string }) => q.id)).toEqual(['q1', 'q2']); // control: both present, ordered
    expect(qs[1]).toEqual({ id: 'q2', order: 2, text: 'Second', thinkSeconds: 45, maxSeconds: 68, attemptsAllowed: 2 });
    expect(qs[0].guidance).toBe('Be brief');
    expect(JSON.stringify(qs)).not.toContain('SECRET');
    expect(Object.keys(qs[1])).not.toContain('rubric');
  });
});

describe('VI-LOGIC attempts and A3 retries', () => {
  it('VI-LOGIC-8: attemptsUsed is the highest issued attempt; exhaustion at attemptsAllowed', () => {
    const attempts = [att('q1', 1, { finalized: true }), att('q1', 2), att('q2', 1)];
    expect(L.attemptsUsed(attempts, 'q1')).toBe(2);
    expect(L.attemptsUsed(attempts, 'q3')).toBe(0);
    expect(L.attemptsExhausted(attempts, { id: 'q1', attemptsAllowed: 3 })).toBe(false);
    expect(L.attemptsExhausted(attempts, { id: 'q1', attemptsAllowed: 2 })).toBe(true);
    expect(L.attemptsExhausted([], { id: 'q1', attemptsAllowed: 1 })).toBe(false);
  });

  it('VI-LOGIC-9: a retry is allowed only for the latest, unfinalized attempt with fewer than 2 reissues', () => {
    const attempts = [att('q1', 1), att('q1', 2, { uploadRetries: 1 })];
    expect(L.retryAllowed(attempts, 'q1', 2)).toBe(true); // control
    expect(L.retryAllowed(attempts, 'q1', 1)).toBe(false); // not the latest
    expect(L.retryAllowed([att('q1', 1, { uploadRetries: 2 })], 'q1', 1)).toBe(false); // retries used up
    expect(L.retryAllowed([att('q1', 1, { finalized: true })], 'q1', 1)).toBe(false); // finalized
    expect(L.retryAllowed([], 'q1', 1)).toBe(false); // never issued
    expect(L.retryAllowed(attempts, 'q2', 2)).toBe(false); // other question
  });

  it('VI-LOGIC-10: pendingAttempt reports the retryable latest attempt, else null', () => {
    expect(L.pendingAttempt([att('q1', 1)], 'q1')).toBe(1);
    expect(L.pendingAttempt([att('q1', 1, { finalized: true })], 'q1')).toBeNull();
    expect(L.pendingAttempt([att('q1', 1, { uploadRetries: 2 })], 'q1')).toBeNull();
    expect(L.pendingAttempt([], 'q1')).toBeNull();
  });

  it('VI-LOGIC-11: a reissue keeps the original startedAt and counts one more retry when data got through', () => {
    const started = { seconds: 1000, nanoseconds: 0 };
    const record = { ...att('q1', 1, { multipart: true, uploadId: 'old', startedAt: started }), completeTokenHash: 'h1' };
    const next = L.reissuedAttempt(record, upload({ multipart: true, uploadId: 'new', completeTokenHash: 'h2' }));
    expect(next.uploadId).toBe('new');
    expect(next.completeTokenHash).toBe('h2');
    expect(next.uploadRetries).toBe(1);
    expect(next.attempt).toBe(1);
    expect(next.startedAt).toBe(started);
    expect(L.reissuedAttempt(next, upload()).uploadRetries).toBe(2);
  });

  it('VI-LOGIC-37 (D-retry-count): a reissue with no data through does not count; only a probe of this same upload is trusted', () => {
    const record = att('q1', 1, { uploadRetries: 1 });
    expect(L.reissuedAttempt(record, upload({ dataReceived: true })).uploadRetries).toBe(2); // control
    expect(L.reissuedAttempt(record, upload({ dataReceived: false })).uploadRetries).toBe(1);
    expect(L.retryCounts({ record, dataReceived: false }, record)).toBe(false);
    expect(L.retryCounts({ record, dataReceived: true }, record)).toBe(true);
    // No probe, or a reissue between the probe and the transaction: it counts.
    expect(L.retryCounts(null, record)).toBe(true);
    expect(L.retryCounts({ record, dataReceived: false }, { ...record, uploadId: 'other' })).toBe(true);
    expect(L.retryCounts({ record, dataReceived: false }, { ...record, objectKey: 'vi/X/q1/a1.m4a' })).toBe(true);
    expect(L.retryCounts({ record, dataReceived: false }, { ...record, uploadRetries: 2 })).toBe(true);
  });

  it('VI-1 (VER-1, Delta 2026-12-11b): every reissue counts exactly once: a restart (no data in R2) in restartCount, a retry (data landed) in uploadRetries', () => {
    const record = att('q1', 1);
    const retried = L.reissuedAttempt(record, upload({ dataReceived: true }));
    expect([retried.uploadRetries, retried.restartCount]).toEqual([1, 0]); // control: an upload retry is not a restart
    const once = L.reissuedAttempt(record, upload({ dataReceived: false }));
    expect([once.uploadRetries, once.restartCount]).toEqual([0, 1]);
    const twice = L.reissuedAttempt(once, upload({ dataReceived: false }));
    expect([twice.uploadRetries, twice.restartCount]).toEqual([0, 2]);
    // A record written before VER-1 has no restartCount: it starts from 0.
    expect('restartCount' in record).toBe(false);
    expect(L.reissuedAttempt(twice, upload({ dataReceived: true }))).toMatchObject({ uploadRetries: 1, restartCount: 2 });
  });

  it('VI-1 (VER-1): a restart between the probe and the transaction changes the record, so the probe is not trusted', () => {
    const record = att('q1', 1, { restartCount: 1 });
    expect(L.retryCounts({ record, dataReceived: false }, record)).toBe(false); // control: the same upload
    expect(L.retryCounts({ record, dataReceived: false }, { ...record, restartCount: 2 })).toBe(true);
  });

  it('VI-1 (VER-1): the kept answer carries the restarts of every attempt of that question; none, or records before VER-1, are 0', () => {
    const attempts = [
      att('q1', 1, { restartCount: 2, finalized: false }),
      att('q1', 2, { restartCount: 1, finalized: true }),
      att('q2', 1, { restartCount: 5 }),
      att('q3', 1),
    ];
    expect(L.answerRestarts(attempts, 'q1')).toBe(3);
    expect(L.answerRestarts(attempts, 'q3')).toBe(0);
    expect(L.answerRestarts([], 'q1')).toBe(0);
    expect(L.answerRestarts(undefined, 'q1')).toBe(0);
    expect(L.answerRestarts([att('q1', 1, { restartCount: -1 })], 'q1')).toBe(0);
  });

  it('VI-LOGIC-38 (D-mime): a reissue takes the new mime, key and audio-only flag and keeps the attempt and startedAt', () => {
    const started = { seconds: 1000, nanoseconds: 0 };
    const record = att('q1', 1, { startedAt: started, objectKey: 'vi/X/q1/a1.webm', mimeType: 'video/webm', audioOnly: false });
    const next = L.reissuedAttempt(record, upload({ objectKey: 'vi/X/q1/a1.m4a', mimeType: 'audio/mp4', audioOnly: true }));
    expect(next).toMatchObject({ attempt: 1, objectKey: 'vi/X/q1/a1.m4a', mimeType: 'audio/mp4', audioOnly: true, startedAt: started, finalized: false });
  });
});

describe('VI-LOGIC finalize decision (audit #1, #2)', () => {
  const answer = { questionId: 'q1', attempt: 1 };
  it('VI-LOGIC-33: an unfinalized attempt is written; the same attempt already finalized and kept is "kept", in the pre-check and in the transaction', () => {
    const open = [att('q1', 1, { uploadId: 'u1' })];
    expect(L.finalizeDecision(open, [], 'q1', 1, null)).toMatchObject({ kind: 'write' }); // control
    const done = [att('q1', 1, { uploadId: 'u1', finalized: true })];
    expect(L.finalizeDecision(done, [answer], 'q1', 1, null)).toEqual({ kind: 'kept' });
    // The transaction of a racing finalize: the pre-check saw it unfinalized, the commit sees it finalized.
    expect(L.finalizeDecision(done, [answer], 'q1', 1, open[0])).toEqual({ kind: 'kept' });
  });

  it('VI-LOGIC-34: a retry issued since the pre-check is upload_missing; a finalized attempt that is not the kept one, or one never issued, is invalid_request', () => {
    const now = [att('q1', 1, { uploadId: 'u2', uploadRetries: 1 })];
    expect(L.finalizeDecision(now, [], 'q1', 1, now[0])).toMatchObject({ kind: 'write' }); // control: the same upload
    expect(L.finalizeDecision(now, [], 'q1', 1, { ...now[0], uploadId: 'u1', uploadRetries: 0 })).toEqual({ kind: 'error', status: 409, code: 'upload_missing' });
    // D-mime / D-retry-count: an uncounted reissue still changes the key or the upload id.
    expect(L.finalizeDecision(now, [], 'q1', 1, { ...now[0], objectKey: 'vi/X/q1/a1.webm' })).toEqual({ kind: 'error', status: 409, code: 'upload_missing' });
    expect(L.finalizeDecision([att('q1', 1, { finalized: true })], [{ questionId: 'q1', attempt: 2 }], 'q1', 1, null)).toEqual({ kind: 'error', status: 400, code: 'invalid_request' });
    expect(L.finalizeDecision([], [], 'q1', 1, null)).toEqual({ kind: 'error', status: 400, code: 'invalid_request' });
  });
});

describe('VI-LOGIC AC-7 timing cross-check', () => {
  const base = { maxSeconds: 120, startedAtMs: 0 };
  it('VI-LOGIC-12: passes an honest answer, refuses an over-long one and one recorded too fast', () => {
    expect(L.timingCheck({ ...base, durationSec: 100, nowMs: 110_000 })).toBe('ok'); // control
    expect(L.timingCheck({ ...base, durationSec: 125, nowMs: 200_000 })).toBe('ok'); // 5 s slack
    expect(L.timingCheck({ ...base, durationSec: 125.5, nowMs: 200_000 })).toBe('tampered');
    expect(L.timingCheck({ ...base, durationSec: 100, nowMs: 49_000 })).toBe('tampered'); // < 50%
    expect(L.timingCheck({ ...base, durationSec: 100, nowMs: 50_000 })).toBe('ok');
    expect(L.timingCheck({ ...base, durationSec: -1, nowMs: 50_000 })).toBe('tampered');
    expect(L.timingCheck({ ...base, durationSec: Number.NaN, nowMs: 50_000 })).toBe('tampered');
  });

  it('VI-LOGIC-13: a retry measured from the ORIGINAL startedAt lets a fast re-upload of a long answer pass', () => {
    const original = 0;
    const retryIssuedAt = 115_000; // the re-upload was issued 115 s after the first start
    const now = 125_000; // and finished 10 s later
    // Measured from the retry, a 100 s answer would look tampered...
    expect(L.timingCheck({ maxSeconds: 120, durationSec: 100, startedAtMs: retryIssuedAt, nowMs: now })).toBe('tampered');
    // ...which is why reissuedAttempt keeps startedAt and finalize measures from it.
    const kept = L.reissuedAttempt({ ...att('q1', 1), startedAt: original }, upload());
    expect(L.timingCheck({ maxSeconds: 120, durationSec: 100, startedAtMs: kept.startedAt as number, nowMs: now })).toBe('ok');
  });

  it('VI-LOGIC-14: durationMinutes rounds the kept answers up, at least 1', () => {
    expect(L.durationMinutes([{ durationSec: 61 }, { durationSec: 30 }])).toBe(2);
    expect(L.durationMinutes([])).toBe(1);
  });
});

describe('VI-LOGIC rate limit (8 per minute)', () => {
  it('VI-LOGIC-15: allows 8 calls in a window, refuses the 9th, and opens a new window after 60 s', () => {
    let w: { windowStartMs: number; count: number } | null = null;
    for (let i = 1; i <= 8; i++) {
      const d = L.rateWindowDecision(w, 1000 + i);
      expect(d.allowed).toBe(true);
      w = d.next;
    }
    expect(w).toEqual({ windowStartMs: 1001, count: 8 });
    expect(L.rateWindowDecision(w, 1000 + 59_000).allowed).toBe(false);
    const later = L.rateWindowDecision(w, 1001 + 60_000);
    expect(later.allowed).toBe(true);
    expect(later.next).toEqual({ windowStartMs: 1001 + 60_000, count: 1 });
  });

  it('VI-LOGIC-16: a window stamped in the future (clock skew) is replaced, not trusted', () => {
    expect(L.rateWindowDecision({ windowStartMs: 10_000_000, count: 8 }, 5000)).toEqual({ allowed: true, next: { windowStartMs: 5000, count: 1 } });
  });
});

describe('VI-LOGIC CORS', () => {
  const allowed = L.parseAllowedOrigins('https://autumhire-ats.vercel.app, http://localhost:5173 ,*, ,http://localhost:4173/');
  it('VI-LOGIC-17: parses the allowlist and drops a wildcard', () => {
    expect(allowed).toEqual(['https://autumhire-ats.vercel.app', 'http://localhost:5173', 'http://localhost:4173']);
    expect(L.parseAllowedOrigins('*')).toEqual([]);
    expect(L.parseAllowedOrigins(undefined)).toEqual([]);
  });

  it('VI-LOGIC-18: echoes an exact match only, never *, and always sends Vary: Origin', () => {
    const ok = L.corsHeaders('http://localhost:5173', allowed);
    expect(ok.allowed).toBe(true);
    expect(ok.headers['Access-Control-Allow-Origin']).toBe('http://localhost:5173');
    expect(ok.headers.Vary).toBe('Origin');
    expect(ok.headers['Access-Control-Allow-Headers']).toBe('authorization, content-type');
    for (const origin of ['https://evil.example', 'http://localhost:5173.evil.example', 'https://autumhire-ats.vercel.app.evil', 'null', '*', undefined]) {
      const r = L.corsHeaders(origin, allowed);
      expect(r.allowed).toBe(false);
      expect(r.headers['Access-Control-Allow-Origin']).toBeUndefined();
      expect(r.headers.Vary).toBe('Origin');
    }
    expect(L.corsHeaders('http://localhost:5173', L.parseAllowedOrigins('*')).allowed).toBe(false);
  });
});

describe('VI-LOGIC invite eligibility (D6)', () => {
  const app = { status: 'applied', candidateId: 'c1', email: 'a@b.co', archived: false };
  it('VI-LOGIC-19: any non-terminal stored status is eligible, "applied" included', () => {
    for (const status of ['applied', 'longlisted', 'shortlisted', 'interview', 'offer']) {
      expect(L.inviteSkipReason({ ...app, status })).toBeNull();
    }
  });

  it('VI-LOGIC-20: terminal statuses, archived files, missing apps and bad emails are skipped by key', () => {
    expect(L.TERMINAL_APPLICATION_STATUSES).toEqual([...VI_TERMINAL_APPLICATION_STATUSES]);
    for (const status of ['hired', 'regretted', 'rejected', 'withdrawn']) {
      expect(L.inviteSkipReason({ ...app, status })).toBe('not-eligible');
    }
    expect(L.inviteSkipReason({ ...app, status: 'New' })).toBeNull(); // a label is not a terminal key
    expect(L.inviteSkipReason({ ...app, archived: true })).toBe('not-eligible');
    expect(L.inviteSkipReason(null)).toBe('not-found');
    expect(L.inviteSkipReason({ ...app, email: '' })).toBe('no-email');
    expect(L.inviteSkipReason({ ...app, email: 'a@b.co\r\nBcc: x@y.z' })).toBe('no-email');
  });

  it('VI-LOGIC-21: an open or submitted invite blocks another; expired and cancelled do not', () => {
    expect(L.isAlreadyInvited([{ status: 'expired' }, { status: 'cancelled' }])).toBe(false);
    for (const status of ['invited', 'opened', 'in-progress', 'submitted']) expect(L.isAlreadyInvited([{ status }])).toBe(true);
  });

  it('VI-LOGIC-22: invite moves the application to interview unless already at interview or offer', () => {
    expect(L.inviteApplicationStatus('shortlisted')).toBe('interview');
    expect(L.inviteApplicationStatus('applied')).toBe('interview');
    expect(L.inviteApplicationStatus('interview')).toBe('interview');
    expect(L.inviteApplicationStatus('offer')).toBe('offer');
  });

  it('VI-LOGIC-23: the kit is re-validated on the server and the snapshot drops rubrics', () => {
    const kit = {
      title: 'Kit',
      retentionDays: 365,
      questions: [
        { id: 'q1', order: 1, text: 'Hi', rubric: 'R1', thinkSeconds: 30, maxSeconds: 120, attemptsAllowed: 1 },
        { id: 'q2', order: 2, text: 'Why?', thinkSeconds: 0, maxSeconds: 30, attemptsAllowed: 3 },
      ],
    };
    expect(L.validateKit(kit)).toEqual([]);
    const { kitSnapshot, rubrics } = L.snapshotKit(kit);
    expect(JSON.stringify(kitSnapshot)).not.toContain('R1');
    expect(rubrics).toEqual({ q1: 'R1', q2: '' });
    expect(L.validateKit({ ...kit, questions: [kit.questions[0], { ...kit.questions[1], id: 'q1' }] })).not.toEqual([]);
    expect(L.validateKit({ ...kit, questions: [{ ...kit.questions[0], id: 'bad/id' }] })).not.toEqual([]);
    expect(L.validateKit({ ...kit, questions: [{ ...kit.questions[0], maxSeconds: 3000 }] })).not.toEqual([]);
    expect(L.validateKit({ ...kit, questions: [{ ...kit.questions[0], attemptsAllowed: 9 }] })).not.toEqual([]);
    expect(L.validateKit({ ...kit, questions: [] })).not.toEqual([]);
  });
});

describe('VI-LOGIC reminders and the sweeper', () => {
  it('VI-LOGIC-24: reminders only for open invites, at most 2, rotating only before recording starts', () => {
    expect(L.reminderDecision({ status: 'invited', remindersSent: 0 })).toEqual({ send: true, rotate: true });
    expect(L.reminderDecision({ status: 'opened', remindersSent: 1 })).toEqual({ send: true, rotate: true });
    expect(L.reminderDecision({ status: 'in-progress', remindersSent: 0 })).toEqual({ send: true, rotate: false });
    expect(L.reminderDecision({ status: 'invited', remindersSent: 2 })).toEqual({ send: false, reason: 'limit-reached' });
    for (const status of ['submitted', 'expired', 'cancelled']) {
      expect(L.reminderDecision({ status, remindersSent: 0 })).toEqual({ send: false, reason: 'not-open' });
    }
  });

  it('VI-LOGIC-32 (audit #9): an invite past its deadline gets no reminder and no resend, even before the sweeper flips it', () => {
    const now = 1_000_000;
    const live = { status: 'opened', remindersSent: 0, resendsUsed: 0, expiresAtMs: now + 1 };
    expect(L.reminderDecision(live, now)).toEqual({ send: true, rotate: true }); // control
    expect(L.resendDecision(live, now)).toEqual({ send: true, rotate: true }); // control
    for (const expiresAtMs of [now, now - 1, 0]) {
      expect(L.reminderDecision({ ...live, expiresAtMs }, now)).toEqual({ send: false, reason: 'not-open' });
      expect(L.resendDecision({ ...live, status: 'in-progress', expiresAtMs }, now)).toEqual({ send: false, reason: 'not-open' });
    }
  });

  it('VI-LOGIC-25: resend-my-link rotates even mid-recording and stops after 3', () => {
    expect(L.resendDecision({ status: 'in-progress', resendsUsed: 2 })).toEqual({ send: true, rotate: true });
    expect(L.resendDecision({ status: 'opened', resendsUsed: 3 })).toEqual({ send: false, reason: 'limit-reached' });
    expect(L.resendDecision({ status: 'submitted', resendsUsed: 0 })).toEqual({ send: false, reason: 'not-open' });
  });

  it('VI-LOGIC-26: automatic reminders at 48 h and 12 h, sharing the cap with staff reminders', () => {
    const H = 3600 * 1000;
    const invitedAtMs = 0;
    const expiresAtMs = 7 * 24 * H;
    const at = (hoursLeft: number, remindersSent: number, status = 'opened') =>
      L.autoReminderDue({ status, remindersSent, invitedAtMs, expiresAtMs, nowMs: expiresAtMs - hoursLeft * H });
    expect(at(49, 0)).toBe(false);
    expect(at(48, 0)).toBe(true);
    expect(at(47, 1)).toBe(false); // already sent the 48 h one (or a staff reminder)
    expect(at(12, 1)).toBe(true);
    expect(at(11, 2)).toBe(false); // cap
    expect(at(12, 0, 'submitted')).toBe(false);
    expect(at(12, 0, 'cancelled')).toBe(false);
    expect(at(0, 0)).toBe(false); // already expired
    // A 1-day invite skips the 48 h reminder it was born inside.
    const short = (hoursLeft: number, sent: number) =>
      L.autoReminderDue({ status: 'invited', remindersSent: sent, invitedAtMs: 0, expiresAtMs: 24 * H, nowMs: 24 * H - hoursLeft * H });
    expect(short(23, 0)).toBe(false);
    expect(short(12, 0)).toBe(true);
  });

  it('VI-LOGIC-27: the sweeper selects open invites past expiry only, never submitted ones', () => {
    const now = 1000;
    const invites = [
      { id: 'a', status: 'invited', expiresAtMs: 999 },
      { id: 'b', status: 'opened', expiresAtMs: 1000 },
      { id: 'c', status: 'in-progress', expiresAtMs: 500 },
      { id: 'd', status: 'submitted', expiresAtMs: 1 },
      { id: 'e', status: 'cancelled', expiresAtMs: 1 },
      { id: 'f', status: 'expired', expiresAtMs: 1 },
      { id: 'g', status: 'invited', expiresAtMs: 1001 },
    ];
    expect(L.selectExpired(invites, now).map((i: { id: string }) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('VI-LOGIC-28: cancel and expiry abort only unfinalized multipart uploads', () => {
    const attempts = [
      att('q1', 1, { multipart: true, uploadId: 'u1', objectKey: 'k1' }),
      att('q1', 2, { multipart: true, uploadId: 'u2', objectKey: 'k2', finalized: true }),
      att('q2', 1, { multipart: false, uploadId: null, objectKey: 'k3' }),
    ];
    expect(L.abortableUploads(attempts)).toEqual([{ objectKey: 'k1', uploadId: 'u1' }]);
  });
});

describe('VI-LOGIC tokens, scorecards and emails', () => {
  it('VI-LOGIC-29: tokens are 43-char base64url, stored only as SHA-256 hex; the bearer parser refuses anything else', () => {
    const t = L.mintToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(L.hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(L.hashToken(t)).not.toContain(t);
    expect(L.parseBearer(`Bearer ${t}`)).toBe(t); // control
    expect(L.parseBearer(t)).toBeNull();
    expect(L.parseBearer(`Basic ${t}`)).toBeNull();
    expect(L.parseBearer(`Bearer ${t}x`)).toBeNull();
    expect(L.parseBearer('Bearer ../../etc')).toBeNull();
    expect(L.parseBearer(undefined)).toBeNull();
    expect(L.hashesEqual(L.hashToken(t), L.hashToken(t))).toBe(true);
    expect(L.hashesEqual(L.hashToken(t), L.hashToken(L.mintToken()))).toBe(false);
  });

  it('VI-LOGIC-30: scorecards accept 1-5 per kit question and 0-100 overall; the caller replaces only their own entry', () => {
    const snap = [{ id: 'q1' }, { id: 'q2' }];
    const good = { perQuestion: [{ questionId: 'q1', score: 5, comments: '' }], overall: 80, recommendation: 'recommended', comments: '', submit: true };
    expect(L.validateScore(good, snap)).toBeNull();
    expect(L.validateScore({ ...good, perQuestion: [{ questionId: 'q9', score: 3, comments: '' }] }, snap)).not.toBeNull();
    expect(L.validateScore({ ...good, perQuestion: [{ questionId: 'q1', score: 6, comments: '' }] }, snap)).not.toBeNull();
    expect(L.validateScore({ ...good, overall: 101 }, snap)).not.toBeNull();
    expect(L.validateScore({ ...good, recommendation: 'maybe' }, snap)).not.toBeNull();
    const scores = L.upsertScore([{ panelistId: 'a', overall: 1 }, { panelistId: 'b', overall: 2 }], { panelistId: 'a', overall: 9 });
    expect(scores).toEqual([{ panelistId: 'b', overall: 2 }, { panelistId: 'a', overall: 9 }]);
  });

  it('VI-LOGIC-31: an in-progress reminder never carries a link; invites escape the staff note', () => {
    const base = { firstName: 'Amina', jobTitle: 'Analyst', companyName: 'Autumhire', expiresAtMs: Date.UTC(2026, 11, 17, 9) };
    const invite = L.buildCandidateEmail({ ...base, kind: 'invite', link: 'https://x.test/vi/abc', message: '<script>x</script>' });
    expect(invite.text).toContain('https://x.test/vi/abc');
    expect(invite.html).toContain('&lt;script&gt;');
    expect(invite.html).not.toContain('<script>');
    const reminder = L.buildCandidateEmail({ ...base, kind: 'in-progress' });
    expect(reminder.text).toContain('Carry on with the link you already have');
    expect(reminder.text).not.toContain('/vi/');
    expect(() => L.buildCandidateEmail({ ...base, kind: 'in-progress', link: 'https://x.test/vi/abc' })).toThrow();
    expect(() => L.buildCandidateEmail({ ...base, kind: 'new-link' })).toThrow();
  });
});

describe('VI3.0 (AC-18): the single-PUT overwrite window', () => {
  it('INT-4 (VI3.0): a single-PUT URL lives for the extended answer cap + 180 s, never more than 900 s', () => {
    expect(L.singlePutTtlSec(30)).toBe(210);
    expect(L.singlePutTtlSec(60)).toBe(240);
    expect(L.singlePutTtlSec(120)).toBe(300);
    expect(L.singlePutTtlSec(300)).toBe(480);
    // Extended time: viStartAnswer passes the already-extended cap.
    expect(L.singlePutTtlSec(L.extendSeconds(300, true))).toBe(630); // 450 + 180
    expect(L.singlePutTtlSec(L.extendSeconds(61, true))).toBe(272); // ceil(91.5) = 92 + 180
    // The cap: never longer than the old flat 900 s.
    expect(L.singlePutTtlSec(720)).toBe(900);
    expect(L.singlePutTtlSec(721)).toBe(900);
    expect(L.singlePutTtlSec(10_000)).toBe(L.URL_TTL_SEC);
    // Nonsense in never yields a negative or NaN expiry.
    expect(L.singlePutTtlSec(Number.NaN)).toBe(180);
    expect(L.singlePutTtlSec(-5)).toBe(180);
  });

  it('INT-4 (VI3.0): playback integrity compares the finalize ETag with HeadObject now', () => {
    expect(L.playbackIntegrity('"abc"', { ETag: '"abc"' })).toBe('ok');
    expect(L.playbackIntegrity('"abc-3"', { ETag: '"abc-3"' })).toBe('ok'); // a completed multipart object
    expect(L.playbackIntegrity('"abc"', { ETag: '"def"' })).toBe('changed'); // overwritten
    expect(L.playbackIntegrity('"abc"', null)).toBe('missing'); // deleted: not reported as tampering
    expect(L.playbackIntegrity('"abc"', {})).toBe('changed'); // no ETag to compare
    expect(L.playbackIntegrity(undefined, { ETag: '"abc"' })).toBe('unverified'); // finalized before VI3.0
    expect(L.playbackIntegrity(null, null)).toBe('unverified');
    expect(L.playbackIntegrity('', { ETag: '' })).toBe('unverified');
  });
});

describe('VI-PARTIAL (AC-19, D-partial 2026-12-11): skipping a used-up question', () => {
  const kit = [
    { id: 'q1', order: 1, attemptsAllowed: 2 },
    { id: 'q2', order: 2, attemptsAllowed: 1 },
  ];
  const att = (questionId: string, attempt: number, extra: Record<string, unknown> = {}) => ({ questionId, attempt, finalized: false, uploadRetries: 0, ...extra });

  it('VI-PARTIAL: a question with an attempt still unissued cannot be skipped (409 attempts_remaining)', () => {
    expect(L.skipDecision(kit, [], [att('q1', 1)], [], 'q1')).toEqual({ kind: 'error', status: 409, code: 'attempts_remaining' });
    expect(L.skipDecision(kit, [], [], [], 'q2')).toEqual({ kind: 'error', status: 409, code: 'attempts_remaining' });
  });
  it('VI-PARTIAL: once every attempt was issued the question can be skipped, pending upload or not', () => {
    expect(L.skipDecision(kit, [], [att('q1', 1), att('q1', 2)], [], 'q1')).toEqual({ kind: 'skip' });
    expect(L.skipDecision(kit, [], [att('q2', 1, { uploadRetries: 2 })], [], 'q2')).toEqual({ kind: 'skip' });
  });
  it('VI-PARTIAL: answered or already marked is a no-op; unknown is 400', () => {
    expect(L.skipDecision(kit, [{ questionId: 'q2' }], [att('q2', 1, { finalized: true })], [], 'q2')).toEqual({ kind: 'kept' });
    expect(L.skipDecision(kit, [], [att('q2', 1)], ['q2'], 'q2')).toEqual({ kind: 'kept' });
    expect(L.skipDecision(kit, [], [], [], 'q9')).toEqual({ kind: 'error', status: 400, code: 'unknown_question' });
  });
  it('VI-PARTIAL: complete when every question is answered or marked; an answer beats a mark', () => {
    expect(L.completionState(kit, [{ questionId: 'q1' }], [])).toMatchObject({ answeredCount: 1, notAnsweredCount: 0, complete: false, allAnswered: false });
    expect(L.completionState(kit, [{ questionId: 'q1' }], ['q2'])).toMatchObject({ answeredCount: 1, notAnsweredCount: 1, totalQuestions: 2, complete: true, allAnswered: false });
    expect(L.completionState(kit, [{ questionId: 'q1' }, { questionId: 'q2' }], ['q2'])).toMatchObject({ notAnsweredCount: 0, complete: true, allAnswered: true });
    expect(L.completionState([], [], [])).toMatchObject({ complete: false });
  });
  it('VI-PARTIAL: session progress reports notAnswered, never for an answered question', () => {
    const p = L.sessionProgress(kit, [{ questionId: 'q1' }], [], ['q1', 'q2']);
    expect(p.map((x: { questionId: string; notAnswered: boolean }) => [x.questionId, x.notAnswered])).toEqual([['q1', false], ['q2', true]]);
    expect(L.partialLabel(4, 5)).toBe('Partial, 4 of 5 answered');
  });
  it('VI-PARTIAL: a score for a question marked not answered is refused', () => {
    const good = { perQuestion: [{ questionId: 'q1', score: 4, comments: '' }], overall: 75, recommendation: 'recommended', comments: '', submit: true };
    expect(L.validateScore(good, kit, ['q2'])).toBeNull(); // positive control
    expect(L.validateScore({ ...good, perQuestion: [...good.perQuestion, { questionId: 'q2', score: 3, comments: '' }] }, kit, ['q2'])).toMatch(/unanswered/);
  });
});

describe('VI5.0 (Maina 2026-12-11): an open invite at its deadline', () => {
  const kit = [
    { id: 'q1', order: 1 },
    { id: 'q2', order: 2 },
    { id: 'q3', order: 3 },
    { id: 'q4', order: 4 },
    { id: 'q5', order: 5 },
  ];
  const ans = (...ids: string[]) => ids.map((questionId) => ({ questionId }));

  it('VI5.0: with at least one answer it is submitted as partial, every unanswered question marked', () => {
    const r = L.expiryDecision(kit, ans('q1', 'q2', 'q4'), []);
    expect(r.kind).toBe('submit-partial');
    expect(r.notAnsweredQuestionIds).toEqual(['q3', 'q5']);
    expect(r.state).toMatchObject({ answeredCount: 3, totalQuestions: 5, complete: true, allAnswered: false });
  });
  it('VI5.0: an earlier mark is kept once, never duplicated, and never for an answered question', () => {
    const r = L.expiryDecision(kit, ans('q1'), ['q2', 'q1']);
    expect(r.notAnsweredQuestionIds).toEqual(['q2', 'q3', 'q4', 'q5']);
    expect(r.state).toMatchObject({ answeredCount: 1, notAnsweredCount: 4, complete: true });
  });
  it('VI5.0: with no answer it expires, as before; an answer to a question not in the kit does not count', () => {
    expect(L.expiryDecision(kit, [], [])).toEqual({ kind: 'expire' });
    expect(L.expiryDecision(kit, [], ['q1'])).toEqual({ kind: 'expire' });
    expect(L.expiryDecision(kit, ans('q9'), [])).toEqual({ kind: 'expire' });
    expect(L.expiryDecision([], [], [])).toEqual({ kind: 'expire' });
  });
  it('VI5.0: the badge says the interview expired before finishing', () => {
    expect(L.partialLabel(3, 5, true)).toBe('Partial: expired before finishing, 3 of 5 answered');
    expect(L.partialLabel(3, 5)).toBe('Partial, 3 of 5 answered');
  });
});

describe('VI-DRAFT (AC-20, D-draft 2026-12-11): a recommendation the reviewer never chose', () => {
  const kit = [{ id: 'q1', order: 1, attemptsAllowed: 1 }];
  const base = { perQuestion: [{ questionId: 'q1', score: 3, comments: '' }], overall: 50, recommendation: 'on-hold', comments: '' };
  it('VI-DRAFT: a draft may carry the placeholder with recommendationChosen false', () => {
    expect(L.validateScore({ ...base, submit: false, recommendationChosen: false }, kit)).toBeNull();
  });
  it('VI-DRAFT: a submit with recommendationChosen false is refused; true or absent passes', () => {
    expect(L.validateScore({ ...base, submit: true, recommendationChosen: false }, kit)).toMatch(/Choose a recommendation/);
    expect(L.validateScore({ ...base, submit: true, recommendationChosen: true }, kit)).toBeNull();
    expect(L.validateScore({ ...base, submit: true }, kit)).toBeNull();
    expect(L.validateScore({ ...base, submit: false, recommendationChosen: 'yes' }, kit)).toMatch(/recommendationChosen/);
  });
});
