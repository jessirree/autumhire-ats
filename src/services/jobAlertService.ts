import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { notify } from './notificationService';
import { appUrl } from '../lib/appUrl';

export interface JobAlert {
  userId: string;
  email: string;
  name: string;
  createdAt?: any;
}

const COL = 'JobAlerts';

/** One subscription per user — the doc id is the uid. */
export async function subscribeToJobAlerts(user: { id: string; email: string; name: string }): Promise<void> {
  await setDoc(doc(db, COL, user.id), {
    userId: user.id,
    email: user.email,
    name: user.name,
    createdAt: serverTimestamp(),
  });
}

export async function unsubscribeFromJobAlerts(userId: string): Promise<void> {
  await deleteDoc(doc(db, COL, userId));
}

export async function isSubscribed(userId: string): Promise<boolean> {
  const snap = await getDoc(doc(db, COL, userId));
  return snap.exists();
}

/** The public job page a job alert links to (App.tsx's /jobs/:jobId). */
export function publicJobPath(jobId: string): string {
  return `/jobs/${encodeURIComponent(jobId)}`;
}

/**
 * Sends a notification to every subscriber when a job goes live. The
 * Notifications collection is the email outbox (functions/outbox.js), so
 * this body is also the alert email. C3: it names the job and links
 * straight to its public page, built with appUrl() like every other link
 * in a notification.
 */
export async function notifyJobAlertSubscribers(
  job: { id: string; title: string; location: string },
  by: { id: string; name: string }
): Promise<number> {
  const link = appUrl(publicJobPath(job.id));
  const snap = await getDocs(collection(db, COL));
  const subscribers = snap.docs.map((d) => d.data() as JobAlert);
  await Promise.all(
    subscribers.map((s) =>
      notify({
        userId: s.userId,
        email: s.email,
        title: `New job at Autumhire: ${job.title}`,
        body: `A new position has just been advertised: ${job.title}${job.location ? ` (${job.location})` : ''}.\n\nView the job and apply: ${link}`,
        type: 'general',
        relatedId: job.id,
        createdById: by.id,
      })
    )
  );
  return subscribers.length;
}
