const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

// Mirrors src/lib/appUrl.ts's staffInterviewsPath. Admins have no interviews
// page, so their link is the admin dashboard.
function staffInterviewsPath(role) {
  if (role === 'hiring-manager') return '/hiring/interviews';
  if (role === 'admin') return '/admin/dashboard';
  return '/recruiter/interviews';
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * scheduledAt is a datetime-local string with no zone ("2027-06-15T10:00"),
 * the wall-clock time the scheduler typed. It is formatted from its own
 * digits, never through a Date in the function's zone (UTC on Cloud
 * Functions), which would shift it.
 */
function formatWhen(scheduledAt) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(scheduledAt || ''));
  if (!m) return String(scheduledAt || 'the scheduled time');
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]} at ${m[4]}:${m[5]}`;
}

function appBaseUrl() {
  return String(process.env.APP_BASE_URL || '').replace(/\/+$/, '');
}

/**
 * I2.5 (C19): when a candidate confirms or declines an interview, tell the
 * person who scheduled it and every panel member.
 *
 * Server-side for the same reason as notifyOfferResponse
 * (offerNotifications.js): the Notifications create rule only lets a
 * non-staff client address a notification to itself, so the candidate's own
 * browser cannot notify the recruiter. The Admin SDK can.
 *
 * Fires only when candidateResponse actually changes to confirmed/declined,
 * which only the candidate's own update can do: firestore.rules denies
 * staff any write to the response fields.
 * Each notification has a deterministic id and is written with create(),
 * so a retried trigger (Firestore triggers can fire more than once) cannot
 * send a second copy; a later change of mind has a new respondedAt and so a
 * new id.
 */
exports.notifyInterviewResponse = onDocumentUpdated('Interviews/{interviewId}', async (event) => {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (!before || !after) return;

  const previous = before.candidateResponse || 'pending';
  const response = after.candidateResponse;
  if (response === previous) return;
  if (!['confirmed', 'declined'].includes(response)) return;

  const interviewId = event.params.interviewId;
  const recipients = [...new Set([after.scheduledById, ...(after.panel || []).map((p) => p && p.id)].filter(Boolean))];
  if (recipients.length === 0) {
    console.warn(`notifyInterviewResponse: interview ${interviewId} has no scheduler or panel to notify`);
    return;
  }

  const db = getFirestore();
  const respondedMs = after.respondedAt && typeof after.respondedAt.toMillis === 'function' ? after.respondedAt.toMillis() : 0;
  const reason = response === 'declined' && after.declineReason ? ` Reason: ${after.declineReason}` : '';
  const verb = response === 'confirmed' ? 'confirmed' : 'declined';

  // One recipient's failure must not cost the others their notification, so
  // each is tried on its own and failures are logged by recipient.
  const failed = [];
  for (const uid of recipients) {
    const ref = db.collection('Notifications').doc(`interview-response-${interviewId}-${respondedMs}-${uid}`);
    try {
      const userSnap = await db.collection('Users').doc(uid).get();
      const role = userSnap.exists ? userSnap.data().role : undefined;
      const link = `${appBaseUrl()}${staffInterviewsPath(role)}`;
      await ref.create({
        userId: uid,
        title: `Interview ${verb}: ${after.candidateName}, ${after.jobTitle}`,
        body:
          `${after.candidateName} has ${verb} the interview for ${after.jobTitle} on ${formatWhen(after.scheduledAt)}.` +
          `${reason} Interviews page: ${link}`,
        type: 'interview-response',
        relatedId: interviewId,
        createdById: after.candidateId,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (err) {
      if (err.code === 6 /* ALREADY_EXISTS */) {
        console.log(`notifyInterviewResponse: ${ref.id} already exists, skipping duplicate delivery`);
        continue;
      }
      failed.push(uid);
      console.error(`notifyInterviewResponse: could not notify ${uid} for interview ${interviewId}`, err?.message);
    }
  }
  if (failed.length > 0) {
    console.error(`notifyInterviewResponse: ${failed.length} of ${recipients.length} recipient(s) not notified for interview ${interviewId}: ${failed.join(', ')}`);
  }
});
