import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';

// 'share' is written by the shareCandidateProfiles Cloud Function (I4.3), not by logAudit.
// 'view' is written by the viPlaybackUrl Cloud Function each time a recording's URL is issued (video interviews).
export type AuditAction = 'create' | 'update' | 'delete' | 'status-change' | 'login' | 'apply' | 'share' | 'view';

export interface AuditEntry {
  id: string;
  actorId: string;
  actorName: string;
  action: AuditAction;
  entity: string;
  entityId: string;
  detail: string;
  at?: Timestamp | null;
}

/** Most recent audit entries (admin viewer). */
export async function getAuditLog(max = 200): Promise<AuditEntry[]> {
  const snap = await getDocs(query(collection(db, 'AuditLog'), orderBy('at', 'desc'), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as AuditEntry));
}

/**
 * The fields of one AuditLog entry. For a write that must be audited in the
 * same batch or transaction as the change itself (I6.5 job auto-close), so
 * the change can never land without its entry.
 */
export function auditEntryFields(
  actor: { id: string; name: string },
  action: AuditAction,
  entity: string,
  entityId: string,
  detail?: string
) {
  return {
    actorId: actor.id,
    actorName: actor.name,
    action,
    entity,
    entityId,
    detail: detail ?? '',
    at: serverTimestamp(),
  };
}

/** A new AuditLog document reference, for auditEntryFields in a batch or transaction. */
export function newAuditEntryRef() {
  return doc(collection(db, 'AuditLog'));
}

/**
 * Fire-and-forget audit trail. Never throws — an audit failure must not
 * break the user-facing action.
 */
export async function logAudit(
  actor: { id: string; name: string },
  action: AuditAction,
  entity: string,
  entityId: string,
  detail?: string
): Promise<void> {
  try {
    await addDoc(collection(db, 'AuditLog'), auditEntryFields(actor, action, entity, entityId, detail));
  } catch (err) {
    // Must never throw — an audit failure must not block the user's action.
    // Must not be silent either: a bare `catch {}` here is exactly what hid
    // the missing AuditLog security rule for the life of the project.
    console.warn('Failed to write audit log entry', err);
  }
}
