import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  runTransaction,
  Timestamp,
  arrayUnion,
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage } from '../lib/firebase';
import { STORAGE_ENABLED } from '../lib/featureFlags';
import { notify } from './notificationService';
import { logAudit } from './auditService';
import { BankQuestion } from './questionBankService';

export type AdvertType = 'internal' | 'external';

/**
 * Client-specified requisition flow:
 *   HM (or recruiter) creates  → 'with-recruiter'   (recruiter refines it)
 *   Recruiter sends back       → 'pending-confirmation' (HM confirms)
 *   HM confirms                → 'pending-admin'    (admin approves)
 *   HM confirms + SKIP         → 'approved'         (documented fast-track)
 *   Admin approves             → 'approved'
 *   Admin rejects              → 'rejected'
 *   Recruiter publishes job    → 'published'
 */
export type RequisitionStatus =
  | 'with-recruiter'
  | 'pending-confirmation'
  | 'pending-admin'
  | 'approved'
  | 'rejected'
  | 'published';

export type RequisitionPriority = 'low' | 'medium' | 'high' | 'urgent';

/** Job grade is free text (e.g. "4b", "1", "9", "T", "Z") — any short alphanumeric code. */
export const GRADE_REGEX = /^[A-Za-z0-9]{1,10}$/;

export const PRIORITY_STYLES: Record<RequisitionPriority, { label: string; badge: string; row: string }> = {
  low:    { label: 'Low',    badge: 'bg-autumn-green/10 text-autumn-green border-autumn-green/30',   row: 'border-l-4 border-l-autumn-green' },
  medium: { label: 'Medium', badge: 'bg-autumn-yellow/10 text-autumn-yellow border-autumn-yellow/30', row: 'border-l-4 border-l-autumn-yellow' },
  high:   { label: 'High',   badge: 'bg-autumn-orange/10 text-autumn-orange border-autumn-orange/30', row: 'border-l-4 border-l-autumn-orange' },
  urgent: { label: 'Urgent', badge: 'bg-autumn-red/10 text-autumn-red border-autumn-red/30',         row: 'border-l-4 border-l-autumn-red' },
};

export const STATUS_LABELS: Record<RequisitionStatus, string> = {
  'with-recruiter': 'With Recruiter',
  'pending-confirmation': 'Awaiting HM Confirmation',
  'pending-admin': 'Awaiting Admin Approval',
  approved: 'Approved — ready to publish',
  rejected: 'Rejected',
  published: 'Published',
};

export interface Position {
  id: string;
  title: string;
  department: string;
  gradeHint?: string;
  description?: string;
  isActive: boolean;
  createdAt?: any;
  createdBy?: string;
}

export interface RequisitionHistoryEntry {
  action: string;
  byId: string;
  byName: string;
  comment?: string;
  at: Timestamp | Date;
}

export interface Requisition {
  id: string;
  referenceNumber: string;
  positionId: string;
  positionTitle: string;
  department: string;
  /** Free-text job grade code, e.g. "4b", "9", "Z". Mandatory. */
  grade: string;
  priority: RequisitionPriority;
  vacancies: number;
  advertType: AdvertType;
  /** Screening question templates (from the admin question bank). */
  questions: BankQuestion[];
  notes?: string;
  jobDescriptionUrl?: string;
  jobDescriptionFileName?: string;
  /** Rich-text job description (HTML), authored alongside or instead of the PDF upload. */
  jobDescription?: string;
  status: RequisitionStatus;
  /** Set when the HM fast-tracked past admin approval. */
  skippedApproval?: boolean;
  skipReason?: string;
  adminComment?: string;
  /** The published job's id once the recruiter publishes. */
  jobId?: string;
  createdById: string;
  createdByName: string;
  /**
   * The hiring manager who owns confirmation of this requisition. Equal to
   * createdById/createdByName when an HM raised it themselves; set to the
   * chosen HM when a recruiter raises it on their behalf (request 3) — this
   * is what RequisitionApprovals.tsx filters on, not createdById.
   */
  hiringManagerId: string;
  hiringManagerName: string;
  history: RequisitionHistoryEntry[];
  createdAt?: any;
  updatedAt?: any;
}

// ── Positions ───────────────────────────────────────────────────────

export async function getPositions(activeOnly = true): Promise<Position[]> {
  const snap = await getDocs(collection(db, 'Positions'));
  const positions = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Position));
  return activeOnly ? positions.filter((p) => p.isActive) : positions;
}

export async function createPosition(
  input: { title: string; department: string; gradeHint?: string; description?: string },
  createdBy: string
): Promise<string> {
  const docRef = await addDoc(collection(db, 'Positions'), {
    ...input,
    isActive: true,
    createdAt: serverTimestamp(),
    createdBy,
  });
  return docRef.id;
}

export async function updatePosition(
  id: string,
  updates: Partial<Pick<Position, 'title' | 'department' | 'gradeHint' | 'description' | 'isActive'>>
): Promise<void> {
  await updateDoc(doc(db, 'Positions', id), updates);
}

// ── Reference numbers ───────────────────────────────────────────────

async function getNextReferenceNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const counterRef = doc(db, 'Counters', 'requisitions');
  const sequence = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const data = snap.exists() ? (snap.data() as { year: number; current: number }) : null;
    const current = data && data.year === year ? data.current : 0;
    const next = current + 1;
    tx.set(counterRef, { year, current: next });
    return next;
  });
  return `REQ-${year}-${String(sequence).padStart(4, '0')}`;
}

// ── Helpers ─────────────────────────────────────────────────────────

function historyEntry(action: string, by: { id: string; name: string }, comment?: string): RequisitionHistoryEntry {
  return { action, byId: by.id, byName: by.name, ...(comment ? { comment } : {}), at: new Date() };
}

async function notifyRole(
  role: 'recruiter' | 'hiring-manager' | 'admin',
  title: string,
  body: string,
  relatedId: string,
  by: { id: string; name: string }
) {
  try {
    const snap = await getDocs(query(collection(db, 'Users'), where('role', '==', role)));
    await Promise.all(
      snap.docs.map((d) =>
        notify({ userId: d.id, title, body, type: 'general', relatedId, createdById: by.id })
      )
    );
  } catch {
    // best-effort
  }
}

/** Hiring managers a recruiter can raise a requisition on behalf of. */
export async function getHiringManagers(): Promise<{ id: string; name: string }[]> {
  const snap = await getDocs(query(collection(db, 'Users'), where('role', '==', 'hiring-manager')));
  return snap.docs.map((d) => ({ id: d.id, name: (d.data().name as string) || 'Unnamed' }));
}

function assertGrade(grade: string) {
  if (!GRADE_REGEX.test(grade)) {
    throw new Error('Job grade must be 1–10 letters/digits (e.g. "3b", "9", "Z").');
  }
}

// ── Flow ────────────────────────────────────────────────────────────

/**
 * Step 1: HM (or recruiter) raises the requisition.
 *
 * An HM-raised requisition goes to the recruiter for refinement, as before.
 * A recruiter-raised requisition skips that refinement step — there's no
 * refining before the recruiter has even seen it — and goes straight to the
 * named hiring manager for confirmation. `hiringManager` is required in that
 * case; it's who RequisitionApprovals.tsx's pending-confirmation queue is
 * filtered on.
 */
export async function createRequisition(input: {
  positionId: string;
  positionTitle: string;
  department: string;
  grade: string;
  priority: RequisitionPriority;
  vacancies: number;
  advertType: AdvertType;
  questions: BankQuestion[];
  notes?: string;
  jobDescription?: string;
  jobDescriptionFile?: File | null;
  createdBy: { id: string; name: string };
  createdByRole: 'hiring-manager' | 'recruiter';
  hiringManager?: { id: string; name: string };
}): Promise<Requisition> {
  assertGrade(input.grade);
  if (input.createdByRole === 'recruiter' && !input.hiringManager) {
    throw new Error('Select the hiring manager who should confirm this requisition.');
  }
  const referenceNumber = await getNextReferenceNumber();

  let jobDescriptionUrl: string | undefined;
  let jobDescriptionFileName: string | undefined;
  if (input.jobDescriptionFile && STORAGE_ENABLED) {
    const file = input.jobDescriptionFile;
    const storageRef = ref(storage, `job-descriptions/${referenceNumber}/${file.name}`);
    await uploadBytes(storageRef, file);
    jobDescriptionUrl = await getDownloadURL(storageRef);
    jobDescriptionFileName = file.name;
  }

  const isRecruiterRaised = input.createdByRole === 'recruiter';
  const hiringManagerId = isRecruiterRaised ? input.hiringManager!.id : input.createdBy.id;
  const hiringManagerName = isRecruiterRaised ? input.hiringManager!.name : input.createdBy.name;
  const status: RequisitionStatus = isRecruiterRaised ? 'pending-confirmation' : 'with-recruiter';
  const historyMessage = isRecruiterRaised
    ? 'Raised by recruiter — recruiter refinement step skipped'
    : 'Created — sent to recruiter';

  const requisition: Omit<Requisition, 'id'> = {
    referenceNumber,
    positionId: input.positionId,
    positionTitle: input.positionTitle,
    department: input.department,
    grade: input.grade,
    priority: input.priority,
    vacancies: input.vacancies,
    advertType: input.advertType,
    questions: input.questions,
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.jobDescription ? { jobDescription: input.jobDescription } : {}),
    ...(jobDescriptionUrl ? { jobDescriptionUrl, jobDescriptionFileName } : {}),
    status,
    hiringManagerId,
    hiringManagerName,
    createdById: input.createdBy.id,
    createdByName: input.createdBy.name,
    history: [historyEntry(historyMessage, input.createdBy)],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'Requisitions', referenceNumber), requisition);
  await logAudit(input.createdBy, 'create', 'Requisition', referenceNumber, input.positionTitle);

  if (isRecruiterRaised) {
    await notify({
      userId: hiringManagerId,
      title: 'Requisition ready for your confirmation',
      body: `${input.createdBy.name} raised ${referenceNumber} (${input.positionTitle}, grade ${input.grade}, ${PRIORITY_STYLES[input.priority].label} priority) on your behalf. Please confirm it.`,
      type: 'general',
      relatedId: referenceNumber,
      createdById: input.createdBy.id,
    });
  } else {
    await notifyRole('recruiter', 'New requisition to review',
      `${input.createdBy.name} raised ${referenceNumber} (${input.positionTitle}, grade ${input.grade}, ${PRIORITY_STYLES[input.priority].label} priority). Please review and refine it.`,
      referenceNumber, input.createdBy);
  }
  return { id: referenceNumber, ...requisition };
}

/** Step 2: recruiter edits the details (only while it sits with the recruiter). */
export async function updateRequisitionDetails(
  requisition: Requisition,
  updates: Partial<Pick<Requisition, 'grade' | 'priority' | 'vacancies' | 'advertType' | 'questions' | 'notes' | 'jobDescription'>>,
  by: { id: string; name: string }
): Promise<void> {
  if (requisition.status !== 'with-recruiter') {
    throw new Error('This requisition is not editable at its current stage.');
  }
  if (updates.grade !== undefined) assertGrade(updates.grade);
  await updateDoc(doc(db, 'Requisitions', requisition.id), {
    ...updates,
    history: [...requisition.history, historyEntry('Edited by recruiter', by)],
    updatedAt: serverTimestamp(),
  });
  await logAudit(by, 'update', 'Requisition', requisition.id, Object.keys(updates).join(', '));
}

/** Step 3: recruiter sends it back to the HM for confirmation. */
export async function sendForConfirmation(
  requisition: Requisition,
  by: { id: string; name: string }
): Promise<void> {
  if (requisition.status !== 'with-recruiter') {
    throw new Error('Only requisitions with the recruiter can be sent for confirmation.');
  }
  await updateDoc(doc(db, 'Requisitions', requisition.id), {
    status: 'pending-confirmation',
    history: [...requisition.history, historyEntry('Sent to hiring manager for confirmation', by)],
    updatedAt: serverTimestamp(),
  });
  await notify({
    userId: requisition.hiringManagerId,
    title: 'Requisition ready for your confirmation',
    // JE-3: the HM is told the job grade they are confirming.
    body: `${by.name} has refined ${requisition.referenceNumber} (${requisition.positionTitle}, grade ${requisition.grade || 'not set'}). Please confirm it.`,
    type: 'general',
    relatedId: requisition.id,
    createdById: by.id,
  });
  await logAudit(by, 'status-change', 'Requisition', requisition.id, 'sent for confirmation');
}

/**
 * Step 4: HM confirms. With `skipApproval` the requisition bypasses admin
 * approval — this is explicitly documented on the record and audit trail.
 */
export async function confirmRequisition(
  requisition: Requisition,
  by: { id: string; name: string },
  skipApproval: boolean,
  skipReason?: string
): Promise<void> {
  if (requisition.status !== 'pending-confirmation') {
    throw new Error('This requisition is not awaiting confirmation.');
  }
  if (skipApproval) {
    await updateDoc(doc(db, 'Requisitions', requisition.id), {
      status: 'approved',
      skippedApproval: true,
      skipReason: skipReason || 'Not given',
      history: [...requisition.history,
        historyEntry('Confirmed — ADMIN APPROVAL SKIPPED by hiring manager', by, skipReason)],
      updatedAt: serverTimestamp(),
    });
    await logAudit(by, 'status-change', 'Requisition', requisition.id,
      `confirmed + admin approval SKIPPED (${skipReason || 'no reason given'})`);
    await notifyRole('admin', 'Requisition approved without admin review',
      `${by.name} confirmed ${requisition.referenceNumber} (${requisition.positionTitle}) and skipped admin approval. Reason: ${skipReason || 'not given'}.`,
      requisition.id, by);
    await notifyRole('recruiter', 'Requisition ready to publish',
      `${requisition.referenceNumber} (${requisition.positionTitle}) is approved and ready to publish.`,
      requisition.id, by);
  } else {
    await updateDoc(doc(db, 'Requisitions', requisition.id), {
      status: 'pending-admin',
      history: [...requisition.history, historyEntry('Confirmed by hiring manager', by)],
      updatedAt: serverTimestamp(),
    });
    await logAudit(by, 'status-change', 'Requisition', requisition.id, 'confirmed');
    await notifyRole('admin', 'Requisition awaiting your approval',
      `${by.name} confirmed ${requisition.referenceNumber} (${requisition.positionTitle}). It needs admin approval.`,
      requisition.id, by);
  }
}

/** HM (or admin) can push it back to the recruiter with a comment. */
export async function returnToRecruiter(
  requisition: Requisition,
  by: { id: string; name: string },
  comment: string
): Promise<void> {
  await updateDoc(doc(db, 'Requisitions', requisition.id), {
    status: 'with-recruiter',
    history: [...requisition.history, historyEntry('Returned to recruiter', by, comment)],
    updatedAt: serverTimestamp(),
  });
  await notifyRole('recruiter', 'Requisition returned for changes',
    `${by.name} returned ${requisition.referenceNumber}: ${comment}`, requisition.id, by);
  await logAudit(by, 'status-change', 'Requisition', requisition.id, `returned: ${comment}`);
}

/** Step 5: admin approves or rejects. */
export async function adminDecideRequisition(
  requisition: Requisition,
  decision: 'approved' | 'rejected',
  comment: string | undefined,
  by: { id: string; name: string }
): Promise<void> {
  if (requisition.status !== 'pending-admin') {
    throw new Error('This requisition is not awaiting admin approval.');
  }
  await updateDoc(doc(db, 'Requisitions', requisition.id), {
    status: decision,
    ...(comment ? { adminComment: comment } : {}),
    history: [...requisition.history, historyEntry(`Admin ${decision}`, by, comment)],
    updatedAt: serverTimestamp(),
  });
  await notify({
    userId: requisition.createdById,
    title: `Requisition ${decision}`,
    body: `${requisition.referenceNumber} (${requisition.positionTitle}) was ${decision} by ${by.name}.${comment ? ` Comment: ${comment}` : ''}`,
    type: 'general',
    relatedId: requisition.id,
    createdById: by.id,
  });
  if (decision === 'approved') {
    await notifyRole('recruiter', 'Requisition ready to publish',
      `${requisition.referenceNumber} (${requisition.positionTitle}) is approved and ready to publish.`, requisition.id, by);
  }
  await logAudit(by, 'status-change', 'Requisition', requisition.id, `admin ${decision}`);
}

/** Step 6: recruiter published the job — link it and close the loop. */
export async function markRequisitionPublished(
  requisitionId: string,
  jobId: string,
  by: { id: string; name: string }
): Promise<void> {
  const snap = await getDoc(doc(db, 'Requisitions', requisitionId));
  if (!snap.exists()) return;
  const requisition = { id: snap.id, ...snap.data() } as Requisition;
  await updateDoc(doc(db, 'Requisitions', requisitionId), {
    status: 'published',
    jobId,
    history: [...(requisition.history ?? []), historyEntry(`Job published (${jobId})`, by)],
    updatedAt: serverTimestamp(),
  });
  // SEC-3 (I5): the requisition's hiring manager is always in the published
  // job's scope, taken from the requisition actually being published (legacy
  // requisitions: the creator, as toRequisition reads them).
  const hmId = toRequisition(snap.id, snap.data()).hiringManagerId;
  if (hmId) {
    await updateDoc(doc(db, 'Jobs', jobId), { hiringTeamIds: arrayUnion(hmId) });
  }
  await notify({
    userId: requisition.createdById,
    title: 'Job published',
    body: `The job for ${requisition.referenceNumber} (${requisition.positionTitle}) has been published by ${by.name}.`,
    type: 'general',
    relatedId: jobId,
    createdById: by.id,
  });
  await logAudit(by, 'status-change', 'Requisition', requisitionId, `published as ${jobId}`);
}

// ── Reads ───────────────────────────────────────────────────────────

function toRequisition(id: string, data: any): Requisition {
  return {
    history: [],
    questions: [],
    priority: 'medium',
    ...data,
    // Requisitions written before request 3 have no hiringManagerId — for
    // those, the creator was always the hiring manager, so fall back to them.
    // Must come after the ...data spread, not before, or it would always be
    // overwritten back to undefined.
    hiringManagerId: data.hiringManagerId ?? data.createdById,
    hiringManagerName: data.hiringManagerName ?? data.createdByName,
    id,
  } as Requisition;
}

export async function getRequisitions(): Promise<Requisition[]> {
  const snap = await getDocs(query(collection(db, 'Requisitions'), orderBy('createdAt', 'desc')));
  return snap.docs.map((d) => toRequisition(d.id, d.data()));
}

/** SEC-3 (I5): requisitions published as this job (markRequisitionPublished sets jobId). */
export async function getRequisitionsForJob(jobId: string): Promise<Requisition[]> {
  const snap = await getDocs(query(collection(db, 'Requisitions'), where('jobId', '==', jobId)));
  return snap.docs.map((d) => toRequisition(d.id, d.data()));
}

export async function getRequisitionById(id: string): Promise<Requisition | null> {
  const snap = await getDoc(doc(db, 'Requisitions', id));
  return snap.exists() ? toRequisition(snap.id, snap.data()) : null;
}
