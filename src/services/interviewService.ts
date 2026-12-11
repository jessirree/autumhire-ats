import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  updateDoc,
  setDoc,
  runTransaction,
  writeBatch,
  serverTimestamp,
  Timestamp,
  type DocumentReference,
  type FieldValue,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { appUrl, CANDIDATE_DASHBOARD_PATH, staffInterviewsPath } from '../lib/appUrl';
import { formatInterviewWhen, INTERVIEW_MODE_LABELS, isSchedulableApplication } from '../lib/interviewScheduling';
import { statusLabel } from '../lib/statusLabel';
import { mergePanelScores } from '../lib/interviewPanel';
import { notify } from './notificationService';
import { auditEntryFields, logAudit, newAuditEntryRef } from './auditService';
import { Application, getApplicationById, updateApplicationStatus } from './applicationService';
import { ensureOnHiringTeam, logHiringTeamAddition, type HiringTeamAddition } from './jobService';

export type InterviewStatus = 'scheduled' | 'completed' | 'cancelled' | 'no-show';

/**
 * I2.5 (C19): the candidate's answer to the invitation. Interviews created
 * before I2 have no field and read as 'pending' (toInterview and the
 * candidate view mapper both default it).
 */
export type CandidateResponse = 'pending' | 'confirmed' | 'declined';

export interface PanelScore {
  panelistId: string;
  panelistName: string;
  score: number; // 0–100
  comments: string;
  recordedAt?: Timestamp | Date;
}

export interface Interview {
  id: string;
  applicationId: string;
  jobId: string;
  jobTitle: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  scheduledAt: string; // ISO datetime-local
  durationMinutes: number;
  mode: 'in-person' | 'video' | 'phone' | 'async-video';
  /** Set when mode is 'async-video': the VideoInterviews doc (same id) this record links to. */
  videoInterviewId?: string;
  locationOrLink?: string;
  // Shown to the candidate verbatim (dashboard + notification body) —
  // distinct from `notes`, which is staff-only post-interview writeup.
  candidateInstructions?: string;
  // Stays on the parent document, which the candidate can read: the candidate
  // meets the panel anyway, and the score rule (firestore.rules) needs the
  // panel's ids on the parent to decide who may score.
  panel: { id: string; name: string }[];
  /**
   * I3.1 (INT-3): the active panel's uids, kept in step with `panel` on every
   * write, because a security rule can test `uid in list` but cannot search a
   * list of maps. Only these uids may score (firestore.rules). Interviews
   * created before I3 have no stored panelIds; toInterview derives it from
   * `panel` for the UI, and the rule lets any staff member score those.
   */
  panelIds: string[];
  // I3.0: questions, notes and result are staff-only and are stored in
  // Interviews/{id}/staff/details, which a candidate cannot read. The read
  // functions below fill them in from there (or, for an interview that has
  // not been migrated, from the old fields on the parent).
  questions: string[];
  /** Resolved from the scores subcollection plus the legacy array (resolveScores). */
  scores: PanelScore[];
  status: InterviewStatus;
  result?: 'recommended' | 'not-recommended' | 'on-hold';
  notes?: string;
  /** I2.5: who scheduled it; functions/interviewNotifications.js tells them when the candidate responds. */
  scheduledById?: string;
  scheduledByName?: string;
  candidateResponse: CandidateResponse;
  respondedAt?: Timestamp | null;
  declineReason?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

/**
 * G5: the fields a candidate is allowed to see, and nothing else — a type
 * with no `panel`/`questions`/`scores`/`notes`/`result` fields at all, so
 * there is no later field this view could accidentally render. The G6
 * subcollection move already makes the scores leak structurally
 * impossible (firestore.rules:161-170, scores read is isStaff()-only,
 * never returned by a read of the parent either way), but this function
 * never even calls resolveScores() to begin with — unlike
 * getInterviewsForCandidate() above, which is staff-only precisely
 * because it does call it, and that subcollection read would throw a
 * permission-denied for a candidate session.
 */
export interface CandidateInterviewView {
  id: string;
  jobTitle: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: Interview['mode'];
  locationOrLink?: string;
  candidateInstructions?: string;
  status: InterviewStatus;
  /** I2.5: the candidate's own response, and nothing else about the interview's progress. */
  candidateResponse: CandidateResponse;
  respondedAt?: Timestamp | null;
  declineReason?: string;
}

const COL = 'Interviews';

/**
 * I3.0: the staff-only part of an interview. Before I3 these fields lived on
 * the parent Interview document, which the candidate may read (for their
 * schedule), so a candidate could fetch the questions before the interview
 * and the panel's result and notes after it. firestore.rules lets only staff
 * read Interviews/{id}/staff/details.
 */
export interface InterviewStaffDetails {
  questions: string[];
  notes?: string;
  result?: Interview['result'];
}

function staffDetailsRef(interviewId: string): DocumentReference {
  return doc(db, COL, interviewId, 'staff', 'details');
}

function toInterview(id: string, data: any): Interview {
  const panel: Interview['panel'] = data.panel ?? [];
  return {
    questions: [],
    scores: [],
    candidateResponse: 'pending',
    ...data,
    panel,
    panelIds: Array.isArray(data.panelIds) ? data.panelIds : panel.map((p) => p.id),
    id,
  } as Interview;
}

/**
 * Field by field: staff/details wins where it has the field; otherwise the
 * old field on the parent (an interview the migration script has not reached
 * yet, or one completed before I3 whose questions are still on the parent).
 */
function withStaffDetails(iv: Interview, details: Partial<InterviewStaffDetails> | undefined): Interview {
  return {
    ...iv,
    questions: details?.questions ?? iv.questions ?? [],
    notes: details?.notes ?? iv.notes,
    result: details?.result ?? iv.result,
  };
}

/**
 * G6: scores now live in a subcollection (see firestore.rules), one doc per
 * panelist, which is what stops two panellists' saves from racing each
 * other. Legacy interviews still carry scores as an array on the parent —
 * this merges the two per panelist, same shape as
 * requisitionService.ts's `hiringManagerId ?? createdById` default: a
 * panelist's subcollection entry wins when they have one; otherwise their
 * legacy array entry (if any) still counts. This is not a plain "prefer the
 * subcollection unless it's empty" fallback, because that would drop a
 * legacy score the moment any other panelist on the same interview saves
 * through the subcollection — correctness here means staying right when
 * some panellists have scored through one path and others through the
 * other, not just when nobody has used the subcollection yet.
 */
async function resolveScores(interviewId: string, legacyScores: PanelScore[]): Promise<PanelScore[]> {
  const snap = await getDocs(collection(db, COL, interviewId, 'scores'));
  return mergePanelScores(snap.docs.map((d) => d.data() as PanelScore), legacyScores);
}

/**
 * What a staff list read loads besides the Interview documents themselves
 * (audit I3 #13). Each is one extra read per interview, so the default is
 * neither: a screen opts in only to what it shows.
 *  - scores: the scores subcollection merged with any legacy array (panel
 *    average, per-panelist scores, the Panel comments export sheet)
 *  - staffDetails: staff/details (questions, notes, result)
 * Without them, `scores` and questions/notes/result are whatever the parent
 * document still carries (legacy data only), so a screen that shows them
 * must opt in.
 */
export interface InterviewLoadOptions {
  scores?: boolean;
  staffDetails?: boolean;
}

/** Staff reads only: both the scores subcollection and staff/details are staff-only by rule. */
async function withResolvedScores(interviews: Interview[], opts: InterviewLoadOptions = {}): Promise<Interview[]> {
  if (!opts.scores && !opts.staffDetails) return interviews;
  return Promise.all(
    interviews.map(async (iv) => {
      const [scores, details] = await Promise.all([
        opts.scores ? resolveScores(iv.id, iv.scores) : Promise.resolve(iv.scores),
        opts.staffDetails ? getDoc(staffDetailsRef(iv.id)) : Promise.resolve(null),
      ]);
      const resolved = details
        ? withStaffDetails(iv, details.exists() ? (details.data() as Partial<InterviewStaffDetails>) : undefined)
        : iv;
      return { ...resolved, scores };
    })
  );
}

/** A panel member as the scheduler picks them; `role` only chooses the link in their invitation. */
export interface PanelInvitee {
  id: string;
  name: string;
  role?: string;
}

export interface ScheduleInterviewsInput {
  /** One Interview per slot: the candidate's application and their start time (datetime-local). */
  slots: { application: Application; scheduledAt: string }[];
  durationMinutes?: number;
  mode?: Interview['mode'];
  locationOrLink?: string;
  candidateInstructions?: string;
  panel: PanelInvitee[];
  questions?: string[];
}

/** The step that failed for one candidate, so the UI can say exactly what did not happen. */
export type ScheduleStep = 'not-eligible' | 'create' | 'status' | 'candidate-invite' | 'panel-invite';

export interface ScheduleFailure {
  applicationId: string;
  candidateName: string;
  step: ScheduleStep;
  message: string;
}

export interface ScheduleInterviewsResult {
  /** The interviews that now exist (created even if a later step failed for them). */
  interviews: Interview[];
  failures: ScheduleFailure[];
}

/** The parent document as written: no staff-only fields, and no legacy scores array. */
type NewInterviewDoc = Omit<
  Interview,
  'id' | 'createdAt' | 'updatedAt' | 'respondedAt' | 'questions' | 'notes' | 'result' | 'scores'
> & {
  createdAt: FieldValue;
  updatedAt: FieldValue;
};

// Firestore's batched-write cap is 500 writes; each interview is two (the
// parent and its staff/details document). Since I6.0 a chunk also carries one
// job update per job x panel HM joining its hiring team (ensureOnHiringTeam),
// so 200 interviews (400 writes) leaves room for up to 100 of those.
const BATCH_LIMIT = 200;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function candidateInviteBody(d: NewInterviewDoc): string {
  const parts = [
    `You have been invited to an interview for ${d.jobTitle} on ${formatInterviewWhen(d.scheduledAt)}.`,
    `${INTERVIEW_MODE_LABELS[d.mode]}, ${d.durationMinutes} minutes.`,
  ];
  if (d.locationOrLink) parts.push(`Location/link: ${d.locationOrLink}.`);
  if (d.candidateInstructions) parts.push(d.candidateInstructions);
  parts.push(`Please confirm or decline on your dashboard: ${appUrl(CANDIDATE_DASHBOARD_PATH)}`);
  return parts.join(' ');
}

/** What a panel invitation describes; a new interview's document or an existing Interview both have it. */
type PanelInviteSubject = Pick<
  Interview,
  'candidateName' | 'jobTitle' | 'scheduledAt' | 'mode' | 'durationMinutes' | 'locationOrLink'
>;

function panelInviteBody(d: PanelInviteSubject, member: PanelInvitee): string {
  const parts = [
    `You are on the interview panel for ${d.candidateName} (${d.jobTitle}) on ${formatInterviewWhen(d.scheduledAt)}.`,
    `${INTERVIEW_MODE_LABELS[d.mode]}, ${d.durationMinutes} minutes.`,
  ];
  if (d.locationOrLink) parts.push(`Location/link: ${d.locationOrLink}.`);
  parts.push(`Interviews page: ${appUrl(staffInterviewsPath(member.role))}`);
  return parts.join(' ');
}

/**
 * I2.4 panel invitation (in-app, and email through the outbox). Used when an
 * interview is scheduled and when someone is added to a panel later (C11).
 * Resolves false when the notification could not be written.
 */
function sendPanelInvite(
  subject: PanelInviteSubject,
  member: PanelInvitee,
  interviewId: string,
  by: { id: string; name: string }
): Promise<boolean> {
  return notify({
    userId: member.id,
    title: `Interview panel: ${subject.candidateName}, ${subject.jobTitle}`,
    body: panelInviteBody(subject, member),
    type: 'interview-panel',
    relatedId: interviewId,
    createdById: by.id,
  });
}

/**
 * C20 bulk invite, and the only scheduling code path (scheduleInterview
 * below wraps it for one candidate). In order:
 *   0. each application is re-read: the dialog's copy can be minutes old,
 *      and someone may have rejected, hired or archived the candidate since.
 *      Anyone no longer shortlisted/at interview is skipped and reported,
 *      and the status move below works from the fresh copy, so it cannot
 *      undo that decision or drop its statusHistory entry;
 *   1. every Interview document, in writeBatch chunks of 500;
 *   2. per created interview: the application moves to 'interview', the
 *      candidate is notified (I2.4, with a dashboard link), every panel
 *      member is notified (userId = their uid, so the outbox resolves their
 *      address), and the action is audited.
 * Nothing is swallowed: a chunk that fails to commit, a status move that
 * throws, or a notification that could not be written is returned in
 * `failures` with the candidate it belongs to, for the UI to report.
 * Email delivery itself is the outbox's job (functions/outbox.js), driven by
 * the Notification documents written here.
 */
export async function scheduleInterviews(
  input: ScheduleInterviewsInput,
  by: { id: string; name: string }
): Promise<ScheduleInterviewsResult> {
  const panel = input.panel.map(({ id, name }) => ({ id, name }));
  const failures: ScheduleFailure[] = [];

  const eligible: { application: Application; scheduledAt: string }[] = [];
  const rechecked = await Promise.all(
    input.slots.map(async (slot) => {
      try {
        return { slot, fresh: await getApplicationById(slot.application.id), error: null };
      } catch (err) {
        return { slot, fresh: null, error: err };
      }
    })
  );
  for (const { slot, fresh, error } of rechecked) {
    const notEligible = (message: string) =>
      failures.push({
        applicationId: slot.application.id,
        candidateName: slot.application.candidateName,
        step: 'not-eligible',
        message,
      });
    if (error) notEligible(`Not scheduled: the application could not be re-checked (${errorMessage(error)}).`);
    else if (!fresh) notEligible('Not scheduled: the application no longer exists.');
    else if (!isSchedulableApplication(fresh))
      notEligible(`Not scheduled: the candidate is now ${fresh.archived ? 'archived' : statusLabel(fresh.status)}.`);
    else eligible.push({ application: fresh, scheduledAt: slot.scheduledAt });
  }

  const questions = input.questions ?? [];
  const prepared: { application: Application; ref: DocumentReference; data: NewInterviewDoc }[] =
    eligible.map(({ application, scheduledAt }) => ({
      application,
      ref: doc(collection(db, COL)),
      data: {
        applicationId: application.id,
        jobId: application.jobId,
        jobTitle: application.jobTitle,
        candidateId: application.candidateId,
        candidateName: application.candidateName,
        candidateEmail: application.email,
        scheduledAt,
        durationMinutes: input.durationMinutes ?? 60,
        mode: input.mode ?? 'in-person',
        locationOrLink: input.locationOrLink ?? '',
        candidateInstructions: input.candidateInstructions ?? '',
        panel,
        panelIds: panel.map((p) => p.id),
        status: 'scheduled',
        scheduledById: by.id,
        scheduledByName: by.name,
        candidateResponse: 'pending',
        declineReason: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    }));

  const created: typeof prepared = [];
  const teamAdditions: HiringTeamAddition[] = [];
  for (let i = 0; i < prepared.length; i += BATCH_LIMIT) {
    const chunk = prepared.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    const chunkAdditions: HiringTeamAddition[] = [];
    try {
      for (const p of chunk) {
        batch.set(p.ref, p.data);
        // Same batch: an interview never exists without its staff-only half.
        const details: InterviewStaffDetails = { questions };
        batch.set(staffDetailsRef(p.ref.id), { ...details, updatedAt: serverTimestamp() });
      }
      // I6.0: the panel's hiring managers join each job's hiring team in the
      // same commit, so they can open the candidates they will interview.
      for (const jobId of new Set(chunk.map((p) => p.data.jobId))) {
        for (const member of panel) {
          const added = await ensureOnHiringTeam(batch, jobId, member.id);
          if (added) chunkAdditions.push(added);
        }
      }
      await batch.commit();
      created.push(...chunk);
      teamAdditions.push(...chunkAdditions);
    } catch (err) {
      for (const p of chunk) {
        failures.push({
          applicationId: p.application.id,
          candidateName: p.application.candidateName,
          step: 'create',
          message: `Interview not created: ${errorMessage(err)}`,
        });
      }
    }
  }

  for (const { application, ref, data } of created) {
    const fail = (step: ScheduleStep, message: string) =>
      failures.push({ applicationId: application.id, candidateName: application.candidateName, step, message });

    try {
      // false: the invitation below is the candidate's notice of this move.
      await updateApplicationStatus(application, 'interview', by, 'Interview scheduled', false);
    } catch (err) {
      fail('status', `Interview created, but the application was not moved to Interview: ${errorMessage(err)}`);
    }

    const candidateNotified = await notify({
      userId: application.candidateId,
      email: application.email,
      title: `Interview invitation — ${application.jobTitle}`,
      body: candidateInviteBody(data),
      type: 'interview',
      relatedId: ref.id,
      createdById: by.id,
    });
    if (!candidateNotified) fail('candidate-invite', 'Interview created, but the candidate invitation could not be sent.');

    for (const member of input.panel) {
      const panelNotified = await sendPanelInvite(data, member, ref.id, by);
      if (!panelNotified) fail('panel-invite', `Interview created, but the panel invitation to ${member.name} could not be sent.`);
    }

    await logAudit(by, 'create', 'Interview', ref.id, `Scheduled for ${application.candidateName}`);
  }
  for (const added of teamAdditions) await logHiringTeamAddition(added, 'interview panel', by);

  return {
    interviews: created.map(({ ref, data }) =>
      toInterview(ref.id, { ...data, questions, createdAt: null, updatedAt: null })
    ),
    failures,
  };
}

/** One candidate: a wrapper around scheduleInterviews, so there is a single scheduling code path. */
export async function scheduleInterview(
  input: Omit<ScheduleInterviewsInput, 'slots'> & { application: Application; scheduledAt: string },
  by: { id: string; name: string }
): Promise<ScheduleInterviewsResult> {
  const { application, scheduledAt, ...shared } = input;
  return scheduleInterviews({ ...shared, slots: [{ application, scheduledAt }] }, by);
}

/** Every interview, newest first. Pass `opts` for scores / staff details (default neither). */
export async function getInterviews(opts: InterviewLoadOptions = {}): Promise<Interview[]> {
  const snap = await getDocs(query(collection(db, COL), orderBy('scheduledAt', 'desc')));
  return withResolvedScores(snap.docs.map((d) => toInterview(d.id, d.data())), opts);
}

export async function getInterviewsForJob(jobId: string, opts: InterviewLoadOptions = {}): Promise<Interview[]> {
  const snap = await getDocs(query(collection(db, COL), where('jobId', '==', jobId)));
  return withResolvedScores(snap.docs.map((d) => toInterview(d.id, d.data())), opts);
}

/** Staff-only, like the other two reads here — the scores subcollection rule denies a non-staff read. */
export async function getInterviewsForCandidate(candidateId: string, opts: InterviewLoadOptions = {}): Promise<Interview[]> {
  const snap = await getDocs(query(collection(db, COL), where('candidateId', '==', candidateId)));
  return withResolvedScores(snap.docs.map((d) => toInterview(d.id, d.data())), opts);
}

/**
 * G5: the candidate dashboard's only interview read. Deliberately
 * separate from getInterviewsForCandidate() above — that one calls
 * withResolvedScores(), which queries the scores subcollection, which
 * firestore.rules denies to a non-staff reader; calling it from a
 * candidate session would reject the whole fetch with permission-denied,
 * not just omit the scores. This function never touches that
 * subcollection, and its return type has no field a panel score could
 * even be assigned to.
 */
export async function getUpcomingInterviewsForCandidate(candidateId: string): Promise<CandidateInterviewView[]> {
  const snap = await getDocs(
    query(collection(db, COL), where('candidateId', '==', candidateId), where('status', '==', 'scheduled'))
  );
  return snap.docs
    .map((d) => {
      const data = d.data();
      const view: CandidateInterviewView = {
        id: d.id,
        jobTitle: data.jobTitle,
        scheduledAt: data.scheduledAt,
        durationMinutes: data.durationMinutes,
        mode: data.mode,
        locationOrLink: data.locationOrLink || undefined,
        candidateInstructions: data.candidateInstructions || undefined,
        status: data.status,
        candidateResponse: data.candidateResponse ?? 'pending',
        respondedAt: data.respondedAt ?? null,
        declineReason: data.declineReason || undefined,
      };
      return view;
    })
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
}

/**
 * I2.5 (C19): the candidate confirms or declines their own interview. The
 * rule (firestore.rules, Interviews update) lets a candidate change exactly
 * these three fields, on their own interview, while it is still scheduled;
 * functions/interviewNotifications.js then tells the scheduler and the panel
 * (a candidate cannot write a Notification addressed to anyone else).
 */
export async function respondToInterview(
  interviewId: string,
  response: Exclude<CandidateResponse, 'pending'>,
  candidate: { id: string; name: string },
  declineReason?: string
): Promise<void> {
  const reason = response === 'declined' ? (declineReason ?? '').trim().slice(0, 1000) : '';
  await updateDoc(doc(db, COL, interviewId), {
    candidateResponse: response,
    respondedAt: serverTimestamp(),
    declineReason: reason,
  });
  await logAudit(candidate, 'update', 'Interview', interviewId, `Candidate ${response}${reason ? `: ${reason}` : ''}`);
}

/**
 * Record (or replace) one panelist's score. G6: writes to
 * Interviews/{id}/scores/{panelistId} — a document keyed by the writer's
 * own uid, not a read-filter-rewrite of a shared array — so two panellists
 * saving close together can no longer race each other; the second write
 * only ever overwrites its own prior entry, never the other panelist's.
 */
export async function recordPanelScore(
  interviewId: string,
  score: PanelScore,
  by: { id: string; name: string }
): Promise<void> {
  const ref = doc(db, COL, interviewId, 'scores', score.panelistId);
  const existing = await getDoc(ref);
  await setDoc(ref, { ...score, recordedAt: serverTimestamp() });
  await logAudit(
    by,
    existing.exists() ? 'update' : 'create',
    'Interview',
    interviewId,
    `Panel score ${existing.exists() ? 'updated' : 'recorded'}: ${score.score}`
  );
}

/**
 * C11: change an interview's panel at any stage, including after scores
 * exist and after it is completed. Each change runs in a transaction on the
 * fresh parent document, so two people editing the panel at once cannot undo
 * each other's change. `panel` and `panelIds` always change together
 * (panelIds is what the score rule checks, INT-3).
 */
async function changePanel(
  interviewId: string,
  change: (panel: Interview['panel']) => Interview['panel'] | null,
  joiningTeam?: string
): Promise<{ interview: Interview; teamAddition: HiringTeamAddition | null } | null> {
  const ref = doc(db, COL, interviewId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('This interview no longer exists.');
    const current = toInterview(snap.id, snap.data());
    const panel = change(current.panel);
    if (!panel) return null;
    // I6.0: an added hiring manager joins the job's team in this same
    // transaction (its reads come before the writes below).
    const teamAddition = joiningTeam && current.jobId ? await ensureOnHiringTeam(tx, current.jobId, joiningTeam) : null;
    const panelIds = panel.map((p) => p.id);
    tx.update(ref, { panel, panelIds, updatedAt: serverTimestamp() });
    return { interview: { ...current, panel, panelIds }, teamAddition };
  });
}

export interface PanelChangeResult {
  /** False when nothing changed (they were already on, or already off, the panel). */
  changed: boolean;
  /** Adding only: whether the panel invitation was written. */
  invited?: boolean;
  /**
   * Adding only: set when no invitation was sent because the interview is
   * not scheduled any more (completed or cancelled): an invitation to an
   * interview that has already happened would be wrong (audit I3 #10).
   */
  notInvitedStatus?: Exclude<Interview['status'], 'scheduled'>;
}

/**
 * C11: add someone to the panel. If they scored before being removed, their
 * score is current again (it was never deleted). They get the same panel
 * invitation as at scheduling (I2.4), if the interview is still scheduled.
 */
export async function addPanelMember(
  interviewId: string,
  member: PanelInvitee,
  by: { id: string; name: string }
): Promise<PanelChangeResult> {
  const changed = await changePanel(
    interviewId,
    (panel) => (panel.some((p) => p.id === member.id) ? null : [...panel, { id: member.id, name: member.name }]),
    member.id
  );
  if (!changed) return { changed: false };
  const updated = changed.interview;
  await logAudit(by, 'update', 'Interview', interviewId, `Panel member added: ${member.name}`);
  await logHiringTeamAddition(changed.teamAddition, 'interview panel', by);
  if (updated.status !== 'scheduled') return { changed: true, notInvitedStatus: updated.status };
  const invited = await sendPanelInvite(updated, member, interviewId, by);
  return { changed: true, invited };
}

/**
 * C11: take someone off the panel. Only panel/panelIds change: their score
 * document stays, still counts in the average, and shows as a former panel
 * member's; the rule stops them changing it. A panel cannot be emptied.
 */
export async function removePanelMember(
  interviewId: string,
  member: { id: string; name: string },
  by: { id: string; name: string }
): Promise<PanelChangeResult> {
  const updated = await changePanel(interviewId, (panel) => {
    if (!panel.some((p) => p.id === member.id)) return null;
    if (panel.length === 1) throw new Error('An interview needs at least one panel member. Add someone else first.');
    return panel.filter((p) => p.id !== member.id);
  });
  // I6.0: leaving the panel does not take anyone off the hiring team.
  if (!updated) return { changed: false };
  await logAudit(by, 'update', 'Interview', interviewId, `Panel member removed: ${member.name} (any score they gave is kept)`);
  return { changed: true };
}

export async function completeInterview(
  interview: Interview,
  result: NonNullable<Interview['result']>,
  notes: string,
  by: { id: string; name: string }
): Promise<void> {
  // I3.0: status on the parent (the candidate's dashboard reads it); the
  // result and the staff writeup in staff/details, which the candidate cannot
  // read. One batch, so an interview is never completed without its result.
  const batch = writeBatch(db);
  batch.update(doc(db, COL, interview.id), { status: 'completed', updatedAt: serverTimestamp() });
  batch.set(staffDetailsRef(interview.id), { result, notes, updatedAt: serverTimestamp() }, { merge: true });
  await batch.commit();
  await logAudit(by, 'update', 'Interview', interview.id, `Completed: ${result}`);
}

/**
 * VI5.5 (M51): "Record result" on a completed recorded video interview. The
 * server created it already completed (DM-5), so completeInterview never
 * runs for it; the result and notes go to staff/details on their own.
 * firestore.rules lets recruiters, admins and a hiring manager on its panel
 * write exactly these fields (hmRecordingVideoResult).
 */
export async function recordVideoInterviewResult(
  interview: Interview,
  result: NonNullable<Interview['result']>,
  notes: string,
  by: { id: string; name: string }
): Promise<void> {
  // Audit #3 (Wave 5): the result and its AuditLog entry in one batch, so a
  // result is never saved without its entry (logAudit swallows its own errors).
  const batch = writeBatch(db);
  batch.set(staffDetailsRef(interview.id), { result, notes, updatedAt: serverTimestamp() }, { merge: true });
  batch.set(newAuditEntryRef(), auditEntryFields(by, 'update', 'Interview', interview.id, `Video interview result recorded: ${result}`));
  await batch.commit();
}

export async function cancelInterview(id: string, by: { id: string; name: string }): Promise<void> {
  await updateDoc(doc(db, COL, id), { status: 'cancelled', updatedAt: serverTimestamp() });
  await logAudit(by, 'update', 'Interview', id, 'Cancelled');
}

/** C12: moved to src/lib/interviewPanel.ts (pure, unit-tested); re-exported for existing callers. */
export { averageScore } from '../lib/interviewPanel';
