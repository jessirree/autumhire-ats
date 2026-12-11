// Video interviews, staff side (Wave 4): the pure helpers behind the tracker,
// the review player and the compare grid. No Firebase or React import, so
// tests/videoReview.test.ts runs in plain node.
import type { VideoInterviewStatus, VideoScoreEntry } from '../services/videoInterviewService';

// ── Labels and links ─────────────────────────────────────────────────

export const VIDEO_STATUS_LABELS: Record<VideoInterviewStatus, string> = {
  invited: 'Invited',
  opened: 'Opened',
  'in-progress': 'In progress',
  submitted: 'Submitted',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

/** The role-prefixed base of the staff video pages. The hiring-manager URL segment is `hiring`. */
export function videoInterviewsBase(role: string | undefined): string {
  if (role === 'admin') return '/admin/video-interviews';
  if (role === 'hiring-manager') return '/hiring/video-interviews';
  return '/recruiter/video-interviews';
}

// ── Blind review (VI-4) ──────────────────────────────────────────────

export interface BlindInput {
  interviewId: string;
  name: string;
  email?: string;
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;
  photoUrl?: string;
}

export interface BlindView {
  name: string;
  /** Initials for the avatar; a neutral "#" while blind. */
  initials: string;
  email?: string;
  age?: number;
  gender?: string;
  nationality?: string;
  photoUrl?: string;
}

/** The blind label, "Candidate" plus a hash and the first six characters of the interview id, upper-cased. */
export function blindLabel(interviewId: string): string {
  return `Candidate #${interviewId.slice(0, 6).toUpperCase()}`;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Whole years between an ISO date of birth (YYYY-MM-DD) and `now`; undefined when it cannot be read. */
export function ageFrom(dateOfBirth: string | undefined, now: Date): number | undefined {
  if (!dateOfBirth) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d)) age -= 1;
  return age >= 0 && age < 130 ? age : undefined;
}

/** What may be displayed. Blind masks name, photo, age, gender, nationality and email (the email can carry the name). */
export function blindCandidate(c: BlindInput, blind: boolean, now: Date = new Date()): BlindView {
  if (blind) return { name: blindLabel(c.interviewId), initials: '#' };
  return {
    name: c.name,
    initials: initialsOf(c.name),
    email: c.email,
    age: ageFrom(c.dateOfBirth, now),
    gender: c.gender || undefined,
    nationality: c.nationality || undefined,
    photoUrl: c.photoUrl || undefined,
  };
}

// ── Score maths (INT-3) ──────────────────────────────────────────────

/**
 * The roll-up (D-score, Maina 2026-12-11): (mean - 1) / 4 x 100, rounded, so
 * the 1-5 scale maps end to end onto 0-100: all 1s are 0, all 3s are 50 (the
 * true middle), all 5s are 100. The same 0-100 scale as Interviews
 * scores/{uid}. Replaced mean x 20, which put the floor at 20 and the middle
 * at 60 and flattered weak candidates next to the panel scores. No scores
 * gives 0. Questions marked not answered are never scored, so never counted.
 */
export function overallFromPerQuestion(scores: number[]): number {
  if (scores.length === 0) return 0;
  const mean = scores.reduce((s, n) => s + n, 0) / scores.length;
  return Math.round(((mean - 1) / 4) * 100);
}

// ── Restarts (VER-1, Delta 2026-12-11b) ──────────────────────────────

/** Restarts on a saved answer; answers saved before VER-1 have none and read as 0. */
export function answerRestarts(answer: { restarts?: number } | undefined): number {
  const n = answer?.restarts;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

/** "Answer re-sent or restarted 2 times before submitting" (VER-1 audit #1: the server cannot tell a re-sent recording from a new take); null at 0, so no badge, card line or report line is shown. */
export function restartLabel(n: number): string | null {
  if (!Number.isInteger(n) || n <= 0) return null;
  return `Answer re-sent or restarted ${n} ${n === 1 ? 'time' : 'times'} before submitting`;
}

export const RESTART_TIP =
  "The candidate's answer was sent again, or started again before it was saved — for example after a dropped connection or closing the page. This is allowed and doesn't use up a take.";

// ── Partial interviews (AC-19, D-partial) ────────────────────────────

interface PartialInput {
  status: string;
  kitSnapshot: { id: string }[];
  answers: { questionId: string }[];
  notAnsweredQuestionIds?: string[];
  /** VI5.0: submitted by the deadline sweep, not by the candidate. */
  expiredBeforeFinishing?: boolean;
}

/** Questions the candidate used every attempt on and moved past (never one that has an answer). */
export function notAnsweredIds(iv: PartialInput): Set<string> {
  const answered = new Set(iv.answers.map((a) => a.questionId));
  return new Set((iv.notAnsweredQuestionIds ?? []).filter((id) => !answered.has(id)));
}

/** "Partial, 4 of 5 answered" (VI5.0: "Partial: expired before finishing, 3 of 5 answered") for a submitted interview with a question not answered; null otherwise. */
export function partialLabel(iv: PartialInput): string | null {
  if (iv.status !== 'submitted' || notAnsweredIds(iv).size === 0) return null;
  const kitIds = new Set(iv.kitSnapshot.map((q) => q.id));
  const answered = new Set(iv.answers.map((a) => a.questionId).filter((id) => kitIds.has(id)));
  if (iv.expiredBeforeFinishing) return `Partial: expired before finishing, ${answered.size} of ${iv.kitSnapshot.length} answered`;
  return `Partial, ${answered.size} of ${iv.kitSnapshot.length} answered`;
}

export interface PanelAverage {
  /** Mean of the submitted scorecards' overall, rounded to an integer; null with none. */
  overall: number | null;
  /** questionId → mean score to one decimal. */
  perQuestion: Record<string, number>;
  count: number;
}

/** Submitted entries only: a draft never counts towards the average. */
export function panelAverage(entries: VideoScoreEntry[]): PanelAverage {
  const submitted = entries.filter((e) => e.submitted);
  if (submitted.length === 0) return { overall: null, perQuestion: {}, count: 0 };
  const overall = Math.round(submitted.reduce((s, e) => s + e.overall, 0) / submitted.length);
  const sums = new Map<string, { total: number; n: number }>();
  for (const e of submitted) {
    for (const pq of e.perQuestion) {
      const cur = sums.get(pq.questionId) ?? { total: 0, n: 0 };
      cur.total += pq.score;
      cur.n += 1;
      sums.set(pq.questionId, cur);
    }
  }
  const perQuestion: Record<string, number> = {};
  sums.forEach((v, k) => {
    perQuestion[k] = Math.round((v.total / v.n) * 10) / 10;
  });
  return { overall, perQuestion, count: submitted.length };
}

/**
 * Panel isolation (A12, UI-enforced): other reviewers' scorecards are
 * returned only once this reviewer's own is submitted, and then only the
 * submitted ones. Until then the result is empty, so nothing can render.
 */
export function visiblePanelScores(entries: VideoScoreEntry[], uid: string): VideoScoreEntry[] {
  const mine = entries.find((e) => e.panelistId === uid);
  if (!mine || !mine.submitted) return [];
  return entries.filter((e) => e.submitted);
}

// ── Compare grid (VI-4) ──────────────────────────────────────────────

export type CompareSortMode = 'score' | 'submitted' | 'random';

export interface CompareSortable {
  /** This reviewer's score for the question; null when not scored. */
  score: number | null;
  submittedAtMs: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Score descending (unscored last), submission time ascending, or a seeded shuffle stable for a seed. Never mutates. */
export function compareSort<T extends CompareSortable>(cards: readonly T[], mode: CompareSortMode, seed: number): T[] {
  const out = [...cards];
  if (mode === 'score') {
    return out.sort((a, b) => {
      if (a.score === null && b.score === null) return a.submittedAtMs - b.submittedAtMs;
      if (a.score === null) return 1;
      if (b.score === null) return -1;
      return b.score - a.score || a.submittedAtMs - b.submittedAtMs;
    });
  }
  if (mode === 'submitted') return out.sort((a, b) => a.submittedAtMs - b.submittedAtMs);
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ── Invite deadline (INT-2) ──────────────────────────────────────────

export type DeadlineChoice = '3' | '7' | '14' | 'custom';

/** Days for the chosen deadline; null when a custom value is not a whole number from 1 to 30. */
export function deadlineDays(choice: DeadlineChoice, customDays: number | null): number | null {
  if (choice !== 'custom') return Number(choice);
  if (customDays === null || !Number.isInteger(customDays)) return null;
  return customDays >= 1 && customDays <= 30 ? customDays : null;
}

export function deadlineFrom(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

/** "in 2 days", "in 5 h", "in 12 min" or "passed". */
export function relativeDeadline(expiresAt: Date, now: Date): string {
  const ms = expiresAt.getTime() - now.getTime();
  if (ms <= 0) return 'passed';
  const min = Math.floor(ms / 60000);
  if (min < 60) return `in ${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `in ${h} h`;
  const days = Math.floor(h / 24);
  return `in ${days} ${days === 1 ? 'day' : 'days'}`;
}
