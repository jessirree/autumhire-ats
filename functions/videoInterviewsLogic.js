// Video interviews (Wave 1, VI1.2): every decision functions/videoInterviews.js
// makes that needs no I/O. CommonJS with no npm requires, so
// tests/videoInterviewsLogic.test.ts runs under `pnpm test:unit` without
// functions/node_modules. Times are plain milliseconds; the caller converts
// Firestore Timestamps.
//
// The numbers mirror src/lib/videoInterviewPolicy.ts (the client copy) and
// docs/video-interviews/03-api-contract.md "Delta 2026-12-10". A change to one
// side is a contract change to both.
const crypto = require('crypto');

const OPEN_STATUSES = ['invited', 'opened', 'in-progress'];
// AC-4 already-invited: an open or submitted invite blocks a second one for the same job.
const BLOCKING_INVITE_STATUSES = ['invited', 'opened', 'in-progress', 'submitted'];
// D6: by stored key, never by label ('applied' shows as "New").
const TERMINAL_APPLICATION_STATUSES = ['hired', 'regretted', 'rejected', 'withdrawn'];
// DM-7: an invite does not move an application backwards out of these.
const AT_OR_PAST_INTERVIEW = ['interview', 'offer'];

const LIMITS = {
  thinkSeconds: { min: 0, max: 120 },
  maxSeconds: { min: 30, max: 300 },
  attemptsAllowed: { min: 1, max: 3 },
  retentionDays: { min: 30, max: 730 },
  questions: { min: 1, max: 20 },
  titleMax: 120,
  questionTextMax: 1000,
  guidanceMax: 1000,
  rubricMax: 2000,
  invitesPerCall: 100,
  remindersPerCall: 100,
  expiresInDays: { min: 1, max: 30, default: 7 },
  messageMax: 2000,
  remindersMax: 2,
  resendsMax: 3,
  uploadRetriesMax: 2,
  perQuestionScore: { min: 1, max: 5 },
  overallScore: { min: 0, max: 100 },
  commentsMax: 4000,
};

const URL_TTL_SEC = 900;
const PART_SIZE_BYTES = 5 * 1024 * 1024;
const RATE_LIMIT = { max: 8, windowMs: 60 * 1000 };
// AC-7: how far past maxSeconds a reported duration may run (encoder tail).
const DURATION_SLACK_SEC = 5;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
// 32 random bytes, base64url, no padding: exactly 43 characters.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// 03 §3 step 4, exact strings. MediaRecorder reports what isTypeSupported
// accepted, which the recorder picks from this same list (04 §1).
const MIME_EXTENSIONS = {
  'video/webm': 'webm',
  'video/webm;codecs=vp9,opus': 'webm',
  'video/webm;codecs=vp8,opus': 'webm',
  'video/mp4': 'mp4',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2': 'mp4',
  'audio/webm;codecs=opus': 'webm',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
};
const MIME_ALLOWLIST = Object.keys(MIME_EXTENSIONS);

// ── Tokens ───────────────────────────────────────────────────────────

function mintToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Constant-time comparison of two hex digests of equal length. */
function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** The raw token from `Authorization: Bearer <token>`, or null. Malformed tokens never reach a query. */
function parseBearer(header) {
  if (typeof header !== 'string') return null;
  const m = /^Bearer ([^\s]+)$/.exec(header.trim());
  if (!m || !TOKEN_PATTERN.test(m[1])) return null;
  return m[1];
}

// ── Mime, ids, keys ──────────────────────────────────────────────────

function isAllowedMime(mime) {
  return typeof mime === 'string' && Object.prototype.hasOwnProperty.call(MIME_EXTENSIONS, mime);
}

function mimeExtension(mime) {
  return isAllowedMime(mime) ? MIME_EXTENSIONS[mime] : null;
}

function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

/** vi/{interviewId}/{questionId}/a{attempt}.{ext}. Throws rather than build a key from a bad segment. */
function buildObjectKey(interviewId, questionId, attempt, mime) {
  if (!isValidId(interviewId)) throw new Error('invalid interview id for an object key');
  if (!isValidId(questionId)) throw new Error('invalid question id for an object key');
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > LIMITS.attemptsAllowed.max) {
    throw new Error('invalid attempt for an object key');
  }
  const ext = mimeExtension(mime);
  if (!ext) throw new Error('mime type not allowed');
  return `vi/${interviewId}/${questionId}/a${attempt}.${ext}`;
}

// ── Timing ───────────────────────────────────────────────────────────

/** 1.5x accommodation, rounded up. */
function extendSeconds(seconds, extendedTime) {
  return extendedTime ? Math.ceil(seconds * 1.5) : seconds;
}

/** A4: max(3, ceil(maxSeconds x 1.7e6 / 8 / 5 MiB) + 2), on the already-extended maxSeconds. */
function partUrlCount(maxSeconds) {
  return Math.max(3, Math.ceil((maxSeconds * 1.7e6) / 8 / PART_SIZE_BYTES) + 2);
}

/**
 * VI3.0 (AC-18): a single-PUT URL lives only as long as an honest answer
 * needs it: the (already extended) answer cap plus 180 s for the think phase
 * (viStartAnswer is called when the think timer starts) and the hand-off,
 * never more than URL_TTL_SEC. Shorter than the old flat 900 s, so a token
 * holder has far less time to overwrite a finalized answer through it; the
 * ETag check in viPlaybackUrl catches an overwrite inside the window.
 * Multipart part URLs keep URL_TTL_SEC: once CompleteMultipartUpload has run
 * the upload id is gone, so a part URL cannot change the finished object.
 */
const SINGLE_PUT_SLACK_SEC = 180;
function singlePutTtlSec(maxSeconds) {
  const m = Number(maxSeconds);
  const base = Number.isFinite(m) && m > 0 ? m : 0;
  return Math.min(URL_TTL_SEC, Math.ceil(base) + SINGLE_PUT_SLACK_SEC);
}

/**
 * VI3.0 (AC-18): is the object still the one finalize saw? `storedEtag` is
 * the answer's `etag` (HeadObject at finalize); `head` is HeadObject now (null
 * when the object is gone). 'ok'; 'changed' (a different ETag, or none to
 * compare); 'missing' (no object: deleted, e.g. by a retention rule, which is
 * not evidence of tampering and is recorded as such); or 'unverified' for an
 * answer finalized before VI3.0 stored ETags (the caller skips the HEAD).
 */
function playbackIntegrity(storedEtag, head) {
  if (typeof storedEtag !== 'string' || !storedEtag) return 'unverified';
  if (!head) return 'missing';
  if (typeof head.ETag !== 'string') return 'changed';
  return head.ETag === storedEtag ? 'ok' : 'changed';
}

/**
 * D-size (Maina, 2026-12-11): the largest upload an honest answer can make.
 * The time limit the AC-7 check allows (the extended maxSeconds plus the
 * 5 s slack) at double the standard bitrate (1.5 Mbps video + 96 kbps audio,
 * src/lib/videoRecorder/constraints.ts), plus 1 MiB for the container.
 * Shared with the client (videoInterviewPolicy.ts maxUploadBytes).
 */
const UPLOAD_BITS_PER_SECOND = 2 * (1_500_000 + 96_000);
const CONTAINER_ALLOWANCE_BYTES = 1024 * 1024;
function maxUploadBytes(maxSeconds) {
  return Math.ceil(((maxSeconds + DURATION_SLACK_SEC) * UPLOAD_BITS_PER_SECOND) / 8) + CONTAINER_ALLOWANCE_BYTES;
}

/**
 * D-size part 2: what finalize does with the object's real (HeadObject) size.
 * 'missing' for no object or 0 bytes, 'too-large' above maxUploadBytes of the
 * extended cap (the bytes cannot be the answer the client claims), else 'ok'.
 */
function uploadSizeCheck(sizeBytes, maxSeconds) {
  const n = Number(sizeBytes);
  if (!Number.isFinite(n) || n <= 0) return 'missing';
  return n > maxUploadBytes(maxSeconds) ? 'too-large' : 'ok';
}

/**
 * AC-7 cross-check. `maxSeconds` is the extended cap; `startedAtMs` is the
 * attempt's ORIGINAL issue time (an A3 retry never resets it). Returns
 * 'ok' or 'tampered'.
 */
function timingCheck({ durationSec, maxSeconds, startedAtMs, nowMs }) {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 0) return 'tampered';
  if (durationSec > maxSeconds + DURATION_SLACK_SEC) return 'tampered';
  if (nowMs - startedAtMs < durationSec * 0.5 * 1000) return 'tampered';
  return 'ok';
}

/** D3: total of the kept answers, rounded up to whole minutes, at least 1. */
function durationMinutes(answers) {
  const total = (answers || []).reduce((sum, a) => sum + Math.max(0, Number(a.durationSec) || 0), 0);
  return Math.max(1, Math.ceil(total / 60));
}

// ── Attempts (A3, A11) ───────────────────────────────────────────────

function attemptsFor(attempts, questionId) {
  return (attempts || []).filter((a) => a.questionId === questionId);
}

/** attemptsUsed: the highest attempt number issued for the question (0 when none). */
function attemptsUsed(attempts, questionId) {
  return attemptsFor(attempts, questionId).reduce((max, a) => Math.max(max, a.attempt), 0);
}

function latestAttempt(attempts, questionId) {
  const used = attemptsUsed(attempts, questionId);
  return used ? attemptsFor(attempts, questionId).find((a) => a.attempt === used) : null;
}

function attemptsExhausted(attempts, question) {
  return attemptsUsed(attempts, question.id) >= question.attemptsAllowed;
}

/** A3: may `retryOfAttempt` be reissued? Only the latest, unfinalized attempt, fewer than 2 reissues so far. */
function retryAllowed(attempts, questionId, retryOfAttempt) {
  const latest = latestAttempt(attempts, questionId);
  return Boolean(
    latest &&
      latest.attempt === retryOfAttempt &&
      !latest.finalized &&
      (latest.uploadRetries || 0) < LIMITS.uploadRetriesMax
  );
}

/** AC-5 pendingAttempt: the latest attempt if it is unfinalized and still retryable, else null. */
function pendingAttempt(attempts, questionId) {
  const latest = latestAttempt(attempts, questionId);
  return latest && retryAllowed(attempts, questionId, latest.attempt) ? latest.attempt : null;
}

/**
 * The attempt record a reissue writes: the new upload (D-mime: possibly a
 * different mime, so a new key and extension) and the ORIGINAL startedAt
 * (AC-6), so the AC-7 timing check still measures from when recording could
 * first start. D-retry-count: the reissue counts against uploadRetries only
 * when the earlier upload got data into R2 (dataReceived).
 * VER-1 (Delta 2026-12-11b): a reissue with no data is a restart: still free
 * (it never uses a take or an upload retry), but counted in restartCount, so
 * reviewers see it. Every reissue counts exactly once, in one of the two.
 */
function reissuedAttempt(record, upload) {
  return {
    ...record,
    objectKey: upload.objectKey,
    mimeType: upload.mimeType,
    audioOnly: upload.audioOnly,
    lowBandwidth: upload.lowBandwidth,
    multipart: upload.multipart,
    uploadId: upload.uploadId,
    completeTokenHash: upload.completeTokenHash,
    uploadRetries: (record.uploadRetries || 0) + (upload.dataReceived ? 1 : 0),
    restartCount: (record.restartCount || 0) + (upload.dataReceived ? 0 : 1),
    startedAt: record.startedAt,
    finalized: false,
  };
}

/**
 * VER-1: the restarts copied onto a kept answer: every restart of every
 * attempt the server issued for that question, so a restarted take that was
 * then retaken is still shown. Records written before VER-1 count 0.
 */
function answerRestarts(attempts, questionId) {
  return (attempts || [])
    .filter((a) => a.questionId === questionId)
    .reduce((n, a) => n + (Number.isInteger(a.restartCount) && a.restartCount > 0 ? a.restartCount : 0), 0);
}

/**
 * D-retry-count: R2 is probed outside the transaction, so the transaction only
 * trusts the probe if the record is still the upload that was probed. Anything
 * else (no probe, a reissue in between) counts, so a race never hands out a
 * free retry.
 */
function sameUpload(a, b) {
  return Boolean(
    a && b &&
      a.questionId === b.questionId &&
      a.attempt === b.attempt &&
      a.objectKey === b.objectKey &&
      (a.uploadId || null) === (b.uploadId || null) &&
      (a.completeTokenHash || null) === (b.completeTokenHash || null) &&
      (a.uploadRetries || 0) === (b.uploadRetries || 0) &&
      (a.restartCount || 0) === (b.restartCount || 0)
  );
}
function retryCounts(probe, previous) {
  if (!probe || !sameUpload(probe.record, previous)) return true;
  return probe.dataReceived !== false;
}

/**
 * viFinalizeAnswer's decision for one attempt. The pre-check calls it with
 * expected = null; the write transaction calls it again with the record the
 * pre-check saw. A finalized attempt that is the kept answer is 'kept' (200
 * with the counts) in BOTH places: a racing or repeated finalize of the same
 * bytes must never send the client into a re-upload (audit #2). A submitted
 * invite never gets here; the state gate answers it 409 already_submitted.
 * Returns { kind: 'write', record } | { kind: 'kept' } | { kind: 'error', status, code }.
 */
function finalizeDecision(attempts, answers, questionId, attempt, expected) {
  const record = (attempts || []).find((a) => a.questionId === questionId && a.attempt === attempt);
  if (!record) return { kind: 'error', status: 400, code: 'invalid_request' };
  if (record.finalized) {
    const kept = (answers || []).some((a) => a.questionId === questionId && a.attempt === attempt);
    return kept ? { kind: 'kept' } : { kind: 'error', status: 400, code: 'invalid_request' };
  }
  // A retry issued since the pre-check: the bytes it confirmed are not the current upload.
  if (expected && !sameUpload(record, expected)) {
    return { kind: 'error', status: 409, code: 'upload_missing' };
  }
  return { kind: 'write', record };
}

// ── Rate limit (A11): fixed one-minute window ────────────────────────

/** `window` is { windowStartMs, count } or null. Returns whether this call is allowed and the window to store. */
function rateWindowDecision(window, nowMs) {
  const fresh = !window || nowMs - window.windowStartMs >= RATE_LIMIT.windowMs || nowMs < window.windowStartMs;
  const current = fresh ? { windowStartMs: nowMs, count: 0 } : window;
  if (current.count >= RATE_LIMIT.max) return { allowed: false, next: current };
  return { allowed: true, next: { windowStartMs: current.windowStartMs, count: current.count + 1 } };
}

// ── CORS ─────────────────────────────────────────────────────────────

/** VI_ALLOWED_ORIGINS, comma-separated. A '*' entry is dropped: these endpoints take a bearer credential. */
function parseAllowedOrigins(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s && s !== '*' && /^https?:\/\/[^\s/]+$/.test(s));
}

/**
 * Headers for one request. Exact match only; never '*'. `Vary: Origin` always,
 * so a cache never serves one origin's answer to another.
 */
function corsHeaders(origin, allowed) {
  const headers = { Vary: 'Origin' };
  const ok = typeof origin === 'string' && allowed.includes(origin);
  if (ok) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'authorization, content-type';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Max-Age'] = '600';
  }
  return { allowed: ok, headers };
}

// ── Invites ──────────────────────────────────────────────────────────

const EMAIL = /^[^\s@,;<>"\r\n]+@[^\s@,;<>"\r\n]+\.[^\s@,;<>"\r\n]+$/;

/** null when the application can be invited, else the AC-4 skip reason. */
function inviteSkipReason(app) {
  if (!app) return 'not-found';
  if (app.archived || TERMINAL_APPLICATION_STATUSES.includes(app.status)) return 'not-eligible';
  if (typeof app.candidateId !== 'string' || !app.candidateId) return 'not-eligible';
  if (typeof app.email !== 'string' || !EMAIL.test(app.email.trim())) return 'no-email';
  return null;
}

function isAlreadyInvited(existing) {
  return (existing || []).some((inv) => BLOCKING_INVITE_STATUSES.includes(inv.status));
}

/** DM-7: the status an invite leaves the application at. */
function inviteApplicationStatus(current) {
  return AT_OR_PAST_INTERVIEW.includes(current) ? current : 'interview';
}

/** Server copy of validateVideoKit (src/lib/videoInterviewPolicy.ts). Empty means valid. */
function validateKit(kit) {
  const problems = [];
  if (!kit || typeof kit !== 'object') return ['kit missing'];
  const title = typeof kit.title === 'string' ? kit.title.trim() : '';
  if (!title || title.length > LIMITS.titleMax) problems.push('title');
  const qs = Array.isArray(kit.questions) ? kit.questions : [];
  if (qs.length < LIMITS.questions.min || qs.length > LIMITS.questions.max) problems.push('question count');
  const inRange = (n, r) => Number.isInteger(n) && n >= r.min && n <= r.max;
  if (kit.retentionDays !== undefined && !inRange(kit.retentionDays, LIMITS.retentionDays)) problems.push('retentionDays');
  const ids = new Set();
  qs.forEach((q, i) => {
    const n = i + 1;
    if (!q || typeof q !== 'object') return problems.push(`question ${n}`);
    if (!isValidId(q.id)) problems.push(`question ${n} id`);
    else if (ids.has(q.id)) problems.push(`question ${n} duplicate id`);
    ids.add(q.id);
    if (typeof q.text !== 'string' || !q.text.trim() || q.text.length > LIMITS.questionTextMax) problems.push(`question ${n} text`);
    if (q.guidance != null && (typeof q.guidance !== 'string' || q.guidance.length > LIMITS.guidanceMax)) problems.push(`question ${n} guidance`);
    if (q.rubric != null && (typeof q.rubric !== 'string' || q.rubric.length > LIMITS.rubricMax)) problems.push(`question ${n} rubric`);
    if (!inRange(q.thinkSeconds, LIMITS.thinkSeconds)) problems.push(`question ${n} thinkSeconds`);
    if (!inRange(q.maxSeconds, LIMITS.maxSeconds)) problems.push(`question ${n} maxSeconds`);
    if (!inRange(q.attemptsAllowed, LIMITS.attemptsAllowed)) problems.push(`question ${n} attemptsAllowed`);
  });
  return problems;
}

/** DM-2: the frozen, rubric-free snapshot and the rubrics that go to staff/review. */
function snapshotKit(kit) {
  const sorted = [...kit.questions].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const kitSnapshot = sorted.map((q, i) => ({
    id: q.id,
    order: i + 1,
    text: q.text.trim(),
    guidance: typeof q.guidance === 'string' ? q.guidance.trim() : '',
    thinkSeconds: q.thinkSeconds,
    maxSeconds: q.maxSeconds,
    attemptsAllowed: q.attemptsAllowed,
  }));
  const rubrics = {};
  for (const q of sorted) rubrics[q.id] = typeof q.rubric === 'string' ? q.rubric.trim() : '';
  return { kitSnapshot, rubrics };
}

// ── viSession payload (AC-5) ─────────────────────────────────────────

/** Whitelisted fields only, times already extended. Never a rubric, whatever the stored snapshot holds. */
function sessionQuestions(kitSnapshot, extendedTime) {
  return [...(kitSnapshot || [])]
    .sort((a, b) => a.order - b.order)
    .map((q) => ({
      id: q.id,
      order: q.order,
      text: q.text,
      ...(typeof q.guidance === 'string' && q.guidance ? { guidance: q.guidance } : {}),
      thinkSeconds: extendSeconds(q.thinkSeconds, extendedTime),
      maxSeconds: extendSeconds(q.maxSeconds, extendedTime),
      attemptsAllowed: q.attemptsAllowed,
    }));
}

function sessionProgress(kitSnapshot, answers, attempts, notAnsweredQuestionIds) {
  const answered = new Set((answers || []).map((a) => a.questionId));
  const notAnswered = new Set(notAnsweredQuestionIds || []);
  return [...(kitSnapshot || [])]
    .sort((a, b) => a.order - b.order)
    .map((q) => ({
      questionId: q.id,
      answered: answered.has(q.id),
      // D-partial (Maina, 2026-12-11): the candidate used every attempt and moved on.
      notAnswered: !answered.has(q.id) && notAnswered.has(q.id),
      attemptsUsed: attemptsUsed(attempts, q.id),
      pendingAttempt: pendingAttempt(attempts, q.id),
    }));
}

// ── Partial interviews (D-partial, Maina 2026-12-11; 03 AC-19) ──────

/**
 * Where the interview stands: a question is resolved when it has an answer
 * or is marked not answered. `complete` (every question resolved) is what
 * submits the interview, from viFinalizeAnswer or viSkipQuestion.
 */
function completionState(kitSnapshot, answers, notAnsweredQuestionIds) {
  const answered = new Set((answers || []).map((a) => a.questionId));
  const notAnswered = new Set(notAnsweredQuestionIds || []);
  const kit = kitSnapshot || [];
  const answeredCount = kit.filter((q) => answered.has(q.id)).length;
  const notAnsweredCount = kit.filter((q) => !answered.has(q.id) && notAnswered.has(q.id)).length;
  const totalQuestions = kit.length;
  return {
    answeredCount,
    notAnsweredCount,
    totalQuestions,
    allAnswered: totalQuestions > 0 && answeredCount === totalQuestions,
    complete: totalQuestions > 0 && answeredCount + notAnsweredCount === totalQuestions,
  };
}

/**
 * viSkipQuestion: may the candidate move on from `questionId` without an
 * answer? Only once every attempt the kit allows has been issued (the
 * server's count, never the client's): a question with attempts left must
 * be recorded. Answered or already marked: nothing to change.
 */
function skipDecision(kitSnapshot, answers, attempts, notAnsweredQuestionIds, questionId) {
  const question = (kitSnapshot || []).find((q) => q.id === questionId);
  if (!question) return { kind: 'error', status: 400, code: 'unknown_question' };
  if ((answers || []).some((a) => a.questionId === questionId)) return { kind: 'kept' };
  if ((notAnsweredQuestionIds || []).includes(questionId)) return { kind: 'kept' };
  if (!attemptsExhausted(attempts, question)) return { kind: 'error', status: 409, code: 'attempts_remaining' };
  return { kind: 'skip' };
}

/**
 * "Partial, 4 of 5 answered": the staff badge and notification wording.
 * VI5.0: an interview submitted by its deadline reads "Partial: expired
 * before finishing, 3 of 5 answered".
 */
function partialLabel(answeredCount, totalQuestions, expiredBeforeFinishing = false) {
  if (expiredBeforeFinishing) return `Partial: expired before finishing, ${answeredCount} of ${totalQuestions} answered`;
  return `Partial, ${answeredCount} of ${totalQuestions} answered`;
}

/**
 * VI5.0 (Maina, 2026-12-11): what happens to an open invite at its
 * deadline. With at least one kept answer it is submitted as partial, every
 * question without an answer marked not answered; with none it expires as
 * before. Only answers to kit questions count.
 */
function expiryDecision(kitSnapshot, answers, notAnsweredQuestionIds) {
  const kit = kitSnapshot || [];
  const answered = new Set((answers || []).map((a) => a.questionId));
  if (!kit.some((q) => answered.has(q.id))) return { kind: 'expire' };
  const marked = new Set(notAnsweredQuestionIds || []);
  const notAnswered = [
    ...(notAnsweredQuestionIds || []).filter((id) => !answered.has(id)),
    ...kit.filter((q) => !answered.has(q.id) && !marked.has(q.id)).map((q) => q.id),
  ];
  return { kind: 'submit-partial', notAnsweredQuestionIds: notAnswered, state: completionState(kit, answers, notAnswered) };
}

function firstName(name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  return first || 'there';
}

// ── Reminders and the sweeper ────────────────────────────────────────

/**
 * Open and not yet past its deadline. The sweeper flips an expired invite
 * only hourly; until then the stored status still says open, so the deadline
 * is checked here too (a rotated link to a dead invite is worse than none).
 */
function isOpenAt(invite, nowMs) {
  if (!OPEN_STATUSES.includes(invite.status)) return false;
  const exp = Number(invite.expiresAtMs);
  return !(typeof nowMs === 'number' && Number.isFinite(exp) && nowMs >= exp);
}

/** viSendReminder / sweeper: 'not-open', 'limit-reached', or what to send (rotate only before recording starts). */
function reminderDecision(invite, nowMs) {
  if (!isOpenAt(invite, nowMs)) return { send: false, reason: 'not-open' };
  if ((invite.remindersSent || 0) >= LIMITS.remindersMax) return { send: false, reason: 'limit-reached' };
  return { send: true, rotate: invite.status === 'invited' || invite.status === 'opened' };
}

/** viResendMyLink: always rotates (the candidate asked), at most 3, open invites only. */
function resendDecision(invite, nowMs) {
  if (!isOpenAt(invite, nowMs)) return { send: false, reason: 'not-open' };
  if ((invite.resendsUsed || 0) >= LIMITS.resendsMax) return { send: false, reason: 'limit-reached' };
  return { send: true, rotate: true };
}

const REMINDER_HOURS = [48, 12];

/**
 * Sweeper: is an automatic reminder due now? One per threshold (48 h, 12 h
 * before expiry) that has been reached, counting only thresholds the invite
 * existed before (a 1-day invite gets no "48 h left" reminder an hour after
 * it was sent). Staff reminders count towards the same total and the same cap.
 */
function autoReminderDue({ status, remindersSent, invitedAtMs, expiresAtMs, nowMs }) {
  if (!OPEN_STATUSES.includes(status)) return false;
  if (nowMs >= expiresAtMs) return false;
  const sent = remindersSent || 0;
  if (sent >= LIMITS.remindersMax) return false;
  const wanted = REMINDER_HOURS.filter((h) => {
    const at = expiresAtMs - h * 3600 * 1000;
    return nowMs >= at && invitedAtMs <= at;
  }).length;
  return sent < wanted;
}

function shouldExpire({ status, expiresAtMs }, nowMs) {
  return OPEN_STATUSES.includes(status) && nowMs >= expiresAtMs;
}

/** The sweeper's selection: open and past expiry; never submitted, cancelled or already expired. */
function selectExpired(invites, nowMs) {
  return (invites || []).filter((inv) => shouldExpire(inv, nowMs));
}

/** Unfinalized multipart uploads to abort on cancel or expiry. */
function abortableUploads(attempts) {
  return (attempts || [])
    .filter((a) => a.multipart && a.uploadId && !a.finalized)
    .map((a) => ({ objectKey: a.objectKey, uploadId: a.uploadId }));
}

// ── Scorecards (AC-9) ────────────────────────────────────────────────

/** null when valid, else a sentence for invalid-argument. */
function validateScore(req, kitSnapshot, notAnsweredQuestionIds) {
  if (!req || typeof req !== 'object') return 'Missing scorecard.';
  const kitSize = (kitSnapshot || []).length;
  const ids = new Set((kitSnapshot || []).map((q) => q.id));
  // A question marked not answered has nothing to score (D-partial).
  for (const id of notAnsweredQuestionIds || []) ids.delete(id);
  if (!Array.isArray(req.perQuestion) || req.perQuestion.length > kitSize) return 'perQuestion must list the kit questions.';
  const seen = new Set();
  for (const p of req.perQuestion) {
    if (!p || typeof p !== 'object' || !ids.has(p.questionId) || seen.has(p.questionId)) return 'perQuestion has an unknown, unanswered or repeated question.';
    seen.add(p.questionId);
    const r = LIMITS.perQuestionScore;
    if (!Number.isInteger(p.score) || p.score < r.min || p.score > r.max) return `Each question score must be ${r.min} to ${r.max}.`;
    if (typeof p.comments !== 'string' || p.comments.length > LIMITS.commentsMax) return 'Question comments are too long.';
  }
  const o = LIMITS.overallScore;
  if (typeof req.overall !== 'number' || !Number.isFinite(req.overall) || req.overall < o.min || req.overall > o.max) {
    return `Overall must be ${o.min} to ${o.max}.`;
  }
  if (!['recommended', 'not-recommended', 'on-hold'].includes(req.recommendation)) return 'Unknown recommendation.';
  if (typeof req.comments !== 'string' || req.comments.length > LIMITS.commentsMax) return 'Comments are too long.';
  if (typeof req.submit !== 'boolean') return 'submit must be true or false.';
  // D-draft (Maina, 2026-12-11): a draft saved before the reviewer chose a
  // recommendation still carries one (the field is required) but says so,
  // and that placeholder can never be submitted.
  if (req.recommendationChosen !== undefined && typeof req.recommendationChosen !== 'boolean') return 'recommendationChosen must be true or false.';
  if (req.submit && req.recommendationChosen === false) return 'Choose a recommendation before submitting.';
  return null;
}

/** Replaces the caller's own entry (keyed by uid), keeping everyone else's. */
function upsertScore(scores, entry) {
  return [...(scores || []).filter((s) => s.panelistId !== entry.panelistId), entry];
}

// ── Email bodies ─────────────────────────────────────────────────────

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDeadline(ms) {
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(new Date(ms));
  return `${when} (Nairobi time)`;
}

/**
 * kind: 'invite' | 'new-link' (reminder or resend that rotated the token) |
 * 'in-progress' (reminder with no link). `link` is required except for
 * 'in-progress', which must never carry one.
 */
function buildCandidateEmail({ kind, firstName: name, jobTitle, companyName, link, expiresAtMs, message }) {
  if (kind !== 'in-progress' && !link) throw new Error('a link is required for this email');
  if (kind === 'in-progress' && link) throw new Error('an in-progress reminder never carries a link');
  const deadline = formatDeadline(expiresAtMs);
  const subject =
    kind === 'invite'
      ? `Video interview: ${jobTitle}`
      : kind === 'new-link'
        ? `Your video interview link: ${jobTitle}`
        : `Reminder: finish your video interview for ${jobTitle}`;
  const lines = [`Hello ${name},`, ''];
  if (kind === 'invite') {
    lines.push(`${companyName} invites you to record a short video interview for ${jobTitle}.`);
    lines.push('You answer a few questions on camera, in your own time, on a phone or a computer.');
  } else if (kind === 'new-link') {
    lines.push(`Here is a new link to your video interview for ${jobTitle}.`);
    lines.push('Any earlier link we sent you no longer works.');
  } else {
    lines.push(`This is a reminder to finish your video interview for ${jobTitle}.`);
    lines.push('Carry on with the link you already have. If you have lost it, sign in to your Autumhire account and use "Send me my link again".');
  }
  lines.push('', `Please finish by ${deadline}.`);
  if (link) lines.push('', `Start here: ${link}`, '', 'This link is personal to you. Do not share it.');
  if (message && kind === 'invite') lines.push('', `A note from the hiring team: ${message}`);
  lines.push('', companyName);
  const text = lines.join('\n');

  const p = (s) => `<p style="color:#2C3E50;white-space:pre-wrap;">${escapeHtml(s)}</p>`;
  const htmlParts = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;">',
    `<h2 style="color:#2C3E50;margin-top:0;">${escapeHtml(subject)}</h2>`,
    p(`Hello ${name},`),
  ];
  if (kind === 'invite') {
    htmlParts.push(p(`${companyName} invites you to record a short video interview for ${jobTitle}.`));
    htmlParts.push(p('You answer a few questions on camera, in your own time, on a phone or a computer.'));
  } else if (kind === 'new-link') {
    htmlParts.push(p(`Here is a new link to your video interview for ${jobTitle}.`));
    htmlParts.push(p('Any earlier link we sent you no longer works.'));
  } else {
    htmlParts.push(p(`This is a reminder to finish your video interview for ${jobTitle}.`));
    htmlParts.push(p('Carry on with the link you already have. If you have lost it, sign in to your Autumhire account and use "Send me my link again".'));
  }
  htmlParts.push(p(`Please finish by ${deadline}.`));
  if (link) {
    htmlParts.push(
      `<p><a href="${escapeHtml(link)}" style="background:#C75B39;color:#FFFFFF;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">Start the video interview</a></p>`
    );
    htmlParts.push(`<p style="color:#7C7269;font-size:12px;">Or paste this link into your browser: ${escapeHtml(link)}<br>This link is personal to you. Do not share it.</p>`);
  }
  if (message && kind === 'invite') htmlParts.push(p(`A note from the hiring team: ${message}`));
  htmlParts.push(`<p style="color:#7C7269;font-size:12px;margin-top:32px;">${escapeHtml(companyName)}</p>`, '</div>');
  return { subject, text, html: htmlParts.join('') };
}

module.exports = {
  OPEN_STATUSES,
  BLOCKING_INVITE_STATUSES,
  TERMINAL_APPLICATION_STATUSES,
  LIMITS,
  URL_TTL_SEC,
  PART_SIZE_BYTES,
  RATE_LIMIT,
  MIME_ALLOWLIST,
  mintToken,
  hashToken,
  hashesEqual,
  parseBearer,
  isAllowedMime,
  mimeExtension,
  isValidId,
  buildObjectKey,
  extendSeconds,
  partUrlCount,
  singlePutTtlSec,
  playbackIntegrity,
  maxUploadBytes,
  uploadSizeCheck,
  timingCheck,
  durationMinutes,
  attemptsUsed,
  latestAttempt,
  attemptsExhausted,
  retryAllowed,
  pendingAttempt,
  reissuedAttempt,
  sameUpload,
  answerRestarts,
  retryCounts,
  finalizeDecision,
  rateWindowDecision,
  parseAllowedOrigins,
  corsHeaders,
  inviteSkipReason,
  isAlreadyInvited,
  inviteApplicationStatus,
  validateKit,
  snapshotKit,
  sessionQuestions,
  sessionProgress,
  completionState,
  skipDecision,
  partialLabel,
  expiryDecision,
  firstName,
  reminderDecision,
  resendDecision,
  autoReminderDue,
  shouldExpire,
  selectExpired,
  abortableUploads,
  validateScore,
  upsertScore,
  escapeHtml,
  buildCandidateEmail,
};
