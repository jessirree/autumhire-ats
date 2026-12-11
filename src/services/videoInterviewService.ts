// Video interviews: every shared type, the Firestore access for VideoKits and
// the read side of VideoInterviews, and the client wrappers for the Cloud
// Function endpoints. Later waves import from here and never redefine these
// types (docs/video-interviews/00-orchestration-plan.md, Wave 0).
//
// Contract: docs/video-interviews/02-data-model.md and 03-api-contract.md,
// each with its "Delta 2026-12-10" section, which wins over the text above it.
//
// Hard rules this file keeps (CLAUDE.md, "Active work: Video Interviews"):
// - VideoInterviews is written only by Cloud Functions. Nothing here writes it.
// - The raw invite token is never stored. It lives in the URL path (/vi/:token)
//   and is sent only as `Authorization: Bearer` to the three token endpoints.
// - Video bytes never pass through here: the recorder PUTs straight to R2.
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type DocumentData,
  type Timestamp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../lib/firebase';
import { auditEntryFields, newAuditEntryRef } from './auditService';
import { validateVideoKit } from '../lib/videoInterviewPolicy';

// ── Kits ─────────────────────────────────────────────────────────────

export interface VideoQuestion {
  /** Stable, [A-Za-z0-9_-]{1,40}; used as the R2 path segment. */
  id: string;
  order: number;
  /** Shown to the candidate. */
  text: string;
  /** Optional hint shown to the candidate. */
  guidance?: string;
  /** Reviewers only. Never in the candidate-readable invite, never sent to /vi/:token. */
  rubric?: string;
  /** 0-120, default 30. */
  thinkSeconds: number;
  /** 30-300, default 120. */
  maxSeconds: number;
  /** 1-3, default 1. */
  attemptsAllowed: number;
}

/** A question as frozen on an invite: the rubric moves to staff/review (Delta 2026-12-10, DM-2). */
export type VideoQuestionSnapshot = Omit<VideoQuestion, 'rubric'>;

export interface VideoActor {
  id: string;
  name: string;
}

export interface VideoKit {
  id: string;
  title: string;
  description?: string;
  /** null = an org-wide template. */
  jobId?: string | null;
  questions: VideoQuestion[];
  practiceEnabled: boolean;
  allowAudioOnly: boolean;
  retentionDays: number;
  createdBy: VideoActor;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  archived: boolean;
}

/** What the kit builder edits; the service adds the id, audit fields and timestamps. */
export type VideoKitInput = Pick<
  VideoKit,
  'title' | 'description' | 'jobId' | 'questions' | 'practiceEnabled' | 'allowAudioOnly' | 'retentionDays'
>;

// ── Invites ──────────────────────────────────────────────────────────

export type VideoInterviewStatus = 'invited' | 'opened' | 'in-progress' | 'submitted' | 'expired' | 'cancelled';

export const VIDEO_INTERVIEW_STATUSES: readonly VideoInterviewStatus[] = [
  'invited',
  'opened',
  'in-progress',
  'submitted',
  'expired',
  'cancelled',
];

/** Statuses in which the candidate can still record. */
export const VIDEO_INTERVIEW_OPEN_STATUSES: readonly VideoInterviewStatus[] = ['invited', 'opened', 'in-progress'];

export type VideoRecommendation = 'recommended' | 'not-recommended' | 'on-hold';

export interface VideoAnswer {
  questionId: string;
  /** 1-based; the attempt that was kept. */
  attempt: number;
  /** R2 key: vi/{interviewId}/{questionId}/a{attempt}.{ext} */
  objectKey: string;
  /** Exactly what MediaRecorder produced. */
  mimeType: string;
  /** Client-reported, cross-checked by the server. */
  durationSec: number;
  /** The server's HeadObject size, not the client's. */
  sizeBytes: number;
  audioOnly: boolean;
  lowBandwidth: boolean;
  /** Server-stamped when the upload URL was issued. */
  startedAt: Timestamp;
  /** Server-stamped on finalize. */
  submittedAt: Timestamp;
  blurEvents: number;
  /** A3: times this attempt's upload was reissued after a failure (0-2). Shown to reviewers. */
  uploadRetries: number;
  /**
   * VER-1 (Delta 2026-12-11b): times this question was started again before
   * this answer was saved (an attempt reissued with no data in R2: a closed
   * page, a lost connection). Free for the candidate; shown to reviewers,
   * never returned by viSession. Absent on answers saved before VER-1: read as 0
   * (`answerRestarts` in src/lib/videoReview.ts).
   */
  restarts?: number;
  /**
   * VI3.0 (2026-12-11, AC-18): the object's ETag from HeadObject at finalize.
   * viPlaybackUrl refuses ('answer changed after submission') when the
   * object's ETag no longer matches, so an overwrite through a still-valid
   * single-PUT URL is never played back. Absent on answers finalized before VI3.0.
   */
  etag?: string | null;
  /** Reserved; always null this session. */
  transcript?: string | null;
}

/** One reviewer's scorecard. Lives in VideoInterviews/{id}/staff/review (DM-2), keyed by uid in practice. */
export interface VideoScoreEntry {
  panelistId: string;
  panelistName: string;
  /** score 1-5 per question (the five-button scorecard, 05-ui-spec). */
  perQuestion: { questionId: string; score: number; comments: string }[];
  /** 0-100, the same scale as Interviews scores/{uid}. */
  overall: number;
  recommendation: VideoRecommendation;
  /**
   * AC-20 (D-draft): false on a draft saved before the reviewer chose, when
   * `recommendation` is only the required placeholder ('on-hold'). Absent on
   * entries written before AC-20: treat as chosen.
   */
  recommendationChosen?: boolean;
  comments: string;
  /** Hidden from other reviewers in the UI until true (A12: UI-enforced). */
  submitted: boolean;
  recordedAt: Timestamp;
}

/**
 * A11: server bookkeeping. Every attempt the server has issued, finalized or
 * not, so attempt counts, A3 retries and finalize checks run in one
 * transaction. viSession never returns these.
 */
export interface VideoAttemptRecord {
  questionId: string;
  attempt: number;
  objectKey: string;
  mimeType: string;
  audioOnly: boolean;
  lowBandwidth: boolean;
  multipart: boolean;
  /** R2 multipart upload id, null for a single PUT. */
  uploadId: string | null;
  /** SHA-256 hex of the opaque completeToken handed to the client; null for a single PUT. */
  completeTokenHash: string | null;
  /** Server time the attempt was first issued. An A3 retry keeps it: the AC-7 timing check measures from here. */
  startedAt: Timestamp;
  /** A3: reissues of this same attempt so far (0-2). */
  uploadRetries: number;
  /** VER-1: reissues of this attempt that found no data in R2 (free restarts). Absent before VER-1: 0. */
  restartCount?: number;
  finalized: boolean;
}

/** A11: viStartAnswer rate limit (8 per token per minute), a fixed one-minute window. */
export interface VideoRateWindow {
  windowStart: Timestamp;
  count: number;
}

/**
 * VideoInterviews/{id}. Written only by Cloud Functions. Readable by the
 * candidate it belongs to (rules, M43), so rubrics and scorecards are not on
 * it: they are in staff/review. The candidate can still read their own
 * answers' blurEvents and uploadRetries, the attempts bookkeeping and
 * tokenHash (DM-2 lists this as accepted).
 */
export interface VideoInterview {
  id: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  jobId: string;
  jobTitle: string;
  kitId: string;
  /** Frozen on invite; editing the kit never changes a sent invite. Rubrics stripped (DM-2). */
  kitSnapshot: VideoQuestionSnapshot[];
  practiceEnabled: boolean;
  allowAudioOnly: boolean;
  /** SHA-256 hex of the raw token. The raw token is never stored. Replaced on every reminder or resend. */
  tokenHash: string;
  status: VideoInterviewStatus;
  /** 1.5x accommodation. */
  extendedTime: boolean;
  answers: VideoAnswer[];
  userAgent?: string;
  invitedAt: Timestamp;
  openedAt?: Timestamp | null;
  submittedAt?: Timestamp | null;
  expiresAt: Timestamp;
  /** Reminders, staff (viSendReminder) and automatic (sweeper) together: at most 2 per invite (06 H). */
  remindersSent: number;
  /** Candidate's own resends (viResendMyLink), at most 3. */
  resendsUsed: number;
  cancelledAt?: Timestamp | null;
  cancelledBy?: VideoActor | null;
  /** The linked Interviews/{id} once submitted (D3); the same id as this document. */
  linkedInterviewId?: string | null;
  /**
   * AC-19 (D-partial): questions the candidate used every attempt on and moved
   * past. A submitted interview with any is partial ("Partial, 4 of 5 answered").
   */
  notAnsweredQuestionIds?: string[];
  /**
   * VI5.0 (Maina, 2026-12-11): submitted by its deadline with at least one
   * answer, every unanswered question marked ("Partial: expired before
   * finishing, 3 of 5 answered"). Absent otherwise.
   */
  expiredBeforeFinishing?: boolean;
  createdBy: VideoActor;
  updatedAt: Timestamp;
  // A11 server-internal state.
  attempts: VideoAttemptRecord[];
  rateWindow?: VideoRateWindow | null;
}

/** VideoInterviews/{id}/staff/review: reviewer-only (DM-2). Rules: same readers as the parent's staff, no client writes. */
export interface VideoInterviewReview {
  /** questionId → rubric, copied from the kit on invite. */
  rubrics: Record<string, string>;
  scores: VideoScoreEntry[];
  updatedAt?: Timestamp | null;
}

// ── Endpoint types (03-api-contract.md + Delta 2026-12-10) ───────────

/** 1. createVideoInterviewInvites (callable; recruiter or admin, M45). */
export interface CreateVideoInvitesRequest {
  kitId: string;
  /** 1..100 */
  applicationIds: string[];
  /** 1..30, default 7 */
  expiresInDays: number;
  extendedTime?: boolean;
  /** Included in the email only; never stored with the link. */
  message?: string;
}

export type VideoInviteSkipReason =
  | 'not-found'
  | 'not-eligible'
  | 'already-invited'
  | 'no-email'
  | 'email-failed';

export interface CreateVideoInvitesResponse {
  /** No `link`: the raw token only ever goes to the candidate's inbox (Delta A1). */
  created: { interviewId: string; applicationId: string; candidateEmail: string }[];
  skipped: { applicationId: string; reason: VideoInviteSkipReason; detail?: string }[];
}

/** viSession and the other token endpoints' question shape: rubric stripped, times already extended. */
export interface ViSessionQuestion {
  id: string;
  order: number;
  text: string;
  guidance?: string;
  thinkSeconds: number;
  maxSeconds: number;
  attemptsAllowed: number;
}

/** 2. viSession: GET, Bearer token. */
export interface ViSessionResponse {
  interviewId: string;
  jobTitle: string;
  companyName: string;
  candidateFirstName: string;
  status: VideoInterviewStatus;
  /** ISO */
  expiresAt: string;
  extendedTime: boolean;
  practiceEnabled: boolean;
  allowAudioOnly: boolean;
  questions: ViSessionQuestion[];
  /**
   * pendingAttempt (AC-5): the latest attempt for the question that was
   * issued, never finalized and can still be retried under A3 (fewer than 2
   * reissues), or null. A session opened after a reload or a new link sends
   * it as retryOfAttempt, so an upload cut off mid-way never costs an attempt.
   */
  progress: {
    questionId: string;
    answered: boolean;
    /** AC-19: the candidate used every attempt and moved on (viSkipQuestion). Never true when answered. */
    notAnswered: boolean;
    attemptsUsed: number;
    pendingAttempt: number | null;
  }[];
}

/** 3. viStartAnswer: POST, Bearer token. */
export interface ViStartAnswerRequest {
  questionId: string;
  mimeType: string;
  audioOnly: boolean;
  lowBandwidth: boolean;
  multipart: boolean;
  /** A3: reissue this same attempt after a failed upload (latest, unfinalized, fewer than 2 retries). */
  retryOfAttempt?: number;
}

export interface ViStartAnswerResponse {
  attempt: number;
  objectKey: string;
  /** multipart === false: presigned PUT, 900 s. */
  uploadUrl?: string;
  /** multipart === true */
  uploadId?: string;
  /** A4: ceil(maxSeconds x 1.7e6 / 8 / 5 MiB) + 2 URLs, at least 3. */
  partUrls?: string[];
  /** Bytes per part except the last (5 MiB). */
  partSizeBytes?: number;
  completeToken?: string;
  /** Times this attempt has been reissued, including this one. */
  uploadRetries: number;
}

/** 4. viFinalizeAnswer: POST, Bearer token. */
export interface ViFinalizeAnswerRequest {
  questionId: string;
  attempt: number;
  durationSec: number;
  sizeBytes: number;
  blurEvents: number;
  userAgent: string;
  uploadId?: string;
  completeToken?: string;
  parts?: { partNumber: number; etag: string }[];
}

export interface ViFinalizeAnswerResponse {
  ok: true;
  answeredCount: number;
  totalQuestions: number;
  allAnswered: boolean;
  /** AC-19: this call submitted the interview (every question answered or marked not answered). */
  submitted: boolean;
}

/** 4b. viSkipQuestion: POST, Bearer token (AC-19, D-partial 2026-12-11). Only once every attempt for the question was issued. */
export interface ViSkipQuestionRequest {
  questionId: string;
}

/** The same shape as finalize: `submitted` true when this skip resolved the last open question. */
export type ViSkipQuestionResponse = ViFinalizeAnswerResponse;

/** 5. viPlaybackUrl (callable; recruiter, admin, or an HM in scope, M49). */
export interface ViPlaybackUrlRequest {
  interviewId: string;
  questionId: string;
}

export interface ViPlaybackUrlResponse {
  url: string;
  expiresInSec: 900;
  mimeType: string;
  audioOnly: boolean;
}

/** A2. viSubmitScore (callable; recruiter, admin, or an HM in scope, M48). Replaces the caller's own entry, keyed by auth uid. */
export interface ViSubmitScoreRequest {
  interviewId: string;
  perQuestion: { questionId: string; score: number; comments: string }[];
  overall: number;
  recommendation: VideoRecommendation;
  /** AC-20: false when the reviewer has not chosen (a draft only; a submit with false is refused). Default true. */
  recommendationChosen?: boolean;
  comments: string;
  /** false saves a draft; true submits, adds the caller to the linked Interview's panel and writes scores/{uid} (D3). */
  submit: boolean;
}

export interface ViSubmitScoreResponse {
  ok: true;
  submitted: boolean;
  /** The Interviews doc that received scores/{uid}; null for a draft. */
  linkedInterviewId: string | null;
}

/** A2. viCancelInvite (callable; recruiter or admin, M46). Refused once submitted. */
export interface ViCancelInviteRequest {
  interviewId: string;
}

export interface ViCancelInviteResponse {
  ok: true;
  status: 'cancelled';
}

/**
 * A2. viSendReminder (callable; recruiter or admin, M47). For 'invited' and
 * 'opened' it mints a fresh token (the old link stops working). For
 * 'in-progress' it never rotates: the candidate may be recording, so the
 * email has no link and says to carry on with the one they have (AC-9).
 */
export interface ViSendReminderRequest {
  /** 1..100 */
  interviewIds: string[];
}

export type VideoReminderSkipReason = 'not-found' | 'not-open' | 'limit-reached' | 'email-failed';

export interface ViSendReminderResponse {
  /** newLink: a fresh token was minted and emailed (false for an in-progress reminder). */
  sent: { interviewId: string; remindersSent: number; newLink: boolean }[];
  skipped: { interviewId: string; reason: VideoReminderSkipReason; detail?: string }[];
}

/** A2 (amended). viResendMyLink (callable; the candidate, own invite only, at most 3, M50). */
export interface ViResendMyLinkRequest {
  interviewId: string;
}

export interface ViResendMyLinkResponse {
  ok: true;
  resendsRemaining: number;
}

/** Error body of the three token endpoints: `{ error: code }` with the HTTP status beside each. */
export type ViErrorCode =
  | 'unauthorized' // 401: missing or unknown token
  | 'cancelled' // 409
  | 'expired' // 410
  | 'already_submitted' // 409
  | 'invalid_request' // 400
  | 'unknown_question' // 400
  | 'invalid_mime' // 400
  | 'tampered' // 400: duration or timing cross-check failed
  | 'retry_not_allowed' // 409: retryOfAttempt failed an A3 condition
  | 'upload_missing' // 409: HeadObject found nothing; re-upload this attempt
  | 'attempts_exhausted' // 429
  | 'attempts_remaining' // 409: viSkipQuestion on a question that still has attempts (AC-19)
  | 'rate_limited' // 429
  | 'complete_failed' // 502: CompleteMultipartUpload failed; retry finalize only
  | 'server_error'; // 500

// The class and the three token calls live in videoInterviewTokenApi.ts, which
// imports no Firebase, so the public /vi/:token flow never loads Auth. They
// are re-exported here so staff code keeps one import point.
export { ViApiError, viGetSession, viStartAnswer, viFinalizeAnswer, viSkipQuestion } from './videoInterviewTokenApi';

// ── Callables (Firebase Auth; the server checks role, active account and scope) ──

async function call<Req, Res>(name: string, req: Req): Promise<Res> {
  const callable = httpsCallable<Req, Res>(functions, name);
  const result = await callable(req);
  return result.data;
}

export function createVideoInterviewInvites(req: CreateVideoInvitesRequest): Promise<CreateVideoInvitesResponse> {
  return call<CreateVideoInvitesRequest, CreateVideoInvitesResponse>('createVideoInterviewInvites', req);
}

export function getVideoPlaybackUrl(req: ViPlaybackUrlRequest): Promise<ViPlaybackUrlResponse> {
  return call<ViPlaybackUrlRequest, ViPlaybackUrlResponse>('viPlaybackUrl', req);
}

export function submitVideoScore(req: ViSubmitScoreRequest): Promise<ViSubmitScoreResponse> {
  return call<ViSubmitScoreRequest, ViSubmitScoreResponse>('viSubmitScore', req);
}

export function cancelVideoInvite(req: ViCancelInviteRequest): Promise<ViCancelInviteResponse> {
  return call<ViCancelInviteRequest, ViCancelInviteResponse>('viCancelInvite', req);
}

export function sendVideoReminders(req: ViSendReminderRequest): Promise<ViSendReminderResponse> {
  return call<ViSendReminderRequest, ViSendReminderResponse>('viSendReminder', req);
}

export function resendMyVideoLink(req: ViResendMyLinkRequest): Promise<ViResendMyLinkResponse> {
  return call<ViResendMyLinkRequest, ViResendMyLinkResponse>('viResendMyLink', req);
}

// ── VideoKits: plain Firestore, audited in the same batch ────────────

const KITS = 'VideoKits';
const INTERVIEWS = 'VideoInterviews';

function toKit(id: string, data: DocumentData): VideoKit {
  return { id, ...data } as VideoKit;
}

function assertValidKit(input: VideoKitInput): void {
  const problems = validateVideoKit(input);
  if (problems.length) throw new Error(problems.join(' '));
}

/** Drops undefined values, which Firestore refuses, from the kit and its questions. */
function kitFields(input: VideoKitInput) {
  return {
    title: input.title.trim(),
    description: (input.description ?? '').trim(),
    jobId: input.jobId ?? null,
    questions: input.questions.map((q, i) => ({
      id: q.id,
      order: i + 1,
      text: q.text.trim(),
      guidance: (q.guidance ?? '').trim(),
      rubric: (q.rubric ?? '').trim(),
      thinkSeconds: q.thinkSeconds,
      maxSeconds: q.maxSeconds,
      attemptsAllowed: q.attemptsAllowed,
    })),
    practiceEnabled: input.practiceEnabled,
    allowAudioOnly: input.allowAudioOnly,
    retentionDays: input.retentionDays,
  };
}

/** Active kits, newest first (index: archived + updatedAt). With includeArchived, every kit. */
export async function listVideoKits(options: { includeArchived?: boolean } = {}): Promise<VideoKit[]> {
  const q = options.includeArchived
    ? query(collection(db, KITS), orderBy('updatedAt', 'desc'))
    : query(collection(db, KITS), where('archived', '==', false), orderBy('updatedAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => toKit(d.id, d.data()));
}

export async function getVideoKit(id: string): Promise<VideoKit | null> {
  const snap = await getDoc(doc(db, KITS, id));
  return snap.exists() ? toKit(snap.id, snap.data()) : null;
}

/**
 * Creates a kit. The kit and its AuditLog entry commit together, so a kit
 * never exists without its audit entry, and any failure (validation, rules,
 * network) is thrown for the caller to show. Recruiter or admin (M41).
 */
export async function createVideoKit(input: VideoKitInput, by: VideoActor): Promise<string> {
  assertValidKit(input);
  const ref = doc(collection(db, KITS));
  const batch = writeBatch(db);
  batch.set(ref, {
    ...kitFields(input),
    archived: false,
    createdBy: { id: by.id, name: by.name },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(newAuditEntryRef(), auditEntryFields(by, 'create', 'VideoKit', ref.id, `Created video kit "${input.title.trim()}"`));
  await batch.commit();
  return ref.id;
}

/** Replaces a kit's content. Sent invites keep their snapshot. Recruiter or admin (M41). */
export async function updateVideoKit(id: string, input: VideoKitInput, by: VideoActor): Promise<void> {
  assertValidKit(input);
  const batch = writeBatch(db);
  batch.update(doc(db, KITS, id), { ...kitFields(input), updatedAt: serverTimestamp() });
  batch.set(newAuditEntryRef(), auditEntryFields(by, 'update', 'VideoKit', id, `Edited video kit "${input.title.trim()}"`));
  await batch.commit();
}

/** Archive hides a kit from the invite picker without deleting it. Recruiter or admin (M41). */
export async function setVideoKitArchived(id: string, archived: boolean, by: VideoActor): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, KITS, id), { archived, updatedAt: serverTimestamp() });
  batch.set(
    newAuditEntryRef(),
    auditEntryFields(by, 'update', 'VideoKit', id, archived ? 'Archived video kit' : 'Restored video kit')
  );
  await batch.commit();
}

/** Admin only (M42). Invites already sent keep their snapshot, so deleting a kit orphans nothing. */
export async function deleteVideoKit(id: string, by: VideoActor): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, KITS, id));
  batch.set(newAuditEntryRef(), auditEntryFields(by, 'delete', 'VideoKit', id, 'Deleted video kit'));
  await batch.commit();
}

// ── VideoInterviews: reads only ──────────────────────────────────────

function toVideoInterview(id: string, data: DocumentData): VideoInterview {
  return { id, ...data } as VideoInterview;
}

/**
 * One job's invites, newest first (index: jobId + invitedAt, or jobId +
 * status + invitedAt with a status). The jobId equality is what lets the
 * rules prove an HM's query is in scope (M43); never drop it.
 */
export async function listVideoInterviewsForJob(jobId: string, status?: VideoInterviewStatus): Promise<VideoInterview[]> {
  const q = status
    ? query(collection(db, INTERVIEWS), where('jobId', '==', jobId), where('status', '==', status), orderBy('invitedAt', 'desc'))
    : query(collection(db, INTERVIEWS), where('jobId', '==', jobId), orderBy('invitedAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => toVideoInterview(d.id, d.data()));
}

/**
 * Every invite, newest first (recruiters and admins only: the rules refuse an
 * HM an unscoped query, M43, so HMs use listVideoInterviewsForJob per job).
 * Status and kit filters are applied by the caller; there is no
 * status + invitedAt index.
 */
export async function listVideoInterviews(max = 500): Promise<VideoInterview[]> {
  const snap = await getDocs(query(collection(db, INTERVIEWS), orderBy('invitedAt', 'desc'), limit(max)));
  return snap.docs.map((d) => toVideoInterview(d.id, d.data()));
}

/**
 * One application's invites (VI5.6, CandidateDetail). The jobId equality is
 * what lets the rules prove an HM's query is in scope (M43); equality on two
 * fields needs no composite index. Newest first, sorted here.
 */
export async function listVideoInterviewsForApplication(jobId: string, applicationId: string): Promise<VideoInterview[]> {
  const snap = await getDocs(
    query(collection(db, INTERVIEWS), where('jobId', '==', jobId), where('applicationId', '==', applicationId))
  );
  const millis = (iv: VideoInterview) => (iv.invitedAt && typeof iv.invitedAt.toMillis === 'function' ? iv.invitedAt.toMillis() : 0);
  return snap.docs.map((d) => toVideoInterview(d.id, d.data())).sort((a, b) => millis(b) - millis(a));
}

/** The signed-in candidate's own invites (index: candidateId + invitedAt). */
export async function listMyVideoInterviews(candidateId: string): Promise<VideoInterview[]> {
  const snap = await getDocs(
    query(collection(db, INTERVIEWS), where('candidateId', '==', candidateId), orderBy('invitedAt', 'desc'))
  );
  return snap.docs.map((d) => toVideoInterview(d.id, d.data()));
}

export async function getVideoInterview(id: string): Promise<VideoInterview | null> {
  const snap = await getDoc(doc(db, INTERVIEWS, id));
  return snap.exists() ? toVideoInterview(snap.id, snap.data()) : null;
}

/** Staff only: rubrics and scorecards (DM-2). Null before the server has written it. */
export async function getVideoInterviewReview(id: string): Promise<VideoInterviewReview | null> {
  const snap = await getDoc(doc(db, INTERVIEWS, id, 'staff', 'review'));
  return snap.exists() ? (snap.data() as VideoInterviewReview) : null;
}
