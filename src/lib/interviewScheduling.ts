// Pure rules for the interview scheduler (Wave I batch I2: C15, C16, C19b,
// C20). No Firestore here, so tests/interviewScheduling.test.ts can cover it
// without an emulator; InterviewsPage.tsx feeds it the loaded data.
import { format } from 'date-fns';
import type { Application, ApplicationStatus } from '../services/applicationService';
import type { Job, JobStatus } from '../services/jobService';

/** Shortlisted candidates, plus those already at interview (a second round). */
export const SCHEDULABLE_APPLICATION_STATUSES: readonly ApplicationStatus[] = ['shortlisted', 'interview'];

/**
 * Jobs the scheduler never offers. Closed is deliberately NOT here: a job
 * closes to applications and is interviewed afterwards, so hiding Closed jobs
 * would make scheduling impossible exactly when it's needed.
 */
export const UNSCHEDULABLE_JOB_STATUSES: readonly JobStatus[] = ['Draft', 'Pending', 'Cancelled'];

export function isSchedulableApplication(app: Pick<Application, 'status' | 'archived'>): boolean {
  return !app.archived && SCHEDULABLE_APPLICATION_STATUSES.includes(app.status);
}

/** Hires per job id. Pass every application, archived ones included: an archived hire is still a hire. */
export function hiredCountByJob(apps: Pick<Application, 'jobId' | 'status'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const app of apps) {
    if (app.status === 'hired') counts.set(app.jobId, (counts.get(app.jobId) ?? 0) + 1);
  }
  return counts;
}

/**
 * C16: there is no Hired/Filled job status (JobStatus in jobService.ts), so
 * "filled" means the job's hires have reached its number of positions. Job
 * has no positions field; the number lives on the requisition the job was
 * published from (Requisition.vacancies, Requisitions/{Job.requisitionId}).
 * A job with no requisition, or a requisition with no usable number, counts
 * as one position, so its first hire fills it.
 */
export function vacanciesFor(job: Pick<Job, 'requisitionId'>, vacanciesByRequisitionId: Map<string, number>): number {
  const n = job.requisitionId ? vacanciesByRequisitionId.get(job.requisitionId) : undefined;
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export function isJobFilled(hired: number, vacancies: number): boolean {
  return hired >= vacancies;
}

/** The jobs the scheduler's job picker offers, in the order given. */
export function schedulableJobs<J extends Pick<Job, 'id' | 'status' | 'requisitionId'>>(
  jobs: J[],
  hiredByJob: Map<string, number>,
  vacanciesByRequisitionId: Map<string, number>
): J[] {
  return jobs.filter(
    (job) =>
      !UNSCHEDULABLE_JOB_STATUSES.includes(job.status) &&
      !isJobFilled(hiredByJob.get(job.id) ?? 0, vacanciesFor(job, vacanciesByRequisitionId))
  );
}

const DATETIME_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * One start time per candidate, as datetime-local strings (what Interview.
 * scheduledAt stores). Shared slot: every candidate gets `start`. Staggered:
 * candidate i starts i * durationMinutes after `start`. The arithmetic is on
 * the wall-clock value itself (via UTC, never the machine's zone), so the
 * result does not shift with the browser's time zone or a DST change.
 */
export function interviewSlots(start: string, count: number, durationMinutes: number, stagger: boolean): string[] {
  const m = DATETIME_LOCAL.exec(start);
  if (!m) throw new Error(`Not a datetime-local value: "${start}"`);
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const step = stagger ? Math.max(0, durationMinutes) * 60_000 : 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(base + i * step);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  });
}

export type InterviewMode = 'in-person' | 'video' | 'phone' | 'async-video';

export const INTERVIEW_MODE_LABELS: Record<InterviewMode, string> = {
  'in-person': 'In person',
  video: 'Video call',
  phone: 'Phone call',
  'async-video': 'Video interview (recorded)',
};

/**
 * The date and time as written in invitation bodies, e.g. "Tuesday 15 June
 * 2027 at 10:00". scheduledAt is a datetime-local value (no zone), parsed and
 * formatted in the same local zone, so the wall-clock time the scheduler
 * typed is the one the recipient reads. Falls back to the raw value rather
 * than printing "Invalid Date".
 */
export function formatInterviewWhen(scheduledAt: string): string {
  const d = new Date(scheduledAt);
  if (Number.isNaN(d.getTime())) return scheduledAt;
  return format(d, "EEEE d MMMM yyyy 'at' HH:mm");
}
