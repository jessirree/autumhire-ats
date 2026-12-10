const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const { chooseOfferResponseRecipient, FALLBACK_SOURCES } = require('./offerRecipient');

/**
 * Who hears about the candidate's answer: the rule is chooseOfferResponseRecipient
 * (functions/offerRecipient.js; I6 follow-up F2). This gathers its inputs:
 * the approver's role (Users), the requisition's hiring manager, the job.
 * Logs when it has to fall back to the team, the coordinator or the creator.
 */
async function resolveOfferResponseRecipient(offerId, offer) {
  const db = getFirestore();
  const [jobSnap, approverSnap] = await Promise.all([
    offer.jobId ? db.collection('Jobs').doc(offer.jobId).get() : Promise.resolve(null),
    offer.approverId ? db.collection('Users').doc(offer.approverId).get() : Promise.resolve(null),
  ]);
  const job = jobSnap && jobSnap.exists ? jobSnap.data() : null;
  let requisitionHmId = null;
  if (job && job.requisitionId) {
    const reqSnap = await db.collection('Requisitions').doc(job.requisitionId).get();
    if (reqSnap.exists) requisitionHmId = reqSnap.data().hiringManagerId || null;
  }
  const approver = approverSnap && approverSnap.exists ? { id: offer.approverId, role: approverSnap.data().role } : null;
  const choice = chooseOfferResponseRecipient({ approver, requisitionHmId, job });
  if (choice && FALLBACK_SOURCES.includes(choice.source)) {
    console.warn(JSON.stringify({ notifyOfferResponse: { offerId, jobId: offer.jobId, recipientFallback: choice.source, recipientId: choice.id } }));
  }
  return choice ? choice.id : null;
}

/**
 * Delivers the "candidate responded to an offer" notification server-side.
 *
 * respondToOffer (src/services/offerService.ts) used to write this
 * notification from the candidate's own client, addressed to
 * offer.createdById. The Notifications create rule only allows a non-staff
 * client to address a notification to itself, so that write was silently
 * denied the moment the rule was tightened to close the F0 open relay — the
 * candidate's accept/decline updated the offer but notified nobody.
 *
 * Moving it here fixes that (the Admin SDK bypasses rules) and fixes row 9.2
 * properly at the same time: the recipient is resolved to the actual hiring
 * manager (resolveOfferResponseRecipient), not whoever happens to be
 * offer.createdById.
 *
 * respondedByCandidate is what tells this apart from a staff-recorded
 * decision (recordOfferDecision, via OffersPage) — that path already
 * notifies client-side as a staff action, which the rule allows; firing here
 * too would double it.
 */
exports.notifyOfferResponse = onDocumentUpdated('Offers/{offerId}', async (event) => {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (!before || !after) return;

  if (!after.respondedByCandidate || before.respondedByCandidate) return;
  if (before.status === after.status) return;
  if (!['accepted', 'rejected'].includes(after.status)) return;

  const offerId = event.params.offerId;
  const recipientId = await resolveOfferResponseRecipient(offerId, after);
  if (!recipientId) {
    console.warn(`notifyOfferResponse: no hiring manager resolved for offer ${offerId} (job ${after.jobId})`);
    return;
  }

  // Deterministic id + create() (fails if it already exists) rather than
  // add(), since Firestore triggers can fire more than once for the same
  // underlying write and a duplicate offer-response notification would be a
  // visible, confusing defect.
  const notificationRef = getFirestore().collection('Notifications').doc(`offer-response-${offerId}`);
  try {
    await notificationRef.create({
      userId: recipientId,
      title: `Offer ${after.status} — ${after.candidateName}`,
      body:
        `${after.candidateName} has ${after.status} the offer for ${after.jobTitle}.` +
        (after.status === 'accepted' ? ' Open the Offers page to finalize the hire.' : ''),
      type: 'offer',
      relatedId: offerId,
      createdById: after.candidateId,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    if (err.code === 6 /* ALREADY_EXISTS */) {
      console.log(`notifyOfferResponse: ${notificationRef.id} already exists, skipping duplicate delivery`);
      return;
    }
    throw err;
  }
});
