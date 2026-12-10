import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  updateDoc,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp,
  arrayUnion,
  limit,
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage } from '../lib/firebase';
import { otherDocumentsProblem } from '../lib/supportingDocuments';
import { STORAGE_ENABLED } from '../lib/featureFlags';
import { getJobById, isJobOpen, Job, ScreeningQuestion } from './jobService';
import { notify } from './notificationService';
import { logAudit } from './auditService';
import { backfillProfileFromApplication } from './profileService';
import {
  bulkActionFor,
  bulkActionsFor,
  planBulkMove,
  type BulkAction,
  type BulkActionKey,
  type BulkPlan,
  type BulkSkip,
} from '../lib/bulkTransitions';
import { APPLICATION_STATUS_LABELS } from '../lib/statusLabel';

export type ApplicationStatus =
  | 'applied'
  | 'longlisted'
  | 'shortlisted'
  | 'interview'
  | 'offer'
  | 'hired'
  | 'regretted'
  | 'rejected'
  | 'withdrawn';

export const APPLICATION_STATUSES: ApplicationStatus[] = [
  'applied',
  'longlisted',
  'shortlisted',
  'interview',
  'offer',
  'hired',
  'regretted',
  'rejected',
  'withdrawn',
];

export interface ScreeningAnswer {
  questionId: string;
  question: string;
  answer: string;
  score?: number;
}

export interface StatusHistoryEntry {
  status: ApplicationStatus;
  byId: string;
  byName: string;
  comment?: string;
  at: Timestamp | Date;
}

export interface Referee {
  name: string;
  email: string;
  phone?: string;
  organization?: string;
  relationship?: string;
}

export interface Application {
  id: string;
  jobId: string;
  jobTitle: string;
  department: string;
  candidateId: string;
  candidateName: string;
  email: string;
  phone?: string;
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;
  city?: string;
  country?: string;
  isInternal: boolean;
  workedHereBefore: boolean;
  source?: string;
  cvUrl?: string;
  cvFileName?: string;
  coverLetterUrl?: string;
  coverLetterFileName?: string;
  otherDocsUrls?: { name: string; url: string }[];
  answers: ScreeningAnswer[];
  prescreenScore: number;
  status: ApplicationStatus;
  statusHistory: StatusHistoryEntry[];
  referees?: Referee[];
  consentGiven: boolean;
  /** Archived candidate files are hidden from active views but never deleted. */
  archived?: boolean;
  /** Denormalised from the `ratings` subcollection — see setPanelRating. */
  panelRatingAvg?: number | null;
  panelRatingCount?: number;
  appliedAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PanelComment {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  stage: string; // e.g. 'shortlisting', 'screening'
  createdAt?: Timestamp | null;
}

const COL = 'Applications';

function toApplication(id: string, data: any): Application {
  return {
    answers: [],
    statusHistory: [],
    prescreenScore: 0,
    isInternal: false,
    workedHereBefore: false,
    consentGiven: false,
    panelRatingCount: 0,
    ...data,
    id,
  } as Application;
}

// ── Scoring ─────────────────────────────────────────────────────────

/** Auto-score answers against the job's screening questions. */
export function scoreAnswers(questions: ScreeningQuestion[], answers: ScreeningAnswer[]): {
  answers: ScreeningAnswer[];
  total: number;
} {
  let total = 0;
  const scored = answers.map((a) => {
    const q = questions.find((qq) => qq.id === a.questionId);
    if (!q) return a;
    // Date answers (C4) are information, not merit: never scored, even if a
    // score was set on the question.
    if (q.type === 'date') return a;
    const hasChoices = !!q.choices && q.choices.length > 0;
    if (!hasChoices && !q.score) return a;
    let earned = 0;
    if (hasChoices) {
      const match = q.choices!.find(
        (c) => c.label.trim().toLowerCase() === a.answer.trim().toLowerCase()
      );
      earned = match ? match.points : 0;
    } else if (q.type === 'checkbox') {
      const expected = (q.expectedAnswer ?? 'yes').toLowerCase();
      if (a.answer.trim().toLowerCase() === expected) earned = q.score!;
    } else if (q.type === 'number') {
      const expected = Number(q.expectedAnswer);
      if (!Number.isNaN(expected) && Number(a.answer) >= expected) earned = q.score!;
    } else if (a.answer.trim()) {
      earned = q.score!; // free-text: full marks for answering; recruiter can adjust
    }
    total += earned;
    return { ...a, score: earned };
  });
  return { answers: scored, total };
}

// ── Duplicate / history checks ──────────────────────────────────────

export async function hasAppliedToJob(candidateId: string, jobId: string): Promise<boolean> {
  const snap = await getDocs(
    query(collection(db, COL), where('candidateId', '==', candidateId), where('jobId', '==', jobId))
  );
  return !snap.empty;
}

export async function getApplicationsByCandidate(candidateId: string): Promise<Application[]> {
  const snap = await getDocs(query(collection(db, COL), where('candidateId', '==', candidateId)));
  return snap.docs.map((d) => toApplication(d.id, d.data())).sort(byAppliedAtDesc);
}

/**
 * Newest first; an application with no `appliedAt` sorts last instead of
 * being dropped. C17: the staff reads below used `orderBy('appliedAt')`,
 * and a Firestore orderBy silently excludes every document that lacks the
 * ordered field, so such an application vanished from the Applications,
 * Screening and Shortlisting lists and the interview scheduler at once.
 * Sorting here instead keeps every document the query matched.
 */
function byAppliedAtDesc(a: Application, b: Application): number {
  return (b.appliedAt?.toMillis?.() ?? 0) - (a.appliedAt?.toMillis?.() ?? 0);
}

// ── Apply ───────────────────────────────────────────────────────────

async function uploadApplicationFile(
  jobId: string,
  candidateId: string,
  kind: string,
  file: File
): Promise<{ url: string; name: string }> {
  // SEC-3 S1: storage.rules lets a candidate create an application document
  // but never overwrite one, so each upload gets its own name. Without the
  // time part, retrying an apply that failed after its uploads would hit the
  // same path and be refused (the random part covers two same-named files in one
  // millisecond). Download names come from cvFileName etc., not
  // from this path.
  const storageRef = ref(storage, `applications/${jobId}/${candidateId}/${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-${file.name}`);
  await uploadBytes(storageRef, file, { contentType: 'application/pdf' });
  return { url: await getDownloadURL(storageRef), name: file.name };
}

export async function applyToJob(input: {
  job: Job;
  candidate: { id: string; name: string; email: string };
  phone?: string;
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;
  city?: string;
  country?: string;
  isInternal?: boolean;
  workedHereBefore?: boolean;
  source?: string;
  cvFile?: File | null;
  /** Reuse an already-uploaded profile CV instead of uploading a new file. */
  existingCv?: { url: string; name: string } | null;
  coverLetterFile?: File | null;
  otherFiles?: File[];
  answers: ScreeningAnswer[];
  referees?: Referee[];
  consentGiven: boolean;
}): Promise<Application> {
  const { job, candidate } = input;

  // Guard: job must still be open.
  const fresh = await getJobById(job.id);
  if (!fresh || !isJobOpen(fresh)) {
    throw new Error('This job is no longer available.');
  }

  // Guard: consent clause is mandatory.
  if (!input.consentGiven) {
    throw new Error('You must confirm that the information provided is correct.');
  }

  // Guard: no duplicate applications for the same job.
  if (await hasAppliedToJob(candidate.id, job.id)) {
    throw new Error('You have already applied for this job.');
  }

  // Guard: required documents checklist (skipped while storage is disabled).
  if (STORAGE_ENABLED) {
    if (fresh.requireResume && !input.cvFile && !input.existingCv) {
      throw new Error('A CV/resume is required for this job.');
    }
    if (fresh.requireCoverLetter && !input.coverLetterFile) {
      throw new Error('A cover letter is required for this job.');
    }
  }

  // Guard: supporting documents (APP-3): the job must still allow them, at
  // most 5 PDFs of up to 10 MB. Checked before any upload starts.
  const otherProblem = otherDocumentsProblem(!!fresh.allowOtherDocuments, input.otherFiles ?? []);
  if (otherProblem) throw new Error(otherProblem);

  // Guard: mandatory screening questions answered.
  for (const q of fresh.questions ?? []) {
    if (q.mandatory) {
      const a = input.answers.find((x) => x.questionId === q.id);
      if (!a || !a.answer.trim()) {
        throw new Error(`Please answer the required question: "${q.text}"`);
      }
    }
  }

  // Uploads.
  let cv: { url: string; name: string } | undefined;
  let cover: { url: string; name: string } | undefined;
  const others: { name: string; url: string }[] = [];
  if (STORAGE_ENABLED) {
    if (input.cvFile) cv = await uploadApplicationFile(job.id, candidate.id, 'cv', input.cvFile);
    else if (input.existingCv) cv = input.existingCv;
    if (input.coverLetterFile)
      cover = await uploadApplicationFile(job.id, candidate.id, 'cover', input.coverLetterFile);
    for (const f of input.otherFiles ?? []) {
      const up = await uploadApplicationFile(job.id, candidate.id, 'doc', f);
      others.push({ name: up.name, url: up.url });
    }
  }

  const { answers, total } = scoreAnswers(fresh.questions ?? [], input.answers);

  const appDoc: any = {
    jobId: job.id,
    jobTitle: fresh.title,
    department: fresh.department ?? '',
    candidateId: candidate.id,
    candidateName: candidate.name,
    email: candidate.email,
    phone: input.phone ?? '',
    dateOfBirth: input.dateOfBirth ?? '',
    gender: input.gender ?? '',
    nationality: input.nationality ?? '',
    city: input.city ?? '',
    country: input.country ?? '',
    isInternal: input.isInternal ?? false,
    workedHereBefore: input.workedHereBefore ?? false,
    source: input.source ?? 'career-site',
    ...(cv ? { cvUrl: cv.url, cvFileName: cv.name } : {}),
    ...(cover ? { coverLetterUrl: cover.url, coverLetterFileName: cover.name } : {}),
    ...(others.length ? { otherDocsUrls: others } : {}),
    answers,
    prescreenScore: total,
    referees: input.referees ?? [],
    consentGiven: true,
    status: 'applied' as ApplicationStatus,
    statusHistory: [
      { status: 'applied', byId: candidate.id, byName: candidate.name, at: new Date() },
    ],
    appliedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  // G2 (row 4.7): one application per job, made atomic. The
  // hasAppliedToJob() check above is a read-then-write race on its own —
  // two concurrent submissions can both pass it before either writes.
  // The actual guarantee is this guard document, created in the same
  // batch as the Application: a second submission's guard write targets
  // an already-existing Users/{uid}/appliedJobs/{jobId}, which
  // firestore.rules classifies as an update (denied) regardless of which
  // SDK method made the call, failing the whole batch atomically. The
  // Application doc's id is still auto-generated by the client via
  // doc(collection(...)) rather than addDoc() — same id scheme, just
  // obtained before the batch commits instead of as addDoc()'s return
  // value, which a batch has no equivalent of.
  const docRef = doc(collection(db, COL));
  const guardRef = doc(db, 'Users', candidate.id, 'appliedJobs', job.id);
  const batch = writeBatch(db);
  batch.set(docRef, appDoc);
  batch.set(guardRef, { applicationId: docRef.id, appliedAt: serverTimestamp() });
  try {
    await batch.commit();
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      throw new Error('You have already applied for this job.');
    }
    throw err;
  }

  // H4: best-effort — a profile-backfill failure must not fail the
  // application that already succeeded.
  await backfillProfileFromApplication(candidate.id, {
    phone: input.phone,
    dateOfBirth: input.dateOfBirth,
    gender: input.gender,
    nationality: input.nationality,
    city: input.city,
    country: input.country,
    cvUrl: cv?.url,
    cvFileName: cv?.name,
  }).catch((err) => console.warn('Failed to backfill candidate profile from application', err));

  await notify({
    userId: candidate.id,
    email: candidate.email,
    title: 'Application received',
    body: `Your application for ${fresh.title} (${fresh.referenceNumber}) has been received. We will keep you updated on its progress.`,
    type: 'application-received',
    relatedId: docRef.id,
    createdById: candidate.id,
  });
  await logAudit(candidate, 'apply', 'Application', docRef.id, `Applied to ${fresh.title}`);

  return toApplication(docRef.id, appDoc);
}

// ── Reads (staff) ───────────────────────────────────────────────────

/**
 * All applications — staff view. Archived candidate files are excluded by
 * default; pass `includeArchived` to load them (e.g. the "Show archived"
 * toggle). Filtering is client-side, consistent with the rest of this service,
 * so no new composite index is required.
 */
export async function getAllApplications(includeArchived = false): Promise<Application[]> {
  // No orderBy('appliedAt') here: see byAppliedAtDesc (C17).
  const snap = await getDocs(collection(db, COL));
  const apps = snap.docs.map((d) => toApplication(d.id, d.data())).sort(byAppliedAtDesc);
  return includeArchived ? apps : apps.filter((a) => !a.archived);
}

/**
 * Archive or unarchive a batch of candidate files. Never deletes — sets the
 * `archived` flag so files drop out of / return to active views.
 * Writes are chunked into batches of ≤500 (the Firestore batched-write cap).
 */
export async function setApplicationsArchived(
  ids: string[],
  archived: boolean,
  by: { id: string; name: string }
): Promise<void> {
  if (ids.length === 0) return;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const batch = writeBatch(db);
    for (const id of chunk) {
      batch.update(doc(db, COL, id), { archived, updatedAt: serverTimestamp() });
    }
    await batch.commit();
  }
  await logAudit(
    by,
    'update',
    'Application',
    ids.join(','),
    `${archived ? 'Archived' : 'Unarchived'} ${ids.length} candidate file(s)`
  );
}

export async function getApplicationsForJob(jobId: string): Promise<Application[]> {
  // No orderBy('appliedAt') here: see byAppliedAtDesc (C17).
  const snap = await getDocs(query(collection(db, COL), where('jobId', '==', jobId)));
  return snap.docs.map((d) => toApplication(d.id, d.data())).sort(byAppliedAtDesc);
}

/**
 * SEC-3 Q7 (I5): every application on the given jobs, one `jobId ==` query
 * per job. This is the only list shape a hiring manager may run: the
 * Applications read rule scopes an HM by the job (get() on the job's
 * hiringTeamIds), which a query can only satisfy job by job.
 */
export interface ApplicationsForJobs {
  applications: Application[];
  /** Jobs whose query the rules refused: the caller says so on screen. */
  unreadableJobIds: string[];
}

export async function getApplicationsForJobs(jobIds: string[]): Promise<ApplicationsForJobs> {
  // One refused job must not blank the whole list: a job the client counts
  // in scope but the rules do not (hiringTeamIds missing or behind
  // hiringTeam) fails alone and is reported. Any other error still throws.
  const settled = await Promise.allSettled(jobIds.map((id) => getApplicationsForJob(id)));
  const applications: Application[] = [];
  const unreadableJobIds: string[] = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      applications.push(...r.value);
    } else if ((r.reason as { code?: string } | null)?.code === 'permission-denied') {
      console.warn(`Candidates for job ${jobIds[i]} were refused by the rules`, r.reason);
      unreadableJobIds.push(jobIds[i]);
    } else {
      throw r.reason;
    }
  });
  return { applications: applications.sort(byAppliedAtDesc), unreadableJobIds };
}

export async function getApplicationById(id: string): Promise<Application | null> {
  const snap = await getDoc(doc(db, COL, id));
  return snap.exists() ? toApplication(snap.id, snap.data()) : null;
}

// ── Status updates ──────────────────────────────────────────────────

const STATUS_LABELS: Record<ApplicationStatus, string> = {
  applied: 'Application received',
  longlisted: 'Long-listed',
  shortlisted: 'Shortlisted',
  interview: 'Invited to interview',
  offer: 'Offer extended',
  hired: 'Hired',
  regretted: 'Not successful',
  rejected: 'Not successful',
  withdrawn: 'Withdrawn',
};

export async function updateApplicationStatus(
  application: Application,
  status: ApplicationStatus,
  by: { id: string; name: string },
  comment?: string,
  // H2: defaulted to false, so longlisted/interview/offer transitions were
  // silent — row 5.4 promises online tracking through every stage. Default
  // is now true; a caller only passes false when a more specific
  // notification follows the same transition (e.g. scheduleInterview's own
  // interview-invitation email) and a generic one would be a duplicate.
  notifyCandidate = true
): Promise<void> {
  const entry: StatusHistoryEntry = {
    status,
    byId: by.id,
    byName: by.name,
    ...(comment ? { comment } : {}),
    at: new Date(),
  };
  await updateDoc(doc(db, COL, application.id), {
    status,
    statusHistory: [...(application.statusHistory ?? []), entry],
    updatedAt: serverTimestamp(),
  });
  await logAudit(by, 'status-change', 'Application', application.id, `→ ${status}`);
  // Shortlisted candidates are always notified — they need to complete bio-data next.
  if (notifyCandidate || status === 'shortlisted') await notifyStatusChange(application, status, by);
}

/** The candidate's notice of a status change (regret, bio-data request, or generic). */
async function notifyStatusChange(application: Application, status: ApplicationStatus, by: { id: string }): Promise<void> {
  await notify({
    userId: application.candidateId,
    email: application.email,
    title: `Update on your application for ${application.jobTitle}`,
    body:
      status === 'regretted' || status === 'rejected'
        ? `Thank you for your interest in the ${application.jobTitle} position. After careful consideration we regret that we will not be progressing your application. We encourage you to apply for future roles.`
        : status === 'shortlisted'
        ? `You've been shortlisted for ${application.jobTitle}. Please log in and complete your bio-data so we can proceed with your application.`
        : `Your application status has changed to: ${STATUS_LABELS[status]}.`,
    type: status === 'regretted' || status === 'rejected' ? 'regret' : 'status-update',
    relatedId: application.id,
    createdById: by.id,
  });
}

/** C8b: one skipped candidate, named for the result message. */
export interface BulkMoveSkip extends BulkSkip {
  candidateName: string;
}

export interface BulkMoveResult {
  moved: string[];
  skipped: BulkMoveSkip[];
}

/**
 * The applications as stored now, not as the caller's list last showed them
 * (the selection may be minutes old). One read each, in parallel.
 */
async function freshApplications(applications: Application[]): Promise<Application[]> {
  const snaps = await Promise.all(applications.map((a) => getDoc(doc(db, COL, a.id))));
  return snaps.filter((s) => s.exists()).map((s) => toApplication(s.id, s.data()));
}

/** The ones among these applications with an interview still scheduled. */
async function withScheduledInterview(applications: Application[]): Promise<Set<string>> {
  const found = await Promise.all(
    applications.map(async (a) => {
      const snap = await getDocs(
        query(collection(db, 'Interviews'), where('applicationId', '==', a.id), where('status', '==', 'scheduled'), limit(1))
      );
      return snap.empty ? null : a.id;
    })
  );
  return new Set(found.filter((id): id is string => id !== null));
}

function actionOrThrow(role: string | undefined, key: BulkActionKey): BulkAction {
  const action = bulkActionFor(role, key);
  if (!action) throw new Error('Your role cannot use this bulk action.');
  return action;
}

/** Reads what the move needs (fresh statuses, scheduled interviews) and plans it. */
async function planFromStore(
  applications: Application[],
  action: BulkAction,
  among: BulkAction[]
): Promise<{ fresh: Application[]; plan: BulkPlan; scheduled: Set<string> }> {
  const fresh = await freshApplications(applications);
  const candidates = action.skipIfScheduledInterview ? fresh.filter((a) => action.from.includes(a.status)) : [];
  const scheduled = candidates.length ? await withScheduledInterview(candidates) : new Set<string>();
  return { fresh, plan: planBulkMove(fresh, action, scheduled, among), scheduled };
}

function namedSkips(skipped: BulkSkip[], apps: Application[]): BulkMoveSkip[] {
  const byId = new Map(apps.map((a) => [a.id, a]));
  return skipped.map((s) => ({ ...s, candidateName: byId.get(s.id)?.candidateName ?? s.id }));
}

/** C8b.2: what a bulk move would do, for the confirmation. Reads only. */
export async function previewBulkMove(
  applications: Application[],
  key: BulkActionKey,
  role: string | undefined
): Promise<BulkMoveResult> {
  const action = actionOrThrow(role, key);
  const { fresh, plan } = await planFromStore(applications, action, bulkActionsFor(role));
  return { moved: plan.move, skipped: namedSkips(plan.skipped, fresh) };
}

/** Applications per transaction: each re-reads its own chunk before writing. */
const MOVE_CHUNK = 100;

/**
 * Bulk status move (LL-7, C8b). The transition table in lib/bulkTransitions
 * is enforced here, not only in the UI: the action is looked up by key for
 * the caller's role (not taken from the caller), and each chunk is
 * re-read and re-planned inside a transaction, so a candidate another
 * staff member moved meanwhile (say to Offer) is skipped, not overwritten.
 * A candidate who can't make the move is skipped with a reason, never
 * failed. Returns who moved and who was skipped.
 *
 * - Chunks of 100 per transaction, well under Firestore's 500-write cap:
 *   one unchunked batch made select-all on a large New list fail outright.
 * - The history entry is appended with arrayUnion, never rewritten from
 *   the caller's copy, which may be minutes old.
 * - Audit entries and notices for a chunk are written right after it
 *   commits, so a later chunk failing leaves no moved candidate unaudited.
 * - A move back ("Return to ...") records "Returned to <stage>", one audit
 *   entry per candidate, and notifies nobody: a return to Shortlist does
 *   not re-send the bio-data request.
 * - A forward move to Shortlisted sends the bio-data request, as before.
 * - `notifyEach` (an HM rejection): one audit entry and the regret notice
 *   per candidate, as on the Shortlisting page.
 *
 * Scheduled interviews are read before the transactions (a client
 * transaction cannot run a query), so one booked in the same second can
 * still be missed. The rules still let any staff member write any status
 * (firestore.rules, Applications update: isStaff()); the table is a
 * service-level check until I5.
 */
export async function bulkMoveApplications(
  applications: Application[],
  key: BulkActionKey,
  role: string | undefined,
  by: { id: string; name: string },
  comment?: string
): Promise<BulkMoveResult> {
  const among = bulkActionsFor(role);
  const action = actionOrThrow(role, key);
  const { scheduled } = await planFromStore(applications, action, among);
  const historyComment = action.back ? `Returned to ${action.back.stage}` : comment;
  const result: BulkMoveResult = { moved: [], skipped: [] };

  for (let i = 0; i < applications.length; i += MOVE_CHUNK) {
    const ids = applications.slice(i, i + MOVE_CHUNK).map((a) => a.id);
    const { apps, plan } = await runTransaction(db, async (tx) => {
      const snaps = await Promise.all(ids.map((id) => tx.get(doc(db, COL, id))));
      const current = snaps.filter((s) => s.exists()).map((s) => toApplication(s.id, s.data()));
      const p = planBulkMove(current, action, scheduled, among);
      for (const app of current) {
        if (!p.move.includes(app.id)) continue;
        const entry: StatusHistoryEntry = {
          status: action.to,
          byId: by.id,
          byName: by.name,
          ...(historyComment ? { comment: historyComment } : {}),
          at: new Date(),
        };
        tx.update(doc(db, COL, app.id), {
          status: action.to,
          statusHistory: arrayUnion(entry),
          updatedAt: serverTimestamp(),
        });
      }
      return { apps: current, plan: p };
    });

    result.skipped.push(...namedSkips(plan.skipped, apps));
    const moving = apps.filter((a) => plan.move.includes(a.id));
    if (moving.length === 0) continue;
    result.moved.push(...plan.move);

    if (action.back || action.notifyEach) {
      for (const app of moving) {
        const how = action.back ? `bulk: Returned to ${action.back.stage}` : 'bulk';
        await logAudit(
          by,
          'status-change',
          'Application',
          app.id,
          `${APPLICATION_STATUS_LABELS[app.status]} → ${APPLICATION_STATUS_LABELS[action.to]} (${how})`
        );
        if (action.notifyEach) await notifyStatusChange(app, action.to, by);
      }
      continue;
    }
    await logAudit(by, 'status-change', 'Application', moving.map((a) => a.id).join(','), `bulk → ${APPLICATION_STATUS_LABELS[action.to]}`);
    if (action.to === 'shortlisted') {
      for (const app of moving) await notifyStatusChange(app, 'shortlisted', by);
    }
  }
  return result;
}

/** Recruiter manual adjustment of a screening score. */
export async function setPrescreenScore(
  applicationId: string,
  score: number,
  by: { id: string; name: string }
): Promise<void> {
  await updateDoc(doc(db, COL, applicationId), {
    prescreenScore: score,
    updatedAt: serverTimestamp(),
  });
  await logAudit(by, 'update', 'Application', applicationId, `Score set to ${score}`);
}

/**
 * Persists edited per-answer points (set/define scores on individual
 * pre-screening answers during long listing) alongside the total. The total
 * is passed in rather than recomputed here because a recruiter may still
 * type a manual override that ignores the per-answer breakdown entirely —
 * this must keep working exactly as setPrescreenScore does.
 */
export async function setAnswerScores(
  applicationId: string,
  answers: ScreeningAnswer[],
  totalScore: number,
  by: { id: string; name: string }
): Promise<void> {
  await updateDoc(doc(db, COL, applicationId), {
    answers,
    prescreenScore: totalScore,
    updatedAt: serverTimestamp(),
  });
  await logAudit(by, 'update', 'Application', applicationId, `Re-scored answers, total set to ${totalScore}`);
}

// ── Panel comments (shortlisting collaboration) ─────────────────────

export async function addPanelComment(
  applicationId: string,
  author: { id: string; name: string },
  text: string,
  stage = 'shortlisting'
): Promise<void> {
  await addDoc(collection(db, COL, applicationId, 'comments'), {
    authorId: author.id,
    authorName: author.name,
    text,
    stage,
    createdAt: serverTimestamp(),
  });
}

export async function getPanelComments(applicationId: string): Promise<PanelComment[]> {
  const snap = await getDocs(
    query(collection(db, COL, applicationId, 'comments'), orderBy('createdAt', 'asc'))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as PanelComment));
}

// ── Panel ratings (shortlisting, 1 unsuitable / 2 fair / 3 suitable) ─

export type PanelRatingScore = 1 | 2 | 3;

export interface PanelRating {
  panelistId: string; // == the ratings subcollection document id
  panelistName: string;
  score: PanelRatingScore;
  comment?: string;
  stage: string; // 'shortlisting' for now, matches PanelComment's convention
  ratedAt: Timestamp;
  updatedAt?: Timestamp;
}

export const RATING_LABELS: Record<PanelRatingScore, string> = {
  1: 'Unsuitable',
  2: 'Fair',
  3: 'Suitable',
};

function ratingsCol(applicationId: string) {
  return collection(db, COL, applicationId, 'ratings');
}

function roundToOneDecimal(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Records or replaces one panelist's rating and refreshes the parent aggregate. */
export async function setPanelRating(
  applicationId: string,
  by: { id: string; name: string },
  score: PanelRatingScore,
  comment?: string,
  stage = 'shortlisting'
): Promise<{ avg: number; count: number }> {
  // A transaction can only re-read specific documents, not run a query, so
  // the set of OTHER panelists is found first with a plain query. Each of
  // those documents is then re-read inside the transaction, which makes
  // Firestore retry the whole transaction if any of them changes
  // concurrently — keeping the aggregate correct for every rating we knew
  // about when we started.
  const existing = await getDocs(ratingsCol(applicationId));
  const otherIds = existing.docs.map((d) => d.id).filter((id) => id !== by.id);
  const appRef = doc(db, COL, applicationId);
  const ratingRef = doc(db, COL, applicationId, 'ratings', by.id);

  const result = await runTransaction(db, async (tx) => {
    const ownSnap = await tx.get(ratingRef);
    const otherScores: number[] = [];
    for (const id of otherIds) {
      const snap = await tx.get(doc(db, COL, applicationId, 'ratings', id));
      if (snap.exists()) otherScores.push(snap.data().score as number);
    }
    const scores = [...otherScores, score];
    const avg = roundToOneDecimal(scores.reduce((s, v) => s + v, 0) / scores.length);
    const count = scores.length;

    tx.set(ratingRef, {
      panelistId: by.id,
      panelistName: by.name,
      score,
      ...(comment ? { comment } : {}),
      stage,
      ratedAt: ownSnap.exists() ? ownSnap.data().ratedAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    tx.update(appRef, { panelRatingAvg: avg, panelRatingCount: count, updatedAt: serverTimestamp() });
    return { avg, count };
  });

  await logAudit(by, 'update', 'Application', applicationId, `Panel rating ${score} (${RATING_LABELS[score]})`);
  return result;
}

/** All ratings for one application. */
export async function getPanelRatings(applicationId: string): Promise<PanelRating[]> {
  const snap = await getDocs(query(ratingsCol(applicationId), orderBy('ratedAt', 'asc')));
  return snap.docs.map((d) => d.data() as PanelRating);
}

/** Just this panelist's own rating, for the "have I rated yet" check. */
export async function getMyPanelRating(
  applicationId: string,
  panelistId: string
): Promise<PanelRating | null> {
  const snap = await getDoc(doc(db, COL, applicationId, 'ratings', panelistId));
  return snap.exists() ? (snap.data() as PanelRating) : null;
}

/** Removes a panelist's own rating and refreshes the aggregate. */
export async function clearPanelRating(
  applicationId: string,
  by: { id: string; name: string }
): Promise<{ avg: number | null; count: number }> {
  const existing = await getDocs(ratingsCol(applicationId));
  const otherIds = existing.docs.map((d) => d.id).filter((id) => id !== by.id);
  const appRef = doc(db, COL, applicationId);
  const ratingRef = doc(db, COL, applicationId, 'ratings', by.id);

  const result = await runTransaction(db, async (tx) => {
    const otherScores: number[] = [];
    for (const id of otherIds) {
      const snap = await tx.get(doc(db, COL, applicationId, 'ratings', id));
      if (snap.exists()) otherScores.push(snap.data().score as number);
    }
    const count = otherScores.length;
    const avg = count ? roundToOneDecimal(otherScores.reduce((s, v) => s + v, 0) / count) : null;

    tx.delete(ratingRef);
    tx.update(appRef, { panelRatingAvg: avg, panelRatingCount: count, updatedAt: serverTimestamp() });
    return { avg, count };
  });

  await logAudit(by, 'update', 'Application', applicationId, 'Panel rating cleared');
  return result;
}

/**
 * Ratings for many applications in one pass, keyed by applicationId. Each
 * application's ratings live in their own subcollection with no stored
 * parent-id field, so there is no single collection-group query that can
 * join them back to a chosen list of application ids — this fans out one
 * query per application instead, run in parallel.
 */
export async function getPanelRatingsForApplications(
  applicationIds: string[]
): Promise<Record<string, PanelRating[]>> {
  const entries = await Promise.all(
    applicationIds.map(async (id) => [id, await getPanelRatings(id)] as const)
  );
  return Object.fromEntries(entries);
}

// ── Regrets ─────────────────────────────────────────────────────────

/**
 * Send regrets to the candidates who were actually in the running for a job
 * once it's been filled. Restricted to shortlisted and interviewed — an
 * application still at 'applied' or merely 'longlisted' was never screened
 * by a person, so a regret letter to them is a rejection nobody actually
 * made, not just a premature one.
 */
export async function sendRegretsForJob(
  jobId: string,
  by: { id: string; name: string }
): Promise<number> {
  const apps = await getApplicationsForJob(jobId);
  const toRegret = apps.filter((a) => ['shortlisted', 'interview'].includes(a.status));
  for (const app of toRegret) {
    await updateApplicationStatus(app, 'regretted', by, 'Position filled', true);
  }
  return toRegret.length;
}
