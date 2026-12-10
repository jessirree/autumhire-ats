import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  runTransaction,
  writeBatch,
  deleteField,
  arrayUnion,
  Timestamp,
  Transaction,
  type DocumentReference,
  type DocumentSnapshot,
  type FieldValue,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { auditEntryFields, logAudit, newAuditEntryRef } from './auditService';
import { getRequisitionById, getRequisitionsForJob } from './requisitionService';
import type { JobQuestionType, QuestionChoice, RequirementMapping } from './questionBankService';
import type { EducationLevel } from '../lib/education';
import { computeHiringTeamIds, hiringTeamIdsOf, isRecruiterOrAdmin } from '../lib/permissions';
import { incompleteAdvertMessage } from '../lib/advertCompleteness';
import { mergeHiringTeam } from '../lib/hiringTeamMerge';
import { chooseOfferResponseRecipient, FALLBACK_SOURCES } from '../lib/offerRecipient';

export type { QuestionChoice, RequirementMapping };

// Re-exported so CreateJob.tsx can call updateJob with { field: deleteField() }
// without importing firebase/firestore itself (CLAUDE.md: components never
// import firebase/firestore directly — services own all Firestore access).
export { deleteField };

export type JobStatus =
  | 'Draft'
  | 'Pending'
  | 'Active'
  | 'Closed'
  | 'Re-advertised'
  | 'Cancelled';

export interface ScreeningQuestion {
  id: string;
  text: string;
  type: JobQuestionType;
  mandatory: boolean;
  instructions: string;
  /** Expected answer used for auto-scoring checkbox questions ('yes'/'no'). */
  expectedAnswer?: string;
  /** Points awarded when the answer matches / passes. */
  score?: number;
  /** Per-choice scoring for 'checkbox' (Yes/No) and 'dropdown' (Multiple Choice) questions. */
  choices?: QuestionChoice[];
  /** Candidate-matching spec §4 — see RequirementMapping. */
  requirementField?: RequirementMapping;
  /** Input range for 'number' questions, e.g. the default experience question's 0-60. */
  min?: number;
  max?: number;
  /**
   * Standard pre-screening question (education/experience, row 3.11+).
   * Fixed wording and type, not editable or deletable by a recruiter.
   */
  locked?: boolean;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface Job {
  id: string;
  referenceNumber: string;
  title: string;
  department: string;
  location: string;
  jobType: string;
  remoteType: string;
  category?: string;
  tags?: string;
  currency?: string;
  salaryMin?: string;
  salaryMax?: string;
  description: string;
  /**
   * JE-2 / JA-2 (I6.1): the job grade, a short code like the requisition's
   * (GRADE_REGEX in requisitionService). Required to publish. Optional here
   * because jobs saved before I6.1 have none; those still load and show
   * "Not graded" (JobViewPage).
   */
  grade?: string;
  status: JobStatus;
  advertType: 'internal' | 'external';
  isConfidential: boolean;
  showOnCareerSite: boolean;
  isFeatured: boolean;
  requireResume: boolean;
  requireCoverLetter: boolean;
  /** When true, ApplicationForm.tsx shows the "other supporting documents" upload. */
  allowOtherDocuments: boolean;
  /** Guidance for hiring managers/panel on what to look for when shortlisting. */
  shortlistingCriteria?: string;
  /** Archived adverts are hidden from active staff views but never deleted. */
  archived?: boolean;
  closingDate?: string; // yyyy-mm-dd
  questions: ScreeningQuestion[];
  hiringTeam: TeamMember[];
  /**
   * SEC-3 (I5): the uids of the hiring team, plus the requisition's hiring
   * manager (always on the team). firestore.rules reads this to decide which
   * hiring managers may see and act on the job's candidates (`inScope`).
   * Written by createJob/updateJob whenever hiringTeam is saved; jobs saved
   * before I5 get it from scripts/backfill-hiring-team-ids.cjs. Optional so
   * those older jobs still load (read with hiringTeamIdsOf()).
   */
  hiringTeamIds?: string[];
  coordinatorId?: string;
  requisitionId?: string;
  hiringWorkflow?: string;
  source?: string;
  /** Total recruitment cost for this vacancy (advertising, agency, etc.) — feeds cost reports. */
  recruitmentCost?: number;
  /**
   * Candidate-matching spec §2.3 job requirements. All optional — a job
   * with none of these set is legitimate and simply produces no match
   * score (step 4). Published on the advert: spec §3.3 is explicit that
   * requirements are public and only the match itself is private, so
   * JobDetail.tsx showing these is intended, not a leak — do not restrict
   * read access to them later under the assumption they need protecting.
   */
  minYearsExperience?: number;
  minEducation?: EducationLevel;
  /** Ids into Skills — resolve to current names on read (skillService.getSkills), same taxonomy-integrity reasoning as the candidate profile's skillIds. */
  requiredSkillIds?: string[];
  /**
   * Names denormalized from Skills at save time, parallel to
   * requiredSkillIds. Exists only because the public job advert
   * (JobDetail.tsx) is readable by a signed-out visitor, who cannot read
   * the Skills collection (its rule requires isActive(), i.e. signed in) —
   * this is what that page renders instead of resolving ids live. Can go
   * stale if a skill is renamed after being required, same as every other
   * denormalized name in this codebase (jobTitle, candidateName,
   * panelistName); staff-facing screens should still resolve the live name
   * from requiredSkillIds.
   */
  requiredSkillNames?: string[];
  workAuthorizationRequired?: boolean;
  postedAt?: Timestamp | null;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  createdBy?: string;
  createdByName?: string;
}

export type JobInput = Omit<
  Job,
  'id' | 'referenceNumber' | 'postedAt' | 'createdAt' | 'updatedAt'
>;

/**
 * updateJob performs a partial merge via updateDoc(), where an omitted key
 * means "leave this field alone" — not "clear it". A caller that wants to
 * clear an optional field (e.g. a recruiter who sets, then removes, a
 * minimum years requirement) must say so explicitly with deleteField(),
 * the same shape CandidateDashboard/profileService use for the identical
 * problem on the Users document.
 */
export type JobInputUpdate = {
  [K in keyof JobInput]?: JobInput[K] | FieldValue;
};

const JOBS = 'Jobs';

// Sequential JOB-YYYY-#### reference numbers, transaction-guarded.
async function getNextJobReference(): Promise<string> {
  const year = new Date().getFullYear();
  const counterRef = doc(db, 'Counters', 'jobs');
  const sequence = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const data = snap.exists() ? (snap.data() as { year: number; current: number }) : null;
    const current = data && data.year === year ? data.current : 0;
    const next = current + 1;
    tx.set(counterRef, { year, current: next });
    return next;
  });
  return `JOB-${year}-${String(sequence).padStart(4, '0')}`;
}

function toJob(id: string, data: any): Job {
  return {
    questions: [],
    hiringTeam: [],
    isConfidential: false,
    showOnCareerSite: true,
    isFeatured: false,
    requireResume: true,
    requireCoverLetter: false,
    allowOtherDocuments: false,
    advertType: 'external',
    ...data,
    id,
  } as Job;
}

/**
 * "The hiring manager" for a job, with the offer's approver first when there
 * is one (I6 follow-up F2): the rule is chooseOfferResponseRecipient
 * (src/lib/offerRecipient.ts, the same as the Cloud Function's
 * functions/offerRecipient.js). Since I6.0 the first HM on the hiring team
 * can be a panel member who joined, so the team is only a logged fallback.
 * Returns null if nothing resolves: callers skip notifying rather than guess.
 */
export async function getHiringManagerId(job: Job, approverId?: string | null): Promise<string | null> {
  const [requisition, approverSnap] = await Promise.all([
    job.requisitionId ? getRequisitionById(job.requisitionId) : Promise.resolve(null),
    approverId ? getDoc(doc(db, 'Users', approverId)) : Promise.resolve(null),
  ]);
  const approverRole = approverSnap?.exists() ? (approverSnap.data() as { role?: string }).role : undefined;
  const choice = chooseOfferResponseRecipient({
    approver: approverId ? { id: approverId, role: approverRole } : null,
    requisitionHmId: requisition?.hiringManagerId ?? null,
    job: job as Job & { hiringManagerId?: string },
  });
  if (choice && FALLBACK_SOURCES.includes(choice.source)) {
    console.warn(`Offer notice for job ${job.id}: no named hiring manager, falling back to the ${choice.source} (${choice.id})`);
  }
  return choice?.id ?? null;
}

/** Returns true when the job's closing date is in the past. */
export function isPastDeadline(job: Job): boolean {
  if (!job.closingDate) return false;
  const deadline = new Date(job.closingDate + 'T23:59:59');
  return deadline.getTime() < Date.now();
}

/** Who is loading a staff job list; decides whether the auto-close write is attempted. */
export type JobListReader = { id: string; name: string; role?: string };

/**
 * JA-7: an open job (Active or Re-advertised) past its deadline shows as
 * Closed in every staff list. The stored status is closed by the daily
 * scheduled function (functions/jobAutoClose.js); this is the fallback
 * between runs, written only for recruiters and admins (matrix M12f: the
 * rules refuse hiring managers, so they never try). A failed write is
 * logged per job and the list still shows Closed; the next run closes it.
 */
async function autoCloseExpired(jobs: Job[], reader?: JobListReader): Promise<Job[]> {
  const isExpired = (job: Job) => (job.status === 'Active' || job.status === 'Re-advertised') && isPastDeadline(job);
  const expired = jobs.filter(isExpired);
  if (expired.length && reader && isRecruiterOrAdmin(reader.role)) {
    // One transaction per job, re-checking the stored job: two overlapping
    // list loads close (and audit) it once, and a job re-opened since this
    // list was read is left alone.
    const results = await Promise.allSettled(
      expired.map((job) =>
        runTransaction(db, async (tx) => {
          const ref = doc(db, JOBS, job.id);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const stored = toJob(snap.id, snap.data());
          if (!isExpired(stored)) return;
          tx.update(ref, { status: 'Closed', updatedAt: serverTimestamp() });
          // Same commit: a close never lands without its audit entry, even
          // if the user navigates away straight after.
          tx.set(
            newAuditEntryRef(),
            auditEntryFields(reader, 'update', 'Job', stored.id, `Auto-closed: closing date ${stored.closingDate} has passed (was ${stored.status})`)
          );
        })
      )
    );
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        console.error(`Auto-close of ${expired[i].id} (past its closing date ${expired[i].closingDate}) failed`, r.reason);
      }
    });
  }
  const closed = new Set(expired.map((j) => j.id));
  return jobs.map((job) => (closed.has(job.id) ? { ...job, status: 'Closed' as JobStatus } : job));
}

/**
 * SEC-3 (I5): hiringTeamIds for a save that sets the hiring team: the team
 * plus the hiring manager of every linked requisition, the one named by
 * requisitionId and (for an existing job) any published as this job. Legacy
 * requisitions without hiringManagerId fall back to their creator
 * (toRequisition). The same links scripts/backfill-hiring-team-ids.cjs
 * reads, so an edit keeps what the backfill added. A failed requisition read
 * fails the save rather than quietly leaving the HM out of scope.
 */
async function hiringTeamIdsFor(team: TeamMember[], requisitionId: unknown, jobId?: string): Promise<string[]> {
  return [...new Set([...computeHiringTeamIds(team), ...(await requisitionHmIdsFor(requisitionId, jobId))])];
}

/** The hiring managers of a job's linked requisitions (see hiringTeamIdsFor). */
async function requisitionHmIdsFor(requisitionId: unknown, jobId?: string): Promise<string[]> {
  const [named, published] = await Promise.all([
    typeof requisitionId === 'string' && requisitionId ? getRequisitionById(requisitionId) : Promise.resolve(null),
    jobId ? getRequisitionsForJob(jobId) : Promise.resolve([]),
  ]);
  return [...new Set([named, ...published].map((r) => r?.hiringManagerId).filter((id): id is string => !!id))];
}

/** Who ensureOnHiringTeam put on a job's team, for the caller's audit entry once its write has committed. */
export interface HiringTeamAddition {
  jobId: string;
  member: TeamMember;
}

/**
 * I6.0 (I5 audit P2-6). Placeholder decision, 2026-12-10, pending the
 * client: a hiring manager put on an interview panel, or named as an offer
 * approver, joins the job's hiring team, so the rules (`inScope`) let them
 * open the candidate they are asked to judge. Queues the job update on the
 * caller's own batch or transaction, so the team changes in the same commit
 * as the panel or the offer, or not at all. Removing someone from a panel
 * never takes them off the team (they may have been on it already).
 *
 * The one place this policy lives: switching to "pickers limited to the
 * hiring team" later means deleting the calls to this and filtering the two
 * pickers (InterviewsPage, OffersPage) by hiringTeamIdsOf(job).
 *
 * Writes the team entry too, not only hiringTeamIds: updateJob recomputes
 * hiringTeamIds from hiringTeam on every edit, so an id with no team entry
 * would be dropped by the job's next save. Only hiring managers are added
 * (scope means nothing for recruiters and admins; an admin approver is not
 * put on the team). Matrix row M12h: recruiters and admins only, the roles
 * that edit panels (M21) and create offers (M28).
 *
 * With a transaction, every read here goes through it, so call this before
 * the transaction's own writes. Returns null when nothing needed writing
 * (already on, not an HM, or the job no longer exists).
 */
export async function ensureOnHiringTeam(
  writer: WriteBatch | Transaction,
  jobId: string,
  uid: string,
): Promise<HiringTeamAddition | null> {
  const read = (ref: DocumentReference): Promise<DocumentSnapshot> =>
    writer instanceof Transaction ? writer.get(ref) : getDoc(ref);
  const jobRef = doc(db, JOBS, jobId);
  const [jobSnap, userSnap] = await Promise.all([read(jobRef), read(doc(db, 'Users', uid))]);
  if (!jobSnap.exists() || !userSnap.exists()) return null;
  const user = userSnap.data() as { name?: string; email?: string; role?: string };
  if (user.role !== 'hiring-manager') return null;
  const job = toJob(jobSnap.id, jobSnap.data());
  const onTeam = job.hiringTeam.some((m) => m.id === uid);
  if (onTeam && (job.hiringTeamIds ?? []).includes(uid)) return null;
  const member: TeamMember = { id: uid, name: user.name || user.email || uid, email: user.email ?? '', role: 'hiring-manager' };
  const update = {
    // A job saved before hiringTeamIds existed keeps its team's ids too.
    hiringTeamIds: arrayUnion(...hiringTeamIdsOf(job), uid),
    ...(onTeam ? {} : { hiringTeam: arrayUnion(member) }),
    updatedAt: serverTimestamp(),
  };
  if (writer instanceof Transaction) writer.update(jobRef, update);
  else writer.update(jobRef, update);
  return { jobId, member };
}

/** The audit entry for an ensureOnHiringTeam addition; call after the commit. */
export async function logHiringTeamAddition(
  addition: HiringTeamAddition | null,
  why: string,
  by: { id: string; name: string },
): Promise<void> {
  if (!addition) return;
  await logAudit(by, 'update', 'Job', addition.jobId, `Added ${addition.member.name} to the hiring team (${why})`);
}

export async function createJob(
  input: JobInput,
  createdBy: { id: string; name: string }
): Promise<Job> {
  // Disallow posting incomplete adverts (JA-2), grade included (JE-2).
  // Checked before the reference number is taken, so a refused publish
  // does not use one up.
  if (input.status === 'Active') assertCompleteAdvert(input);
  const referenceNumber = await getNextJobReference();
  const jobDoc = {
    ...input,
    hiringTeamIds: await hiringTeamIdsFor(input.hiringTeam ?? [], input.requisitionId),
    referenceNumber,
    createdBy: createdBy.id,
    createdByName: createdBy.name,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...(input.status === 'Active' ? { postedAt: serverTimestamp() } : {}),
  };
  await setDoc(doc(db, JOBS, referenceNumber), jobDoc);
  await logAudit(createdBy, 'create', 'Job', referenceNumber, `Created job "${input.title}"`);
  return { id: referenceNumber, ...jobDoc } as unknown as Job;
}

function assertCompleteAdvert(input: Parameters<typeof incompleteAdvertMessage>[0]): void {
  const message = incompleteAdvertMessage(input);
  if (message) throw new Error(message);
}

/**
 * Save an edited job. `teamBaselineIds` are the hiring-team ids the edit
 * form was loaded with (I6 follow-up F1).
 *
 * The hiring team is merged, never overwritten (mergeHiringTeam): inside a
 * transaction on the stored job, the save keeps everyone already on the team
 * and adds only those the form added. A stale form (sessionStorage draft, or
 * a concurrent edit) therefore cannot drop an HM who joined meanwhile
 * through a panel or an offer approval (I6.0), nor put back someone removed
 * meanwhile. Removing is removeFromHiringTeam, an explicit audited action.
 */
export async function updateJob(
  id: string,
  updates: JobInputUpdate,
  updatedBy: { id: string; name: string },
  teamBaselineIds?: string[] | null,
): Promise<void> {
  // Publishing a draft, or saving a live advert, needs the same complete
  // advert as createJob. CreateJob (the only caller) always sends every
  // field, so a field missing from the update is a missing field.
  if (updates.status === 'Active') assertCompleteAdvert(updates);
  const payload: any = { ...updates, updatedAt: serverTimestamp() };
  if (updates.status === 'Active') payload.postedAt = serverTimestamp();
  const detail = `Updated job (${Object.keys(updates).join(', ')})`;
  if (!Array.isArray(updates.hiringTeam)) {
    await updateDoc(doc(db, JOBS, id), payload);
    await logAudit(updatedBy, 'update', 'Job', id, detail);
    return;
  }
  const formTeam = updates.hiringTeam;
  const ref = doc(db, JOBS, id);
  // The requisition link may be unchanged (omitted) in this update. Its HM
  // is read outside the transaction: it does not change with the team.
  let requisitionId: unknown = updates.requisitionId;
  if (requisitionId === undefined) {
    const current = await getDoc(ref);
    requisitionId = current.exists() ? current.data().requisitionId : undefined;
  }
  const requisitionHmIds = await requisitionHmIdsFor(requisitionId, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Job ${id} no longer exists.`);
    const stored = toJob(snap.id, snap.data());
    const merge = mergeHiringTeam(stored.hiringTeam ?? [], hiringTeamIdsOf(stored), formTeam, teamBaselineIds);
    tx.update(ref, {
      ...payload,
      hiringTeam: merge.team,
      hiringTeamIds: [...new Set([...merge.ids, ...requisitionHmIds])],
    });
    // Same commit as the save; names anyone kept who the form did not have.
    const keptNote = merge.kept.length
      ? `; kept on the hiring team (not in this form): ${merge.kept.map((m) => m.name || m.id).join(', ')}`
      : '';
    tx.set(newAuditEntryRef(), auditEntryFields(updatedBy, 'update', 'Job', id, detail + keptNote));
  });
}

/**
 * I6 follow-up F1: the only way anyone leaves a job's hiring team. Takes
 * effect at once (not at the form's save), in one transaction with its
 * AuditLog entry. Recruiters and admins only (matrix M12i; the Jobs update
 * rule already refuses everyone else). The hiring manager of a linked
 * requisition is always in scope (hiringTeamIdsFor), so removing them is
 * refused rather than silently undone by the next save. Clears the
 * coordinator if it was them. Returns the member removed, or null if they
 * were not on the team.
 */
export async function removeFromHiringTeam(
  jobId: string,
  uid: string,
  by: { id: string; name: string; role?: string },
): Promise<TeamMember | null> {
  if (!isRecruiterOrAdmin(by.role)) throw new Error('Only recruiters and admins can remove someone from a hiring team.');
  const ref = doc(db, JOBS, jobId);
  const current = await getDoc(ref);
  if (!current.exists()) throw new Error(`Job ${jobId} no longer exists.`);
  const currentJob = toJob(current.id, current.data());
  const name = currentJob.hiringTeam.find((m) => m.id === uid)?.name || uid;
  if ((await requisitionHmIdsFor(currentJob.requisitionId, jobId)).includes(uid)) {
    throw new Error(`${name} is the hiring manager on this job's requisition, so they stay on the hiring team.`);
  }
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Job ${jobId} no longer exists.`);
    const job = toJob(snap.id, snap.data());
    const member = job.hiringTeam.find((m) => m.id === uid) ?? null;
    const ids = hiringTeamIdsOf(job);
    if (!member && !ids.includes(uid)) return null;
    tx.update(ref, {
      hiringTeam: job.hiringTeam.filter((m) => m.id !== uid),
      hiringTeamIds: ids.filter((x) => x !== uid),
      ...(job.coordinatorId === uid ? { coordinatorId: deleteField() } : {}),
      updatedAt: serverTimestamp(),
    });
    tx.set(newAuditEntryRef(), auditEntryFields(by, 'update', 'Job', jobId, `Removed ${member?.name || uid} from the hiring team`));
    return member ?? { id: uid, name: uid, email: '', role: '' };
  });
}

export async function closeJob(id: string, by: { id: string; name: string }): Promise<void> {
  await updateDoc(doc(db, JOBS, id), { status: 'Closed', updatedAt: serverTimestamp() });
  await logAudit(by, 'update', 'Job', id, 'Closed job');
}

/**
 * Cancel a job advert (JA-4). Terminal from the board's point of view: the
 * public query and the Jobs read rule only admit Active / Re-advertised, so
 * a Cancelled job drops off /jobs and its apply link reads "no longer
 * available". Staff still see it under the Cancelled filter.
 */
export async function cancelJob(id: string, by: { id: string; name: string }): Promise<void> {
  await updateDoc(doc(db, JOBS, id), { status: 'Cancelled', updatedAt: serverTimestamp() });
  await logAudit(by, 'update', 'Job', id, 'Cancelled job');
}

/**
 * Re-open a closed job — status automatically becomes Re-advertised.
 * JA-7: with no new closing date the job has no deadline (what the re-open
 * prompt promises). It used to keep its old, already-past date, so it stayed
 * closed to candidates and the daily auto-close would shut it again.
 */
export async function reopenJob(
  id: string,
  newClosingDate: string | undefined,
  by: { id: string; name: string }
): Promise<void> {
  await updateDoc(doc(db, JOBS, id), {
    status: 'Re-advertised',
    closingDate: newClosingDate ? newClosingDate : deleteField(),
    postedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await logAudit(by, 'update', 'Job', id, 'Re-opened job (re-advertised)');
}

/**
 * All jobs — staff view. Expired adverts show as Closed; for a recruiter or
 * admin `reader` the stored status is closed too (JA-7, autoCloseExpired).
 * Archived adverts are excluded by default (they drop out of active views);
 * pass `includeArchived` to load them (e.g. the "Show archived" toggle).
 *
 * Note: filtering happens client-side, consistent with the rest of this
 * service, so no new composite index is required.
 */
export async function getJobs(includeArchived = false, reader?: JobListReader): Promise<Job[]> {
  const snap = await getDocs(query(collection(db, JOBS), orderBy('createdAt', 'desc')));
  const jobs = snap.docs.map((d) => toJob(d.id, d.data()));
  const live = await autoCloseExpired(jobs, reader);
  return includeArchived ? live : live.filter((j) => !j.archived);
}

/**
 * SEC-3 Q1: the jobs a hiring manager is on (the /hiring/jobs list, the
 * scoped Shortlisting page and dashboard). No auto-close here: HMs may not
 * write jobs (M12f), and a recruiter's or admin's next load closes them.
 * Jobs are readable by all staff, so this filters client-side, tolerant of
 * jobs that have no hiringTeamIds yet (hiringTeamIdsOf).
 */
export async function getJobsInScope(uid: string, includeArchived = false): Promise<Job[]> {
  const snap = await getDocs(query(collection(db, JOBS), orderBy('createdAt', 'desc')));
  const jobs = snap.docs
    .map((d) => toJob(d.id, d.data()))
    .filter((j) => hiringTeamIdsOf(j).includes(uid))
    .filter((j) => includeArchived || !j.archived);
  // JA-7: show an expired job as Closed here too. No reader, so no write
  // (M12f: HMs do not close jobs; the daily function or a recruiter does).
  return autoCloseExpired(jobs);
}

/**
 * Archive or unarchive a batch of jobs. Never deletes — sets the `archived`
 * flag so listings drop out of / return to active views.
 * Writes are chunked into batches of ≤500 (the Firestore batched-write cap).
 */
export async function setJobsArchived(
  ids: string[],
  archived: boolean,
  by: { id: string; name: string }
): Promise<void> {
  if (ids.length === 0) return;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const batch = writeBatch(db);
    for (const id of chunk) {
      batch.update(doc(db, JOBS, id), { archived, updatedAt: serverTimestamp() });
    }
    await batch.commit();
  }
  await logAudit(
    by,
    'update',
    'Job',
    ids.join(','),
    `${archived ? 'Archived' : 'Unarchived'} ${ids.length} job advert(s)`
  );
}

/**
 * Public career-site jobs: Active or Re-advertised, external, not confidential,
 * shown on career site, and not past deadline.
 *
 * NOTE: the equality filters must stay in sync with firestore.rules — the
 * public read rule for Jobs is only provable for queries constrained on all
 * four fields (a composite index for this is in firestore.indexes.json).
 */
export async function getPublicJobs(): Promise<Job[]> {
  const snap = await getDocs(
    query(
      collection(db, JOBS),
      where('status', 'in', ['Active', 'Re-advertised']),
      where('showOnCareerSite', '==', true),
      where('isConfidential', '==', false),
      where('advertType', '==', 'external')
    )
  );
  return snap.docs
    .map((d) => toJob(d.id, d.data()))
    .filter((j) => !isPastDeadline(j) && !j.archived)
    .sort((a, b) => (b.postedAt?.toMillis?.() ?? 0) - (a.postedAt?.toMillis?.() ?? 0));
}

/**
 * Returns null when the job doesn't exist OR the caller isn't allowed to see
 * it (e.g. a closed advert read by a candidate) — both render as
 * "job no longer available" on public pages.
 */
export async function getJobById(id: string): Promise<Job | null> {
  try {
    const snap = await getDoc(doc(db, JOBS, id));
    return snap.exists() ? toJob(snap.id, snap.data()) : null;
  } catch {
    return null;
  }
}

/** True if candidates can currently apply. */
export function isJobOpen(job: Job): boolean {
  return (job.status === 'Active' || job.status === 'Re-advertised') && !isPastDeadline(job);
}
