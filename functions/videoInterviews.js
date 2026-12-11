// Video interviews, Wave 1 (VI1.3): every Cloud Function in
// docs/video-interviews/03-api-contract.md and its "Delta 2026-12-10"
// (AC-1 to AC-11). Pure decisions live in videoInterviewsLogic.js.
//
// Hard rules kept here (CLAUDE.md "Active work: Video Interviews"):
// - Video bytes never pass through this code: the browser PUTs to R2 with a
//   presigned URL and reviewers GET with a 900 s signed URL.
// - The raw token exists only in the candidate's email. Firestore holds its
//   SHA-256 (tokenHash). No token, presigned URL or R2 credential is ever
//   logged, stored or returned anywhere else; logs name the interview id and
//   question id only.
// - VideoInterviews is written only here, and every count the client could
//   abuse (attempts, rate window, reminders, resends) changes inside a
//   transaction with the check that reads it (AC-11).
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  ListPartsCommand,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { sendMail } = require('./mail');
const L = require('./videoInterviewsLogic');

const REGION = 'us-central1';
const R2_ACCESS_KEY_ID = defineSecret('R2_ACCESS_KEY_ID');
const R2_SECRET_ACCESS_KEY = defineSecret('R2_SECRET_ACCESS_KEY');
const SMTP_PASSWORD = defineSecret('SMTP_PASSWORD');
const R2_SECRETS = [R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY];

const INTERVIEWS = 'VideoInterviews';
const STAFF_ROLES = ['admin', 'recruiter', 'hiring-manager'];
const INVITER_ROLES = ['admin', 'recruiter'];
const DAY_MS = 24 * 3600 * 1000;
const SYSTEM_ACTOR = { id: 'system:vi-sweeper', name: 'Scheduled video interview sweep' };
/** VI5.0 audit #4: a deadline met by the candidate's own call (viSession, viStartAnswer, viSkipQuestion, viFinalizeAnswer) rather than the sweep. */
const DEADLINE_ACTOR = { id: 'system:vi-deadline', name: 'Video interview deadline' };
const DENIED = 'This account cannot do that.';

const db = () => getFirestore();
const now = () => FieldValue.serverTimestamp();

function toMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts instanceof Date) return ts.getTime();
  return Number(ts) || 0;
}

/** The invite with its deadline in milliseconds, for the pure decisions in videoInterviewsLogic.js. */
function withDeadline(d) {
  return { ...d, expiresAtMs: toMs(d.expiresAt) };
}

function appBaseUrl() {
  return String(process.env.APP_BASE_URL || '').replace(/\/+$/, '');
}

function companyName() {
  return process.env.VI_COMPANY_NAME || 'Autumhire';
}

/** For logs: drop anything URL-shaped from an error message, so a signed URL can never reach a log line. */
function safeError(err) {
  return {
    name: err?.name,
    code: err?.code ?? err?.$metadata?.httpStatusCode,
    message: String(err?.message || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300),
  };
}

// ── R2 ───────────────────────────────────────────────────────────────

let s3;
function r2() {
  if (s3) return s3;
  const account = process.env.R2_ACCOUNT_ID || '';
  // The account id becomes the endpoint host; refuse anything that is not one.
  if (!/^[a-f0-9]{32}$/.test(account)) throw new Error('R2_ACCOUNT_ID is not set or malformed');
  s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID.value(),
      secretAccessKey: R2_SECRET_ACCESS_KEY.value(),
    },
    // SDK >= 3.729 otherwise adds CRC32 checksum parameters to presigned URLs,
    // which a browser PUT cannot satisfy and R2 does not need.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return s3;
}

function bucket() {
  const b = process.env.R2_BUCKET;
  if (!b) throw new Error('R2_BUCKET is not set');
  return b;
}

/**
 * Single PUT. The presigner treats content-type as unsignable by default; signing it is what binds the mime.
 * VI3.0: expires after singlePutTtlSec(extended maxSeconds), not a flat 900 s (AC-18).
 */
function presignPut(key, mimeType, expiresIn) {
  return getSignedUrl(r2(), new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: mimeType }), {
    expiresIn,
    signableHeaders: new Set(['content-type']),
  });
}

function presignPart(key, uploadId, partNumber) {
  return getSignedUrl(r2(), new UploadPartCommand({ Bucket: bucket(), Key: key, UploadId: uploadId, PartNumber: partNumber }), {
    expiresIn: L.URL_TTL_SEC,
  });
}

function presignGet(key, mimeType) {
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: bucket(), Key: key, ResponseContentType: mimeType }), {
    expiresIn: L.URL_TTL_SEC,
  });
}

async function createMultipart(key, mimeType) {
  const out = await r2().send(new CreateMultipartUploadCommand({ Bucket: bucket(), Key: key, ContentType: mimeType }));
  if (!out.UploadId) throw new Error('R2 returned no upload id');
  return out.UploadId;
}

async function headObject(key) {
  try {
    return await r2().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
  } catch (err) {
    if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

/** Best effort: a failed abort leaves an incomplete upload that R2's lifecycle removes; it never blocks the caller. */
async function abortUpload(interviewId, key, uploadId) {
  try {
    await r2().send(new AbortMultipartUploadCommand({ Bucket: bucket(), Key: key, UploadId: uploadId }));
  } catch (err) {
    if (err?.name === 'NoSuchUpload') return;
    console.error('vi: abort multipart failed', { interviewId, ...safeError(err) });
  }
}

/**
 * D-retry-count: did this upload get any bytes into R2? Multipart: at least
 * one part on the upload id, or, once completed or gone, an object at the
 * key. Single PUT: an object of more than 0 bytes. A probe that fails counts
 * as yes, so an R2 error never hands out a free retry.
 */
async function uploadReceivedData(interviewId, record) {
  try {
    if (record.multipart && record.uploadId) {
      try {
        const out = await r2().send(new ListPartsCommand({ Bucket: bucket(), Key: record.objectKey, UploadId: record.uploadId, MaxParts: 1 }));
        if ((out.Parts || []).length > 0) return true;
      } catch (err) {
        if (err?.name !== 'NoSuchUpload') throw err;
      }
    }
    const head = await headObject(record.objectKey);
    return Boolean(head && Number(head.ContentLength) > 0);
  } catch (err) {
    console.error('vi: upload probe failed, counting the retry', { interviewId, questionId: record.questionId, ...safeError(err) });
    return true;
  }
}

/** Best effort, like abortUpload: logged, never thrown. */
async function deleteObject(interviewId, key) {
  try {
    await r2().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
  } catch (err) {
    console.error('vi: delete object failed', { interviewId, ...safeError(err) });
  }
}

async function abortUnfinalized(interviewId, attempts) {
  for (const u of L.abortableUploads(attempts)) await abortUpload(interviewId, u.objectKey, u.uploadId);
}

// ── Firestore document shapes shared with src/services ───────────────

/** auditService.auditEntryFields, field for field. */
function auditFields(actor, action, entityId, detail) {
  return {
    actorId: actor.id,
    actorName: actor.name,
    action,
    entity: 'VideoInterview',
    entityId,
    detail: detail || '',
    at: now(),
  };
}

/**
 * notificationService.notify, field for field. `direct: true` marks a row
 * whose email this function already sent itself (AC-3): emailStatus is set,
 * so deliverNotificationEmail (outbox.js) leaves it alone and the candidate
 * never gets a second, linkless email.
 */
function notificationFields({ userId, title, body, type, relatedId, createdById, direct }) {
  return {
    userId,
    title,
    body,
    type,
    relatedId,
    createdById,
    read: false,
    createdAt: now(),
    ...(direct ? { emailStatus: 'skipped', emailSkipReason: 'sent-directly' } : {}),
  };
}

// ── Token endpoints (viSession, viStartAnswer, viFinalizeAnswer) ─────

class ViError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function send(res, status, body) {
  res.status(status).json(body);
}

/**
 * CORS, method, bearer token and error mapping for the three token
 * endpoints. A token that does not resolve to exactly one invite is a flat
 * 401 {"error":"unauthorized"}, whatever the reason.
 */
function tokenEndpoint(name, method, handler) {
  // cors: false is explicit on purpose. Without it the Functions emulator (its
  // enableCors debug feature) wraps the handler in cors({ origin: true }),
  // which echoes ANY origin and answers preflight before this code runs.
  return onRequest({ region: REGION, secrets: R2_SECRETS, timeoutSeconds: 60, cors: false }, async (req, res) => {
    const cors = L.corsHeaders(req.get('origin'), L.parseAllowedOrigins(process.env.VI_ALLOWED_ORIGINS));
    res.set(cors.headers);
    res.set('Cache-Control', 'no-store');
    // A browser page from any other origin gets nothing, preflight included.
    if (req.get('origin') && !cors.allowed) return send(res, 403, { error: 'unauthorized' });
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== method) return send(res, 400, { error: 'invalid_request' });

    const token = L.parseBearer(req.get('authorization'));
    if (!token) return send(res, 401, { error: 'unauthorized' });
    const tokenHash = L.hashToken(token);
    const ctx = { interviewId: null, questionId: null };
    try {
      const found = await db().collection(INTERVIEWS).where('tokenHash', '==', tokenHash).limit(2).get();
      if (found.size !== 1) return send(res, 401, { error: 'unauthorized' });
      const ref = found.docs[0].ref;
      ctx.interviewId = ref.id;
      const body = method === 'POST' ? req.body : undefined;
      const out = await handler({ ref, tokenHash, body, ctx });
      return send(res, 200, out);
    } catch (err) {
      if (err instanceof ViError) return send(res, err.status, { error: err.code });
      console.error(`${name}: server error`, { interviewId: ctx.interviewId, questionId: ctx.questionId, ...safeError(err) });
      return send(res, 500, { error: 'server_error' });
    }
  });
}

/**
 * Common state gate, run inside a transaction. Returns 'expire' when an open
 * invite has passed its deadline (the caller writes the status, then answers
 * 410 after aborting uploads).
 */
function gate(d, tokenHash, { allowSubmitted }) {
  if (!d || !L.hashesEqual(d.tokenHash, tokenHash)) throw new ViError(401, 'unauthorized');
  if (d.status === 'cancelled') throw new ViError(409, 'cancelled');
  if (d.status === 'expired') throw new ViError(410, 'expired');
  if (d.status === 'submitted') {
    if (allowSubmitted) return 'ok';
    throw new ViError(409, 'already_submitted');
  }
  if (L.shouldExpire({ status: d.status, expiresAtMs: toMs(d.expiresAt) }, Date.now())) return 'expire';
  return 'ok';
}

function sessionPayload(id, d, status) {
  return {
    interviewId: id,
    jobTitle: d.jobTitle || '',
    companyName: companyName(),
    candidateFirstName: L.firstName(d.candidateName),
    status,
    expiresAt: new Date(toMs(d.expiresAt)).toISOString(),
    extendedTime: Boolean(d.extendedTime),
    practiceEnabled: d.practiceEnabled !== false,
    allowAudioOnly: d.allowAudioOnly !== false,
    questions: L.sessionQuestions(d.kitSnapshot, Boolean(d.extendedTime)),
    progress: L.sessionProgress(d.kitSnapshot, d.answers, d.attempts, d.notAnsweredQuestionIds),
  };
}

// AC-5. First open stamps openedAt; a past deadline flips to expired (410).
const viSession = tokenEndpoint('viSession', 'GET', async ({ ref, tokenHash }) => {
  const r = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    const g = gate(d, tokenHash, { allowSubmitted: true });
    if (g === 'expire') {
      await expireOrSubmitPartial(tx, ref, d);
      return { expired: true, d };
    }
    let status = d.status;
    if (status === 'invited') {
      tx.update(ref, { status: 'opened', openedAt: now(), updatedAt: now() });
      status = 'opened';
    }
    return { d, status };
  });
  if (r.expired) {
    await abortUnfinalized(ref.id, r.d.attempts);
    throw new ViError(410, 'expired');
  }
  return sessionPayload(ref.id, r.d, r.status);
});

function parseStart(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  const bool = (v) => typeof v === 'boolean';
  if (
    !b ||
    !L.isValidId(b.questionId) ||
    typeof b.mimeType !== 'string' ||
    b.mimeType.length > 100 ||
    !bool(b.audioOnly) ||
    !bool(b.lowBandwidth) ||
    !bool(b.multipart)
  ) {
    throw new ViError(400, 'invalid_request');
  }
  const retry = b.retryOfAttempt;
  if (retry !== undefined && retry !== null && !(Number.isInteger(retry) && retry >= 1 && retry <= L.LIMITS.attemptsAllowed.max)) {
    throw new ViError(400, 'invalid_request');
  }
  return {
    questionId: b.questionId,
    mimeType: b.mimeType,
    audioOnly: b.audioOnly,
    lowBandwidth: b.lowBandwidth,
    multipart: b.multipart,
    retryOfAttempt: retry === undefined || retry === null ? null : retry,
  };
}

// AC-6. Attempts, the rate window, A3 retries and status all change in one
// transaction. A multipart upload is created inside it (once per key per
// call, reused if the transaction retries) and any upload left unused is
// aborted afterwards.
const viStartAnswer = tokenEndpoint('viStartAnswer', 'POST', async ({ ref, tokenHash, body, ctx }) => {
  const req = parseStart(body);
  ctx.questionId = req.questionId;

  // D-retry-count: probe R2 for the earlier upload before the transaction
  // (network calls stay out of it). Only for a retry the transaction is likely
  // to allow, within the rate limit, so the probe cannot be used to spam R2.
  let probe = null;
  if (req.retryOfAttempt !== null) {
    const pre = await ref.get();
    const p = pre.exists ? pre.data() : null;
    const w = p && p.rateWindow ? { windowStartMs: toMs(p.rateWindow.windowStart), count: p.rateWindow.count || 0 } : null;
    if (
      p &&
      L.hashesEqual(p.tokenHash, tokenHash) &&
      L.OPEN_STATUSES.includes(p.status) &&
      L.rateWindowDecision(w, Date.now()).allowed &&
      L.retryAllowed(p.attempts || [], req.questionId, req.retryOfAttempt)
    ) {
      const record = L.latestAttempt(p.attempts, req.questionId);
      probe = { record, dataReceived: await uploadReceivedData(ref.id, record) };
    }
  }

  const created = [];
  let r;
  try {
    r = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : null;
      if (gate(d, tokenHash, { allowSubmitted: false }) === 'expire') {
        await expireOrSubmitPartial(tx, ref, d);
        return { expired: true, d };
      }
      const nowMs = Date.now();
      const w = d.rateWindow ? { windowStartMs: toMs(d.rateWindow.windowStart), count: d.rateWindow.count || 0 } : null;
      const rate = L.rateWindowDecision(w, nowMs);
      if (!rate.allowed) return { error: [429, 'rate_limited'] };
      // Every call past this point counts, refused or not.
      const rateWindow = { windowStart: Timestamp.fromMillis(rate.next.windowStartMs), count: rate.next.count };
      const refuse = (status, code) => {
        tx.update(ref, { rateWindow });
        return { error: [status, code] };
      };

      const question = (d.kitSnapshot || []).find((q) => q.id === req.questionId);
      if (!question) return refuse(400, 'unknown_question');
      if (!L.isAllowedMime(req.mimeType)) return refuse(400, 'invalid_mime');
      // The flag must agree with the mime, and audio-only only where the kit allows it.
      if (req.audioOnly !== req.mimeType.startsWith('audio/')) return refuse(400, 'invalid_request');
      if (req.audioOnly && d.allowAudioOnly === false) return refuse(400, 'invalid_request');

      const attempts = d.attempts || [];
      let previous = null;
      let attemptNo;
      if (req.retryOfAttempt !== null) {
        if (!L.retryAllowed(attempts, question.id, req.retryOfAttempt)) return refuse(409, 'retry_not_allowed');
        previous = L.latestAttempt(attempts, question.id);
        // D-mime: the retry may change mime (audio-only included, checked above); the key follows the mime.
        attemptNo = previous.attempt;
      } else {
        if (L.attemptsExhausted(attempts, question)) return refuse(429, 'attempts_exhausted');
        attemptNo = L.attemptsUsed(attempts, question.id) + 1;
      }

      const objectKey = L.buildObjectKey(ref.id, question.id, attemptNo, req.mimeType);
      let uploadId = null;
      let completeToken = null;
      if (req.multipart) {
        let up = created.find((c) => c.objectKey === objectKey);
        if (!up) {
          up = { objectKey, uploadId: await createMultipart(objectKey, req.mimeType) };
          created.push(up);
        }
        uploadId = up.uploadId;
        completeToken = L.mintToken();
      }
      const completeTokenHash = completeToken ? L.hashToken(completeToken) : null;

      let next;
      if (previous) {
        const upload = {
          objectKey,
          mimeType: req.mimeType,
          audioOnly: req.audioOnly,
          lowBandwidth: req.lowBandwidth,
          multipart: req.multipart,
          uploadId,
          completeTokenHash,
          dataReceived: L.retryCounts(probe, previous),
        };
        next = attempts.map((a) => (a === previous ? L.reissuedAttempt(a, upload) : a));
      } else {
        next = [
          ...attempts,
          {
            questionId: question.id,
            attempt: attemptNo,
            objectKey,
            mimeType: req.mimeType,
            audioOnly: req.audioOnly,
            lowBandwidth: req.lowBandwidth,
            multipart: req.multipart,
            uploadId,
            completeTokenHash,
            // Server time; the AC-7 check measures from here.
            startedAt: Timestamp.fromMillis(nowMs),
            uploadRetries: 0,
            restartCount: 0,
            finalized: false,
          },
        ];
      }
      tx.update(ref, { attempts: next, rateWindow, status: 'in-progress', updatedAt: now() });
      const record = next.find((a) => a.questionId === question.id && a.attempt === attemptNo);
      return {
        ok: true,
        attempt: attemptNo,
        objectKey,
        uploadId,
        completeToken,
        uploadRetries: record.uploadRetries,
        previous,
        maxSeconds: L.extendSeconds(question.maxSeconds, Boolean(d.extendedTime)),
      };
    });
  } catch (err) {
    for (const c of created) await abortUpload(ref.id, c.objectKey, c.uploadId);
    throw err;
  }

  for (const c of created) if (!r.ok || c.uploadId !== r.uploadId) await abortUpload(ref.id, c.objectKey, c.uploadId);
  if (r.expired) {
    await abortUnfinalized(ref.id, r.d.attempts);
    throw new ViError(410, 'expired');
  }
  if (r.error) throw new ViError(r.error[0], r.error[1]);

  // A3: the earlier upload of this attempt never survives a reissue. The
  // object goes too for multipart: a completed-but-unfinalized upload under
  // the old key (D-mime changes the key) would otherwise be orphaned.
  if (r.previous) {
    if (r.previous.multipart && r.previous.uploadId) await abortUpload(ref.id, r.previous.objectKey, r.previous.uploadId);
    await deleteObject(ref.id, r.previous.objectKey);
  }

  const mimeType = req.mimeType;
  if (!req.multipart) {
    const uploadUrl = await presignPut(r.objectKey, mimeType, L.singlePutTtlSec(r.maxSeconds));
    return { attempt: r.attempt, objectKey: r.objectKey, uploadUrl, uploadRetries: r.uploadRetries };
  }
  const count = L.partUrlCount(r.maxSeconds);
  const partUrls = [];
  for (let n = 1; n <= count; n++) partUrls.push(await presignPart(r.objectKey, r.uploadId, n));
  return {
    attempt: r.attempt,
    objectKey: r.objectKey,
    uploadId: r.uploadId,
    partUrls,
    partSizeBytes: L.PART_SIZE_BYTES,
    completeToken: r.completeToken,
    uploadRetries: r.uploadRetries,
  };
});

function parseFinalize(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (
    !b ||
    !L.isValidId(b.questionId) ||
    !Number.isInteger(b.attempt) ||
    b.attempt < 1 ||
    b.attempt > L.LIMITS.attemptsAllowed.max ||
    !num(b.durationSec) ||
    !num(b.sizeBytes) ||
    b.sizeBytes < 0 ||
    !Number.isInteger(b.blurEvents) ||
    b.blurEvents < 0 ||
    b.blurEvents > 100000 ||
    (b.userAgent !== undefined && typeof b.userAgent !== 'string')
  ) {
    throw new ViError(400, 'invalid_request');
  }
  if (b.uploadId !== undefined && (typeof b.uploadId !== 'string' || b.uploadId.length > 1024)) throw new ViError(400, 'invalid_request');
  if (b.completeToken !== undefined && (typeof b.completeToken !== 'string' || b.completeToken.length > 100)) throw new ViError(400, 'invalid_request');
  let parts;
  if (b.parts !== undefined) {
    if (!Array.isArray(b.parts) || b.parts.length === 0 || b.parts.length > 10000) throw new ViError(400, 'invalid_request');
    const seen = new Set();
    parts = b.parts.map((p) => {
      if (!p || !Number.isInteger(p.partNumber) || p.partNumber < 1 || p.partNumber > 10000 || seen.has(p.partNumber)) {
        throw new ViError(400, 'invalid_request');
      }
      if (typeof p.etag !== 'string' || !p.etag || p.etag.length > 200) throw new ViError(400, 'invalid_request');
      seen.add(p.partNumber);
      return { PartNumber: p.partNumber, ETag: p.etag };
    });
    parts.sort((x, y) => x.PartNumber - y.PartNumber);
  }
  return {
    questionId: b.questionId,
    attempt: b.attempt,
    durationSec: b.durationSec,
    blurEvents: b.blurEvents,
    userAgent: (b.userAgent || '').slice(0, 512),
    uploadId: b.uploadId,
    completeToken: b.completeToken,
    parts,
  };
}

/**
 * The finalize and skip response. `submitted` is true when this call
 * submitted the interview: every question answered, or (D-partial) every
 * question answered or marked not answered.
 */
function countAnswered(kitSnapshot, answers, notAnsweredQuestionIds = [], submitted = false) {
  const c = L.completionState(kitSnapshot, answers, notAnsweredQuestionIds);
  return { ok: true, answeredCount: c.answeredCount, totalQuestions: c.totalQuestions, allAnswered: c.allAnswered, submitted };
}

// AC-7. Checks run before R2 is touched (a tampered finalize costs no R2
// call); R2 then confirms the bytes; the write re-checks state in a
// transaction. On the last answer the Interviews link (DM-5) is created in
// the same transaction.
const viFinalizeAnswer = tokenEndpoint('viFinalizeAnswer', 'POST', async ({ ref, tokenHash, body, ctx }) => {
  const req = parseFinalize(body);
  ctx.questionId = req.questionId;

  const pre = (await ref.get()).data();
  if (gate(pre, tokenHash, { allowSubmitted: false }) === 'expire') {
    await expireOne(ref);
    throw new ViError(410, 'expired');
  }
  const question = (pre.kitSnapshot || []).find((q) => q.id === req.questionId);
  if (!question) throw new ViError(400, 'unknown_question');
  // A repeated finalize of the kept answer (its response was lost) is answered, not refused.
  const first = L.finalizeDecision(pre.attempts, pre.answers, req.questionId, req.attempt, null);
  if (first.kind === 'kept') return countAnswered(pre.kitSnapshot, pre.answers, pre.notAnsweredQuestionIds);
  if (first.kind === 'error') throw new ViError(first.status, first.code);
  const record = first.record;
  const maxSeconds = L.extendSeconds(question.maxSeconds, Boolean(pre.extendedTime));
  if (record.multipart) {
    const tokenOk = typeof req.completeToken === 'string' && L.hashesEqual(L.hashToken(req.completeToken), record.completeTokenHash);
    if (req.uploadId !== record.uploadId || !tokenOk || !req.parts) throw new ViError(400, 'invalid_request');
    const maxParts = L.partUrlCount(maxSeconds);
    if (req.parts.length > maxParts || req.parts.some((p) => p.PartNumber > maxParts)) throw new ViError(400, 'invalid_request');
  }
  const timing = L.timingCheck({ durationSec: req.durationSec, maxSeconds, startedAtMs: toMs(record.startedAt), nowMs: Date.now() });
  if (timing !== 'ok') throw new ViError(400, 'tampered');

  if (record.multipart) {
    try {
      await r2().send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket(),
          Key: record.objectKey,
          UploadId: record.uploadId,
          MultipartUpload: { Parts: req.parts },
        })
      );
    } catch (err) {
      // Completed by an earlier finalize whose response was lost? Then the object is there.
      const already = await headObject(record.objectKey).catch(() => null);
      if (!already) {
        console.error('viFinalizeAnswer: complete failed', { interviewId: ref.id, questionId: req.questionId, ...safeError(err) });
        throw new ViError(502, 'complete_failed');
      }
    }
  }
  const head = await headObject(record.objectKey);
  const sizeBytes = head ? Number(head.ContentLength) : 0;
  const size = L.uploadSizeCheck(sizeBytes, maxSeconds);
  if (size === 'missing') throw new ViError(409, 'upload_missing');
  if (size === 'too-large') {
    // D-size: more bytes than any honest answer of this length. The object goes; the attempt stays unfinalized.
    await deleteObject(ref.id, record.objectKey);
    console.warn('viFinalizeAnswer: upload over the size cap, deleted', { interviewId: ref.id, questionId: req.questionId, sizeBytes });
    throw new ViError(400, 'tampered');
  }

  // VI3.0: the ETag of exactly the bytes being accepted; viPlaybackUrl checks it (AC-18).
  return commitFinalize(ref, tokenHash, req, record, sizeBytes, head && typeof head.ETag === 'string' ? head.ETag : null);
});

/**
 * The write half of viFinalizeAnswer, in one transaction. `record` is the
 * attempt as the pre-check saw it. Exported for tests: it is where two
 * racing finalizes of the same attempt meet (audit #2).
 */
async function commitFinalize(ref, tokenHash, req, record, sizeBytes, etag = null) {
  const out = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    // Submitted (by this or a racing finalize) is 409 already_submitted, never upload_missing.
    if (gate(d, tokenHash, { allowSubmitted: false }) === 'expire') {
      // Audit #1 (VI5.0): the deadline passed between the pre-check and this
      // write. The invite is closed here, as every other expiry path does
      // (partial with its kept answers, or expired), not left open for the sweep.
      await expireOrSubmitPartial(tx, ref, d);
      return { expired: true, d };
    }
    const attempts = d.attempts || [];
    const decision = L.finalizeDecision(attempts, d.answers, req.questionId, req.attempt, record);
    if (decision.kind === 'kept') return countAnswered(d.kitSnapshot, d.answers, d.notAnsweredQuestionIds);
    if (decision.kind === 'error') throw new ViError(decision.status, decision.code);
    const rec = decision.record;
    const answer = {
      questionId: rec.questionId,
      attempt: rec.attempt,
      objectKey: rec.objectKey,
      mimeType: rec.mimeType,
      durationSec: req.durationSec,
      sizeBytes,
      audioOnly: Boolean(rec.audioOnly),
      lowBandwidth: Boolean(rec.lowBandwidth),
      startedAt: rec.startedAt,
      submittedAt: Timestamp.now(),
      blurEvents: req.blurEvents,
      uploadRetries: rec.uploadRetries || 0,
      // VER-1: restarts of this question before this answer was saved (never sent to the candidate).
      restarts: L.answerRestarts(attempts, rec.questionId),
      etag,
      transcript: null,
    };
    const answers = [...(d.answers || []).filter((a) => a.questionId !== rec.questionId), answer];
    const nextAttempts = attempts.map((a) => (a === rec ? { ...a, finalized: true } : a));
    // An answer beats an earlier "not answered" mark for the same question.
    const notAnswered = (d.notAnsweredQuestionIds || []).filter((id) => id !== rec.questionId);
    const state = L.completionState(d.kitSnapshot, answers, notAnswered);

    // Reads before writes: the application, only when this completes the interview.
    const appRef = d.applicationId ? db().collection('Applications').doc(d.applicationId) : null;
    const appSnap = state.complete && appRef ? await tx.get(appRef) : null;

    const update = { answers, attempts: nextAttempts, userAgent: req.userAgent, updatedAt: now() };
    if (notAnswered.length !== (d.notAnsweredQuestionIds || []).length) update.notAnsweredQuestionIds = notAnswered;
    if (state.complete) writeSubmission(tx, ref, d, answers, state, appRef, appSnap, update);
    tx.update(ref, update);
    return countAnswered(d.kitSnapshot, answers, notAnswered, state.complete);
  });
  if (out && out.expired) {
    // This answer arrived after the deadline and is not kept: its object (complete
    // in R2, referenced by nothing) goes, and so do the other unfinished uploads.
    await deleteObject(ref.id, record.objectKey);
    await abortUnfinalized(ref.id, (out.d.attempts || []).filter((a) => a.objectKey !== record.objectKey));
    throw new ViError(410, 'expired');
  }
  return out;
}

// AC-19 (D-partial, Maina 2026-12-11). The candidate used every attempt on a
// question and moves on: the question is marked not answered, and when that
// leaves nothing open the interview is submitted as partial, so the answers
// that were recorded reach the recruiter instead of expiring unseen. The
// server checks the attempts itself; a question with attempts left is 409
// attempts_remaining. Any upload still open for the question is aborted.
function parseSkip(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!b || !L.isValidId(b.questionId)) throw new ViError(400, 'invalid_request');
  return { questionId: b.questionId };
}

const viSkipQuestion = tokenEndpoint('viSkipQuestion', 'POST', async ({ ref, tokenHash, body, ctx }) => {
  const req = parseSkip(body);
  ctx.questionId = req.questionId;
  const r = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    if (gate(d, tokenHash, { allowSubmitted: false }) === 'expire') {
      await expireOrSubmitPartial(tx, ref, d);
      return { expired: true, d };
    }
    const decision = L.skipDecision(d.kitSnapshot, d.answers, d.attempts, d.notAnsweredQuestionIds, req.questionId);
    if (decision.kind === 'error') throw new ViError(decision.status, decision.code);
    if (decision.kind === 'kept') return { response: countAnswered(d.kitSnapshot, d.answers, d.notAnsweredQuestionIds) };
    const notAnswered = [...(d.notAnsweredQuestionIds || []), req.questionId];
    const state = L.completionState(d.kitSnapshot, d.answers, notAnswered);
    const appRef = d.applicationId ? db().collection('Applications').doc(d.applicationId) : null;
    const appSnap = state.complete && appRef ? await tx.get(appRef) : null;
    const update = { notAnsweredQuestionIds: notAnswered, updatedAt: now() };
    if (state.complete) writeSubmission(tx, ref, d, d.answers || [], state, appRef, appSnap, update);
    tx.update(ref, update);
    return { d, response: countAnswered(d.kitSnapshot, d.answers, notAnswered, state.complete) };
  });
  if (r.expired) {
    await abortUnfinalized(ref.id, r.d.attempts);
    throw new ViError(410, 'expired');
  }
  // Nothing more will be uploaded for this question.
  if (r.d) await abortUnfinalized(ref.id, (r.d.attempts || []).filter((a) => a.questionId === req.questionId));
  return r.response;
});

/**
 * Submits the interview inside the caller's transaction: status, the linked
 * Interviews doc (DM-5), the application's history and the two
 * notifications. Every question answered, or (D-partial, 03 AC-19) answered
 * or marked not answered. Reads (appSnap) were done by the caller.
 */
function writeSubmission(tx, ref, d, answers, state, appRef, appSnap, update, { expired = false } = {}) {
  const partial = !state.allAnswered;
  const partialNote = partial ? ` (${L.partialLabel(state.answeredCount, state.totalQuestions, expired).toLowerCase()})` : '';
  Object.assign(update, { status: 'submitted', submittedAt: now(), linkedInterviewId: ref.id });
  writeLinkedInterview(tx, ref.id, d, answers);
  if (appSnap && appSnap.exists) {
    tx.update(appRef, {
      statusHistory: FieldValue.arrayUnion({
        status: appSnap.data().status,
        byId: d.candidateId,
        byName: d.candidateName || 'Candidate',
        comment: `Video interview submitted${partialNote}`,
        at: Timestamp.now(),
      }),
      updatedAt: now(),
    });
  }
  const notes = db().collection('Notifications');
  tx.set(
    notes.doc(),
    notificationFields({
      userId: d.candidateId,
      title: `Video interview submitted: ${d.jobTitle}`,
      body: expired
        ? `The deadline for your video interview for ${d.jobTitle} has passed. The ${state.answeredCount} of ${state.totalQuestions} answers you recorded have been sent to the hiring team.`
        : `Thank you. Your video interview for ${d.jobTitle} has been submitted.`,
      type: 'interview',
      relatedId: ref.id,
      createdById: d.candidateId,
    })
  );
  if (d.createdBy?.id) {
    tx.set(
      notes.doc(),
      notificationFields({
        userId: d.createdBy.id,
        title: `Video interview submitted: ${d.candidateName}, ${d.jobTitle}`,
        body: `${d.candidateName} has submitted their video interview for ${d.jobTitle}${partialNote}. It is ready to review.`,
        type: 'interview',
        relatedId: ref.id,
        createdById: d.candidateId,
      })
    );
  }
}

/** DM-5: Interviews/{videoInterviewId} in the I2/I3 shape; questions only in staff/details. */
function writeLinkedInterview(tx, id, d, answers) {
  const inviter = { id: d.createdBy?.id || '', name: d.createdBy?.name || '' };
  const ivRef = db().collection('Interviews').doc(id);
  tx.set(ivRef, {
    applicationId: d.applicationId,
    jobId: d.jobId,
    jobTitle: d.jobTitle,
    candidateId: d.candidateId,
    candidateName: d.candidateName,
    candidateEmail: d.candidateEmail,
    mode: 'async-video',
    videoInterviewId: id,
    status: 'completed',
    scheduledAt: new Date().toISOString(),
    durationMinutes: L.durationMinutes(answers),
    candidateResponse: 'confirmed',
    scheduledById: inviter.id,
    scheduledByName: inviter.name,
    panel: inviter.id ? [inviter] : [],
    panelIds: inviter.id ? [inviter.id] : [],
    locationOrLink: '',
    candidateInstructions: '',
    declineReason: '',
    createdAt: now(),
    updatedAt: now(),
  });
  const questions = [...(d.kitSnapshot || [])].sort((a, b) => a.order - b.order).map((q) => q.text);
  tx.set(ivRef.collection('staff').doc('details'), { questions, updatedAt: now() });
}

/**
 * VI5.0 (Maina, 2026-12-11). An open invite past its deadline, inside the
 * caller's transaction, before the caller has written anything (it reads the
 * application): with at least one kept answer it is submitted as partial
 * through writeSubmission, the path viSkipQuestion uses, every question
 * without an answer marked not answered and `expiredBeforeFinishing: true`;
 * with none it is marked expired, as before. Returns the decision's kind.
 * Writes the AuditLog entry too, as `actor` (the sweep passes its own).
 * The caller aborts the unfinalized uploads after the transaction.
 */
async function expireOrSubmitPartial(tx, ref, d, actor = DEADLINE_ACTOR) {
  const plan = L.expiryDecision(d.kitSnapshot, d.answers, d.notAnsweredQuestionIds);
  // Audit #4: the same AuditLog entry whichever path met the deadline first (the sweep or the candidate's call).
  const detail =
    plan.kind === 'expire'
      ? `Expired: ${d.candidateName} (${d.jobTitle}) did not finish by the deadline; was ${d.status}`
      : `Submitted at the deadline: ${d.candidateName} (${d.jobTitle}), ${plan.state.answeredCount} of ${(d.kitSnapshot || []).length} answered; was ${d.status}`;
  // Reads before writes: the application (partial branch) first, then the entry.
  const appRef = plan.kind === 'submit-partial' && d.applicationId ? db().collection('Applications').doc(d.applicationId) : null;
  const appSnap = appRef ? await tx.get(appRef) : null;
  tx.set(db().collection('AuditLog').doc(), auditFields(actor, 'status-change', ref.id, detail));
  if (plan.kind === 'expire') {
    tx.update(ref, { status: 'expired', updatedAt: now() });
    return 'expire';
  }
  const update = { notAnsweredQuestionIds: plan.notAnsweredQuestionIds, expiredBeforeFinishing: true, updatedAt: now() };
  writeSubmission(tx, ref, d, d.answers || [], plan.state, appRef, appSnap, update, { expired: true });
  tx.update(ref, update);
  return 'submit-partial';
}

/** Flips one open invite past its deadline (re-checked in a transaction): expired, or VI5.0 partial; aborts its uploads. */
async function expireOne(ref) {
  const r = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    if (!d || !L.shouldExpire({ status: d.status, expiresAtMs: toMs(d.expiresAt) }, Date.now())) return null;
    await expireOrSubmitPartial(tx, ref, d);
    return d;
  });
  if (r) await abortUnfinalized(ref.id, r.attempts);
  return r;
}

// ── Callables: who may call (AC-2) ───────────────────────────────────

/**
 * Signed in, then the role claim AND an active Users doc whose role is
 * allowed (the claim survives deactivation and lags a demotion), as
 * shareCandidateProfiles does. The Users doc's role is the one used after.
 */
async function requireRole(request, allowed) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (!allowed.includes(request.auth.token?.role)) throw new HttpsError('permission-denied', DENIED);
  const snap = await db().collection('Users').doc(request.auth.uid).get();
  const u = snap.exists ? snap.data() : null;
  if (!u || u.status === 'inactive' || !allowed.includes(u.role)) throw new HttpsError('permission-denied', DENIED);
  return { id: request.auth.uid, name: u.name || request.auth.token?.name || 'Staff', role: u.role };
}

/** "In scope": recruiters and admins always; a hiring manager only when on Jobs/{jobId}.hiringTeamIds. */
async function requireScope(actor, jobId) {
  if (actor.role === 'admin' || actor.role === 'recruiter') return;
  if (actor.role === 'hiring-manager' && typeof jobId === 'string' && jobId && !jobId.includes('/')) {
    const job = await db().collection('Jobs').doc(jobId).get();
    const ids = job.exists && Array.isArray(job.data().hiringTeamIds) ? job.data().hiringTeamIds : [];
    if (ids.includes(actor.id)) return;
  }
  throw new HttpsError('permission-denied', DENIED);
}

function docId(value, label) {
  if (typeof value !== 'string' || !value || value.length > 200 || value.includes('/')) {
    throw new HttpsError('invalid-argument', `${label} is required.`);
  }
  return value;
}

function idList(value, max, label) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw new HttpsError('invalid-argument', `Choose between 1 and ${max} ${label}.`);
  }
  return [...new Set(value.map((v) => docId(v, label)))];
}

async function sendCandidateMail(to, email) {
  // Mail off means nobody receives the link, which is a failure here, not a skip.
  const result = await sendMail({ to, subject: email.subject, text: email.text, html: email.html });
  if (result && result.skipped) {
    const err = new Error('Email is switched off (MAIL_ENABLED=false).');
    err.code = 'MAIL_DISABLED';
    throw err;
  }
}

function mailFailureDetail(err) {
  if (err?.code === 'MAIL_DISABLED') return 'Email is switched off (MAIL_ENABLED=false), so the link was not sent.';
  return `The email could not be sent (${err?.responseCode || err?.code || 'SMTP error'}).`;
}

// ── 1. createVideoInterviewInvites (M45, AC-4) ───────────────────────

const createVideoInterviewInvites = onCall(
  { region: REGION, secrets: [SMTP_PASSWORD], timeoutSeconds: 540 },
  async (request) => {
    const actor = await requireRole(request, INVITER_ROLES);
    const data = request.data || {};
    const kitId = docId(data.kitId, 'kitId');
    const applicationIds = idList(data.applicationIds, L.LIMITS.invitesPerCall, 'applications');
    const days = data.expiresInDays === undefined || data.expiresInDays === null ? L.LIMITS.expiresInDays.default : data.expiresInDays;
    if (!Number.isInteger(days) || days < L.LIMITS.expiresInDays.min || days > L.LIMITS.expiresInDays.max) {
      throw new HttpsError('invalid-argument', 'The deadline must be 1 to 30 days.');
    }
    if (data.extendedTime !== undefined && typeof data.extendedTime !== 'boolean') {
      throw new HttpsError('invalid-argument', 'extendedTime must be true or false.');
    }
    const extendedTime = data.extendedTime === true;
    const message = data.message === undefined || data.message === null ? '' : data.message;
    if (typeof message !== 'string' || message.length > L.LIMITS.messageMax) {
      throw new HttpsError('invalid-argument', `The note must be at most ${L.LIMITS.messageMax} characters.`);
    }
    const baseUrl = appBaseUrl();
    if (!/^https?:\/\/[^\s]+$/.test(baseUrl)) {
      throw new HttpsError('failed-precondition', 'APP_BASE_URL is not configured, so no invite link can be built.');
    }

    const kitSnap = await db().collection('VideoKits').doc(kitId).get();
    if (!kitSnap.exists || kitSnap.data().archived) throw new HttpsError('not-found', 'Video kit not found.');
    const kit = kitSnap.data();
    const problems = L.validateKit(kit);
    if (problems.length) throw new HttpsError('invalid-argument', `This kit cannot be sent: ${problems.join(', ')}.`);
    const { kitSnapshot, rubrics } = L.snapshotKit(kit);

    const created = [];
    const skipped = [];
    for (const applicationId of applicationIds) {
      const out = await inviteOne({ actor, kitId, kit, kitSnapshot, rubrics, applicationId, days, extendedTime, message: message.trim(), baseUrl });
      if (out.created) created.push(out.created);
      else skipped.push({ applicationId, reason: out.reason, ...(out.detail ? { detail: out.detail } : {}) });
    }
    console.log(`createVideoInterviewInvites: kit ${kitId}, ${created.length} created, ${skipped.length} skipped`);
    return { created, skipped };
  }
);

async function inviteOne({ actor, kitId, kit, kitSnapshot, rubrics, applicationId, days, extendedTime, message, baseUrl }) {
  const store = db();
  const appRef = store.collection('Applications').doc(applicationId);
  const ivRef = store.collection(INTERVIEWS).doc();
  const token = L.mintToken();

  let pre;
  try {
    pre = await store.runTransaction(async (tx) => {
      const appSnap = await tx.get(appRef);
      const app = appSnap.exists ? appSnap.data() : null;
      const reason = L.inviteSkipReason(app);
      if (reason) return { reason };
      const existing = await tx.get(
        store.collection(INTERVIEWS).where('candidateId', '==', app.candidateId).where('jobId', '==', app.jobId)
      );
      if (L.isAlreadyInvited(existing.docs.map((s) => s.data()))) return { reason: 'already-invited' };
      const invitedAt = Timestamp.now();
      const expiresAtMs = invitedAt.toMillis() + days * DAY_MS;
      tx.set(ivRef, {
        applicationId,
        candidateId: app.candidateId,
        candidateName: app.candidateName || '',
        candidateEmail: app.email.trim(),
        jobId: app.jobId,
        jobTitle: app.jobTitle || '',
        kitId,
        kitSnapshot,
        practiceEnabled: kit.practiceEnabled !== false,
        allowAudioOnly: kit.allowAudioOnly !== false,
        tokenHash: L.hashToken(token),
        status: 'invited',
        extendedTime,
        answers: [],
        attempts: [],
        rateWindow: null,
        invitedAt,
        openedAt: null,
        submittedAt: null,
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        remindersSent: 0,
        resendsUsed: 0,
        cancelledAt: null,
        cancelledBy: null,
        linkedInterviewId: null,
        createdBy: { id: actor.id, name: actor.name },
        updatedAt: now(),
      });
      tx.set(ivRef.collection('staff').doc('review'), { rubrics, scores: [], updatedAt: now() });
      return { app, expiresAtMs };
    });
  } catch (err) {
    console.error('createVideoInterviewInvites: invite write failed', { applicationId, ...safeError(err) });
    return { reason: 'not-eligible', detail: 'The application could not be checked; nothing was sent.' };
  }
  if (pre.reason) return { reason: pre.reason };
  const { app, expiresAtMs } = pre;

  try {
    await sendCandidateMail(
      app.email.trim(),
      L.buildCandidateEmail({
        kind: 'invite',
        firstName: L.firstName(app.candidateName),
        jobTitle: app.jobTitle || 'the role',
        companyName: companyName(),
        link: `${baseUrl}/vi/${token}`,
        expiresAtMs,
        message,
      })
    );
  } catch (err) {
    // Nobody holds the link (it is in neither the response nor Firestore), so the invite cannot be used.
    const detail = mailFailureDetail(err);
    const batch = store.batch();
    batch.update(ivRef, { status: 'cancelled', cancelledAt: now(), cancelledBy: { id: actor.id, name: actor.name }, updatedAt: now() });
    batch.set(store.collection('AuditLog').doc(), auditFields(actor, 'create', ivRef.id, `Video interview invite for ${app.candidateName} (${app.jobTitle}) not sent and cancelled: ${detail}`));
    await batch.commit();
    console.error('createVideoInterviewInvites: email failed, invite cancelled', { interviewId: ivRef.id, code: err?.code });
    return { reason: 'email-failed', detail };
  }

  // Only after a successful send: the timeline entry, the linkless in-app notice and the audit entry.
  try {
    await store.runTransaction(async (tx) => {
      const snap = await tx.get(appRef);
      if (snap.exists) {
        const current = snap.data().status;
        // An application that turned terminal meanwhile keeps its status; the timeline still records the invite.
        const status = L.TERMINAL_APPLICATION_STATUSES.includes(current) ? current : L.inviteApplicationStatus(current);
        tx.update(appRef, {
          ...(status !== current ? { status } : {}),
          statusHistory: FieldValue.arrayUnion({ status, byId: actor.id, byName: actor.name, comment: 'Video interview invited', at: Timestamp.now() }),
          updatedAt: now(),
        });
      }
      tx.set(
        store.collection('Notifications').doc(),
        notificationFields({
          userId: app.candidateId,
          title: `Video interview: ${app.jobTitle}`,
          body: `We've emailed you a link to your video interview for ${app.jobTitle}.`,
          type: 'interview',
          relatedId: ivRef.id,
          createdById: actor.id,
          direct: true,
        })
      );
      tx.set(
        store.collection('AuditLog').doc(),
        auditFields(actor, 'create', ivRef.id, `Invited ${app.candidateName} to a video interview for ${app.jobTitle} (kit ${kitId}, ${days} day(s)${extendedTime ? ', extended time' : ''})`)
      );
    });
  } catch (err) {
    // The email is out and the invite works; only the bookkeeping failed. Logged for follow-up.
    console.error('createVideoInterviewInvites: post-send writes failed', { interviewId: ivRef.id, ...safeError(err) });
  }
  return { created: { interviewId: ivRef.id, applicationId, candidateEmail: app.email.trim() } };
}

// ── Reminders and resends share one rotate-and-send path ─────────────

/**
 * Decides and counts in a transaction, emails, and on a failed email puts
 * the old token hash and the count back (so the candidate keeps a working
 * link). `decide(d)` returns { send:false, reason } or { send:true, rotate }.
 * `counter` is 'remindersSent' or 'resendsUsed'.
 */
async function rotateAndSend(ref, { decide, counter, actor, notifyBody }) {
  const store = db();
  let token = null;
  const r = await store.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { reason: 'not-found' };
    const d = snap.data();
    const decision = decide(d);
    if (!decision.send) return { reason: decision.reason };
    const count = (d[counter] || 0) + 1;
    const update = { [counter]: count, updatedAt: now() };
    let newHash = null;
    if (decision.rotate) {
      token = L.mintToken();
      newHash = L.hashToken(token);
      update.tokenHash = newHash;
    }
    tx.update(ref, update);
    return { d, count, rotate: decision.rotate, oldHash: d.tokenHash, newHash };
  });
  if (r.reason) return r;

  const { d } = r;
  const link = r.rotate ? `${appBaseUrl()}/vi/${token}` : null;
  try {
    if (r.rotate && !/^https?:\/\//.test(link)) throw Object.assign(new Error('APP_BASE_URL is not configured'), { code: 'NO_BASE_URL' });
    await sendCandidateMail(
      d.candidateEmail,
      L.buildCandidateEmail({
        kind: r.rotate ? 'new-link' : 'in-progress',
        firstName: L.firstName(d.candidateName),
        jobTitle: d.jobTitle || 'the role',
        companyName: companyName(),
        link,
        expiresAtMs: toMs(d.expiresAt),
      })
    );
  } catch (err) {
    const detail = err?.code === 'NO_BASE_URL' ? 'APP_BASE_URL is not configured.' : mailFailureDetail(err);
    const what = counter === 'resendsUsed' ? 'Resend of the video interview link' : 'Video interview reminder';
    // The token was rotated and is put back: that round trip is audited like any other change (audit #11).
    const auditDetail = (restored) =>
      `${what} to ${d.candidateName} (${d.jobTitle}) not sent: ${detail} ${r.rotate ? (restored ? 'The new link was withdrawn and the earlier one restored.' : 'The earlier link could NOT be restored.') : 'No link was involved.'} ${counter} back to ${r.count - 1}.`;
    try {
      await store.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const cur = snap.data();
        const back = {};
        if ((cur[counter] || 0) === r.count) back[counter] = r.count - 1;
        if (r.rotate && cur.tokenHash === r.newHash) back.tokenHash = r.oldHash;
        if (Object.keys(back).length) tx.update(ref, { ...back, updatedAt: now() });
        tx.set(store.collection('AuditLog').doc(), auditFields(actor, 'update', ref.id, auditDetail(true)));
      });
    } catch (rollbackErr) {
      console.error('vi: rollback after a failed email did not complete', { interviewId: ref.id, ...safeError(rollbackErr) });
      await store
        .collection('AuditLog')
        .add(auditFields(actor, 'update', ref.id, auditDetail(false)))
        .catch((auditErr) => console.error('vi: failure audit entry not written', { interviewId: ref.id, ...safeError(auditErr) }));
    }
    console.error('vi: link email failed', { interviewId: ref.id, code: err?.code });
    return { reason: 'email-failed', detail };
  }

  const batch = store.batch();
  batch.set(
    store.collection('Notifications').doc(),
    notificationFields({
      userId: d.candidateId,
      title: `Video interview: ${d.jobTitle}`,
      body: notifyBody(d, r.rotate),
      type: 'interview',
      relatedId: ref.id,
      createdById: actor.id,
      direct: true,
    })
  );
  const what = counter === 'resendsUsed' ? 'Resent the video interview link' : 'Sent a video interview reminder';
  batch.set(store.collection('AuditLog').doc(), auditFields(actor, 'update', ref.id, `${what} to ${d.candidateName} (${d.jobTitle}); ${r.rotate ? 'new link, the old one no longer works' : 'no new link (recording in progress)'}; ${counter} ${r.count}`));
  await batch.commit().catch((err) => console.error('vi: notice or audit after a sent email failed', { interviewId: ref.id, ...safeError(err) }));
  return { sent: true, count: r.count, rotate: r.rotate };
}

const reminderBody = (d, rotate) =>
  rotate
    ? `We've emailed you a new link to your video interview for ${d.jobTitle}. Earlier links no longer work.`
    : `We've emailed you a reminder to finish your video interview for ${d.jobTitle}.`;

// ── viSendReminder (M47) ─────────────────────────────────────────────

const viSendReminder = onCall({ region: REGION, secrets: [SMTP_PASSWORD], timeoutSeconds: 540 }, async (request) => {
  const actor = await requireRole(request, INVITER_ROLES);
  const ids = idList(request.data?.interviewIds, L.LIMITS.remindersPerCall, 'invites');
  const sent = [];
  const skipped = [];
  for (const interviewId of ids) {
    const out = await rotateAndSend(db().collection(INTERVIEWS).doc(interviewId), {
      decide: (d) => L.reminderDecision(withDeadline(d), Date.now()),
      counter: 'remindersSent',
      actor,
      notifyBody: reminderBody,
    });
    if (out.sent) sent.push({ interviewId, remindersSent: out.count, newLink: out.rotate });
    else skipped.push({ interviewId, reason: out.reason, ...(out.detail ? { detail: out.detail } : {}) });
  }
  console.log(`viSendReminder: ${sent.length} sent, ${skipped.length} skipped`);
  return { sent, skipped };
});

// ── viResendMyLink (M50) ─────────────────────────────────────────────

const viResendMyLink = onCall({ region: REGION, secrets: [SMTP_PASSWORD] }, async (request) => {
  const actor = await requireRole(request, ['candidate']);
  const interviewId = docId(request.data?.interviewId, 'interviewId');
  const out = await rotateAndSend(db().collection(INTERVIEWS).doc(interviewId), {
    // Missing and someone else's look the same: permission-denied, no hint either way.
    decide: (d) => (d.candidateId !== actor.id ? { send: false, reason: 'forbidden' } : L.resendDecision(withDeadline(d), Date.now())),
    counter: 'resendsUsed',
    actor,
    notifyBody: (d) => `We've emailed you a new link to your video interview for ${d.jobTitle}. Earlier links no longer work.`,
  });
  if (out.reason === 'not-found' || out.reason === 'forbidden') throw new HttpsError('permission-denied', DENIED);
  if (out.reason === 'not-open') throw new HttpsError('failed-precondition', 'This video interview is no longer open.');
  if (out.reason === 'limit-reached') throw new HttpsError('resource-exhausted', 'The link has already been resent 3 times. Contact the recruiter.');
  // Audit #6: the cause (SMTP code, MAIL_ENABLED) is in the AuditLog entry and the log, for staff; the candidate gets plain words.
  if (out.reason === 'email-failed') throw new HttpsError('internal', 'We could not email your link just now. Please try again later, or contact the recruiter.');
  return { ok: true, resendsRemaining: Math.max(0, L.LIMITS.resendsMax - out.count) };
});

// ── viCancelInvite (M46) ─────────────────────────────────────────────

const viCancelInvite = onCall({ region: REGION, secrets: R2_SECRETS }, async (request) => {
  const actor = await requireRole(request, INVITER_ROLES);
  const interviewId = docId(request.data?.interviewId, 'interviewId');
  const ref = db().collection(INTERVIEWS).doc(interviewId);
  const d = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Video interview not found.');
    const cur = snap.data();
    if (!L.OPEN_STATUSES.includes(cur.status)) throw new HttpsError('failed-precondition', `This invite is already ${cur.status}.`);
    tx.update(ref, { status: 'cancelled', cancelledAt: now(), cancelledBy: { id: actor.id, name: actor.name }, updatedAt: now() });
    tx.set(db().collection('AuditLog').doc(), auditFields(actor, 'status-change', interviewId, `Cancelled the video interview of ${cur.candidateName} (${cur.jobTitle}); was ${cur.status}`));
    tx.set(
      db().collection('Notifications').doc(),
      notificationFields({
        userId: cur.candidateId,
        title: `Video interview cancelled: ${cur.jobTitle}`,
        body: `The video interview for ${cur.jobTitle} has been cancelled. The link you were sent no longer works.`,
        type: 'interview',
        relatedId: interviewId,
        createdById: actor.id,
      })
    );
    return cur;
  });
  await abortUnfinalized(interviewId, d.attempts);
  return { ok: true, status: 'cancelled' };
});

// ── viPlaybackUrl (M49, AC-8) ────────────────────────────────────────

const viPlaybackUrl = onCall({ region: REGION, secrets: R2_SECRETS }, async (request) => {
  const actor = await requireRole(request, STAFF_ROLES);
  const interviewId = docId(request.data?.interviewId, 'interviewId');
  const questionId = request.data?.questionId;
  if (!L.isValidId(questionId)) throw new HttpsError('invalid-argument', 'questionId is required.');
  const snap = await db().collection(INTERVIEWS).doc(interviewId).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Video interview not found.');
  const d = snap.data();
  await requireScope(actor, d.jobId);
  const answer = (d.answers || []).find((a) => a.questionId === questionId);
  if (!answer) throw new HttpsError('not-found', 'No answer for that question.');
  // VI3.0 (AC-18): a single-PUT URL can still be live after finalize, so the
  // object may have been overwritten (or deleted) since. Play only the bytes
  // finalize accepted: same ETag, or refuse, and leave an AuditLog record.
  // An answer finalized before VI3.0 has no ETag to compare: no HEAD, so an
  // R2 error on it cannot break playback that worked before.
  const integrity = answer.etag ? L.playbackIntegrity(answer.etag, await headObject(answer.objectKey)) : 'unverified';
  if (integrity === 'missing') {
    await db()
      .collection('AuditLog')
      .add(auditFields(actor, 'view', interviewId, `Playback refused for question ${questionId}, attempt ${answer.attempt}, of ${d.candidateName} (${d.jobTitle}): the recording is no longer in storage`));
    console.warn('viPlaybackUrl: recording missing from storage', { interviewId, questionId });
    throw new HttpsError('not-found', 'recording not found');
  }
  if (integrity === 'changed') {
    await db()
      .collection('AuditLog')
      .add(auditFields(actor, 'view', interviewId, `Playback refused for question ${questionId}, attempt ${answer.attempt}, of ${d.candidateName} (${d.jobTitle}): the recording changed after submission`));
    console.warn('viPlaybackUrl: answer changed after submission', { interviewId, questionId });
    throw new HttpsError('failed-precondition', 'answer changed after submission');
  }
  // Audited before the URL exists: no unaudited view.
  await db()
    .collection('AuditLog')
    .add(auditFields(actor, 'view', interviewId, `Playback URL issued (${L.URL_TTL_SEC} s) for question ${questionId}, attempt ${answer.attempt}, of ${d.candidateName} (${d.jobTitle})`));
  const url = await presignGet(answer.objectKey, answer.mimeType);
  return { url, expiresInSec: L.URL_TTL_SEC, mimeType: answer.mimeType, audioOnly: Boolean(answer.audioOnly) };
});

// ── viSubmitScore (M48, DM-5) ────────────────────────────────────────

const viSubmitScore = onCall({ region: REGION }, async (request) => {
  const actor = await requireRole(request, STAFF_ROLES);
  const data = request.data || {};
  const interviewId = docId(data.interviewId, 'interviewId');
  const ref = db().collection(INTERVIEWS).doc(interviewId);
  const pre = await ref.get();
  if (!pre.exists) throw new HttpsError('not-found', 'Video interview not found.');
  await requireScope(actor, pre.data().jobId);

  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data();
    if (d.status !== 'submitted') throw new HttpsError('failed-precondition', 'Only a submitted video interview can be scored.');
    if (d.jobId !== pre.data().jobId) throw new HttpsError('failed-precondition', 'The invite changed; try again.');
    const problem = L.validateScore(data, d.kitSnapshot, d.notAnsweredQuestionIds);
    if (problem) throw new HttpsError('invalid-argument', problem);
    const reviewRef = ref.collection('staff').doc('review');
    const linkedId = d.linkedInterviewId || interviewId;
    const ivRef = db().collection('Interviews').doc(linkedId);
    const [reviewSnap, ivSnap] = await Promise.all([tx.get(reviewRef), data.submit ? tx.get(ivRef) : Promise.resolve(null)]);
    const scores = reviewSnap.exists ? reviewSnap.data().scores || [] : [];
    const mine = scores.find((s) => s.panelistId === actor.id);
    if (mine && mine.submitted && !data.submit) {
      throw new HttpsError('failed-precondition', 'This scorecard is already submitted; resubmit it instead of saving a draft.');
    }
    if (data.submit && !ivSnap.exists) throw new HttpsError('failed-precondition', 'The linked interview record is missing.');

    const entry = {
      panelistId: actor.id,
      panelistName: actor.name,
      perQuestion: data.perQuestion.map((p) => ({ questionId: p.questionId, score: p.score, comments: p.comments })),
      overall: data.overall,
      recommendation: data.recommendation,
      // D-draft: false when the reviewer has not chosen yet (the recommendation is a placeholder). Absent counts as chosen.
      recommendationChosen: data.recommendationChosen !== false,
      comments: data.comments,
      submitted: data.submit,
      recordedAt: Timestamp.now(),
    };
    tx.set(reviewRef, { scores: L.upsertScore(scores, entry), updatedAt: now() }, { merge: true });
    if (data.submit) {
      const iv = ivSnap.data();
      const panel = Array.isArray(iv.panel) ? iv.panel : [];
      const panelIds = Array.isArray(iv.panelIds) ? iv.panelIds : panel.map((p) => p.id);
      const onPanel = panelIds.includes(actor.id);
      tx.update(ivRef, {
        ...(onPanel ? {} : { panel: [...panel, { id: actor.id, name: actor.name }], panelIds: [...panelIds, actor.id] }),
        updatedAt: now(),
      });
      tx.set(ivRef.collection('scores').doc(actor.id), {
        panelistId: actor.id,
        panelistName: actor.name,
        score: data.overall,
        comments: data.comments,
        recordedAt: now(),
      });
    }
    tx.set(
      db().collection('AuditLog').doc(),
      auditFields(actor, 'update', interviewId, `${data.submit ? 'Submitted' : 'Saved a draft'} video interview scorecard for ${d.candidateName}: overall ${data.overall}, ${data.recommendationChosen === false ? 'no recommendation yet' : data.recommendation}`)
    );
    return { ok: true, submitted: data.submit, linkedInterviewId: data.submit ? linkedId : null };
  });
});

// ── viSweepExpired (AC-10): hourly expiry and the 48 h / 12 h reminders ──

async function sweepVideoInterviews(nowDate) {
  const store = db();
  const nowMs = nowDate.getTime();
  const result = { expired: [], submittedPartial: [], reminded: [], reminderFailed: [] };

  const due = await store
    .collection(INTERVIEWS)
    .where('status', 'in', L.OPEN_STATUSES)
    .where('expiresAt', '<=', Timestamp.fromMillis(nowMs))
    .limit(500)
    .get();
  const byInviter = new Map();
  for (const s of due.docs) {
    const r = await store.runTransaction(async (tx) => {
      const snap = await tx.get(s.ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || !L.shouldExpire({ status: cur.status, expiresAtMs: toMs(cur.expiresAt) }, nowMs)) return null;
      // VI5.0: with a recorded answer the invite is submitted as partial (its own notices); otherwise it expires.
      const kind = await expireOrSubmitPartial(tx, s.ref, cur, SYSTEM_ACTOR);
      return { d: cur, kind };
    });
    if (!r) continue;
    const d = r.d;
    // Nothing more will be uploaded either way.
    await abortUnfinalized(s.id, d.attempts);
    if (r.kind === 'submit-partial') {
      result.submittedPartial.push(s.id);
      continue;
    }
    result.expired.push(s.id);
    if (d.createdBy?.id) {
      const list = byInviter.get(d.createdBy.id) || [];
      list.push({ ...d, id: s.id });
      byInviter.set(d.createdBy.id, list);
    }
  }
  // One notice per inviter per run.
  for (const [uid, list] of byInviter) {
    const names = list.slice(0, 20).map((d) => `${d.candidateName} (${d.jobTitle})`).join('; ');
    await store
      .collection('Notifications')
      .add(
        notificationFields({
          userId: uid,
          title: `Video interviews expired: ${list.length}`,
          body: `These candidates did not finish their video interview before the deadline: ${names}${list.length > 20 ? `; and ${list.length - 20} more` : ''}.`,
          type: 'general',
          relatedId: list[0].id || '',
          createdById: SYSTEM_ACTOR.id,
        })
      )
      .catch((err) => console.error('viSweepExpired: inviter notice failed', { inviter: uid, ...safeError(err) }));
  }

  const soon = await store
    .collection(INTERVIEWS)
    .where('status', 'in', L.OPEN_STATUSES)
    .where('expiresAt', '>', Timestamp.fromMillis(nowMs))
    .where('expiresAt', '<=', Timestamp.fromMillis(nowMs + 48 * 3600 * 1000))
    .limit(500)
    .get();
  for (const s of soon.docs) {
    const isDue = (d) =>
      L.autoReminderDue({ status: d.status, remindersSent: d.remindersSent, invitedAtMs: toMs(d.invitedAt), expiresAtMs: toMs(d.expiresAt), nowMs });
    if (!isDue(s.data())) continue;
    const out = await rotateAndSend(s.ref, {
      decide: (d) => (isDue(d) ? L.reminderDecision(withDeadline(d), nowMs) : { send: false, reason: 'not-due' }),
      counter: 'remindersSent',
      actor: SYSTEM_ACTOR,
      notifyBody: reminderBody,
    });
    if (out.sent) result.reminded.push(s.id);
    else if (out.reason === 'email-failed') result.reminderFailed.push(s.id);
  }
  return result;
}

const viSweepExpired = onSchedule(
  { schedule: 'every 60 minutes', region: REGION, secrets: [SMTP_PASSWORD, ...R2_SECRETS], timeoutSeconds: 540 },
  async () => {
    const r = await sweepVideoInterviews(new Date());
    console.log(
      `viSweepExpired: ${r.expired.length} expired, ${r.submittedPartial.length} submitted as partial, ${r.reminded.length} reminded, ${r.reminderFailed.length} reminder email(s) failed` +
        (r.reminderFailed.length ? ` (${r.reminderFailed.join(', ')})` : '')
    );
  }
);

module.exports = {
  createVideoInterviewInvites,
  viSession,
  viStartAnswer,
  viFinalizeAnswer,
  viSkipQuestion,
  viPlaybackUrl,
  viSubmitScore,
  viCancelInvite,
  viSendReminder,
  viResendMyLink,
  viSweepExpired,
  // For tests/vi-functions.test.ts: the Functions emulator does not run schedules.
  sweepVideoInterviews,
  commitFinalize,
  ViError,
};
