// Video interviews (Wave 0): the pure rules shared by the client service, the
// screens and the unit tests. No Firebase import here, so
// tests/videoInterviewPolicy.test.ts runs without an emulator. The Cloud
// Functions (CommonJS) keep their own copy of the server-side checks; the
// numbers below are the contract (docs/video-interviews/03-api-contract.md,
// "Delta 2026-12-10"), so a change here is a contract change.
import type { ApplicationStatus } from '../services/applicationService';
import type { VideoKitInput, VideoQuestion } from '../services/videoInterviewService';

/**
 * D6: an application can be invited unless it has reached one of these.
 * Decided by the stored key, never by the label ('applied' shows as "New").
 * There is no shared terminal list elsewhere (BULK_LOCKED_STATUSES also
 * locks 'offer', which is not terminal for an invite), so this is the one.
 */
export const VI_TERMINAL_APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  'hired',
  'regretted',
  'rejected',
  'withdrawn',
];

export function isVideoInviteEligible(app: { status: ApplicationStatus; archived?: boolean }): boolean {
  return !app.archived && !VI_TERMINAL_APPLICATION_STATUSES.includes(app.status);
}

/** Ranges from 02-data-model.md §1. */
export const VI_LIMITS = {
  thinkSeconds: { min: 0, max: 120, default: 30 },
  maxSeconds: { min: 30, max: 300, default: 120 },
  attemptsAllowed: { min: 1, max: 3, default: 1 },
  retentionDays: { min: 30, max: 730, default: 365 },
  questions: { min: 1, max: 20 },
  titleMax: 120,
  questionTextMax: 1000,
  guidanceMax: 1000,
  rubricMax: 2000,
  invitesPerCall: 100,
  expiresInDays: { min: 1, max: 30, default: 7 },
  messageMax: 2000,
  /** Staff and automatic reminders together, per invite (06-acceptance-criteria H). */
  remindersMax: 2,
  resendsMax: 3,
  uploadRetriesMax: 2,
  perQuestionScore: { min: 1, max: 5 },
  overallScore: { min: 0, max: 100 },
  commentsMax: 4000,
} as const;

/** Extended time (1.5x), rounded up. The server applies it; the client never does accommodation maths. */
export function extendSeconds(seconds: number, extendedTime: boolean): number {
  return extendedTime ? Math.ceil(seconds * 1.5) : seconds;
}

/**
 * A4: multipart part URLs scale with the (already extended) answer cap:
 * ceil(maxSeconds x 1.7 Mbps / 8 / 5 MiB) + 2, never fewer than 3.
 */
export const VI_PART_SIZE_BYTES = 5 * 1024 * 1024;
export function partUrlCount(maxSeconds: number): number {
  return Math.max(3, Math.ceil((maxSeconds * 1.7e6) / 8 / VI_PART_SIZE_BYTES) + 2);
}

/**
 * D-size (Maina, 2026-12-11): the largest upload an honest answer can make,
 * the same number the server checks on finalize (functions/videoInterviewsLogic.js
 * maxUploadBytes). maxSeconds is the already-extended cap; the 5 s is the AC-7
 * duration slack, so a full-length answer always fits. Double the standard
 * bitrate (1.5 Mbps video + 96 kbps audio) plus 1 MiB for the container.
 */
export const VI_DURATION_SLACK_SEC = 5;
export function maxUploadBytes(maxSeconds: number): number {
  return Math.ceil(((maxSeconds + VI_DURATION_SLACK_SEC) * 2 * (1_500_000 + 96_000)) / 8) + 1024 * 1024;
}

export function newVideoQuestion(order: number, id?: string): VideoQuestion {
  return {
    id: id ?? `q_${Math.random().toString(36).slice(2, 10)}`,
    order,
    text: '',
    thinkSeconds: VI_LIMITS.thinkSeconds.default,
    maxSeconds: VI_LIMITS.maxSeconds.default,
    attemptsAllowed: VI_LIMITS.attemptsAllowed.default,
  };
}

function inRange(n: number, r: { min: number; max: number }): boolean {
  return Number.isInteger(n) && n >= r.min && n <= r.max;
}

/**
 * Problems with a kit, as sentences for the kit builder to show. Empty means
 * valid. The service refuses to write a kit that fails this, so a bad kit is
 * stopped before Firestore rather than at invite time.
 */
export function validateVideoKit(kit: VideoKitInput): string[] {
  const problems: string[] = [];
  const title = kit.title.trim();
  if (!title) problems.push('Give the kit a title.');
  else if (title.length > VI_LIMITS.titleMax) problems.push(`Keep the title under ${VI_LIMITS.titleMax} characters.`);
  if (kit.questions.length < VI_LIMITS.questions.min) problems.push('Add at least one question.');
  if (kit.questions.length > VI_LIMITS.questions.max) problems.push(`A kit can have at most ${VI_LIMITS.questions.max} questions.`);
  if (!inRange(kit.retentionDays, VI_LIMITS.retentionDays)) {
    problems.push(`Keep recordings between ${VI_LIMITS.retentionDays.min} and ${VI_LIMITS.retentionDays.max} days.`);
  }
  const ids = new Set<string>();
  kit.questions.forEach((q, i) => {
    const n = i + 1;
    // The id becomes an R2 path segment (vi/{interviewId}/{questionId}/a1.webm).
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(q.id)) problems.push(`Question ${n} has an invalid id.`);
    if (ids.has(q.id)) problems.push(`Question ${n} repeats another question's id.`);
    ids.add(q.id);
    if (!q.text.trim()) problems.push(`Question ${n} has no text.`);
    else if (q.text.length > VI_LIMITS.questionTextMax) problems.push(`Question ${n} is too long.`);
    if ((q.guidance ?? '').length > VI_LIMITS.guidanceMax) problems.push(`Question ${n}'s guidance is too long.`);
    if ((q.rubric ?? '').length > VI_LIMITS.rubricMax) problems.push(`Question ${n}'s rubric is too long.`);
    if (!inRange(q.thinkSeconds, VI_LIMITS.thinkSeconds)) {
      problems.push(`Question ${n}: thinking time must be ${VI_LIMITS.thinkSeconds.min} to ${VI_LIMITS.thinkSeconds.max} seconds.`);
    }
    if (!inRange(q.maxSeconds, VI_LIMITS.maxSeconds)) {
      problems.push(`Question ${n}: answer time must be ${VI_LIMITS.maxSeconds.min} to ${VI_LIMITS.maxSeconds.max} seconds.`);
    }
    if (!inRange(q.attemptsAllowed, VI_LIMITS.attemptsAllowed)) {
      problems.push(`Question ${n}: attempts must be ${VI_LIMITS.attemptsAllowed.min} to ${VI_LIMITS.attemptsAllowed.max}.`);
    }
  });
  return problems;
}

/**
 * A8: where the three token endpoints live. VITE_VI_API_BASE wins when set;
 * otherwise the emulator (VITE_USE_EMULATOR === 'true') or the deployed
 * us-central1 functions of this project. No trailing slash.
 */
export function resolveViApiBase(env: {
  VITE_VI_API_BASE?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_USE_EMULATOR?: string;
}): string {
  const explicit = (env.VITE_VI_API_BASE ?? '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const projectId = (env.VITE_FIREBASE_PROJECT_ID ?? '').trim();
  if (!projectId) throw new Error('Video interviews: VITE_FIREBASE_PROJECT_ID is not set, so the API address is unknown.');
  if (env.VITE_USE_EMULATOR === 'true') return `http://127.0.0.1:5001/${projectId}/us-central1`;
  return `https://us-central1-${projectId}.cloudfunctions.net`;
}

/**
 * "About {n} minutes": the kit builder's readout and the candidate landing
 * page use this one function, so both say the same number. Every question's
 * thinking time plus its full answer time, rounded up to whole minutes, at
 * least 1. It is the most an interview can take (answers can stop early),
 * excluding the device check. Pass the times the candidate will actually get
 * (viSession's are already extended).
 */
export function aboutMinutes(questions: readonly { thinkSeconds: number; maxSeconds: number }[]): number {
  const total = questions.reduce((sum, q) => sum + Math.max(0, q.thinkSeconds) + Math.max(0, q.maxSeconds), 0);
  return Math.max(1, Math.ceil(total / 60));
}

/** D3: the linked Interviews doc's duration, the answers' total rounded up to whole minutes (at least 1). */
export function videoInterviewDurationMinutes(answers: { durationSec: number }[]): number {
  const total = answers.reduce((sum, a) => sum + Math.max(0, a.durationSec), 0);
  return Math.max(1, Math.ceil(total / 60));
}
