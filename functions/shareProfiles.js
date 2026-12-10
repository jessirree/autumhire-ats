// I4.3 (C9, LL-9): "Send via Autumhire". Staff share one or more candidate
// profiles by email with the CV, cover letter and other documents ATTACHED.
//
// Why a function and not links: the stored document URLs are Firebase
// download-token URLs (getDownloadURL in applicationService.ts and
// profileService.ts). Anyone holding one can open the file for as long as
// the token exists, whatever storage.rules says, so they must never be put
// in an email. Here the Admin SDK reads the objects and attaches the bytes;
// no URL leaves the server.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { sendMail } = require('./mail');
const {
  DEFAULT_CAP_BYTES,
  applicationDocuments,
  buildShareEmail,
  isCandidateDocumentPath,
  planAttachments,
  storagePathFromUrl,
} = require('./shareEmail');
const { outOfScopeApplicationIds } = require('./shareScope');

const STAFF_ROLES = ['admin', 'recruiter', 'hiring-manager'];
const MAX_APPLICATIONS = 25;
const MAX_RECIPIENTS = 10;
const MAX_NOTE = 2000;
// No CR/LF or commas inside one address: nodemailer gets a list, never a header string to split.
const EMAIL = /^[^\s@,;<>"\r\n]+@[^\s@,;<>"\r\n]+\.[^\s@,;<>"\r\n]+$/;

function validate(data) {
  const ids = data?.applicationIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_APPLICATIONS || !ids.every((x) => typeof x === 'string' && x && !x.includes('/'))) {
    throw new HttpsError('invalid-argument', `Choose between 1 and ${MAX_APPLICATIONS} candidates.`);
  }
  const recipients = data?.recipients;
  if (!Array.isArray(recipients) || recipients.length === 0 || recipients.length > MAX_RECIPIENTS) {
    throw new HttpsError('invalid-argument', `Enter between 1 and ${MAX_RECIPIENTS} email addresses.`);
  }
  const bad = recipients.filter((r) => typeof r !== 'string' || !EMAIL.test(r.trim()));
  if (bad.length) throw new HttpsError('invalid-argument', `Not a valid email address: ${bad.map(String).join(', ')}`);
  const note = data?.note ?? '';
  if (typeof note !== 'string' || note.length > MAX_NOTE) {
    throw new HttpsError('invalid-argument', `The note must be at most ${MAX_NOTE} characters.`);
  }
  return { applicationIds: [...new Set(ids)], recipients: [...new Set(recipients.map((r) => r.trim().toLowerCase()))], note };
}

/** The buckets a stored document URL may point at: this project's only. */
function allowedBuckets() {
  const set = new Set();
  try {
    set.add(getStorage().bucket().name);
  } catch {
    // No default bucket configured (some emulator setups): fall back to the project's names below.
  }
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
  if (project) {
    set.add(`${project}.firebasestorage.app`);
    set.add(`${project}.appspot.com`);
  }
  return set;
}

/** Size or problem for one listed document, without downloading it. */
async function inspectDocument(doc, application, buckets) {
  const loc = storagePathFromUrl(doc.url);
  if (!loc || !buckets.has(loc.bucket) || !isCandidateDocumentPath(loc.path, application)) {
    return { ...doc, problem: 'unavailable' };
  }
  const file = getStorage().bucket(loc.bucket).file(loc.path);
  try {
    const [meta] = await file.getMetadata();
    return { ...doc, bucket: loc.bucket, path: loc.path, size: Number(meta.size) || 0, contentType: meta.contentType || 'application/pdf' };
  } catch (err) {
    if (err?.code === 404) return { ...doc, problem: 'missing' };
    throw err;
  }
}

exports.shareCandidateProfiles = onCall(
  { secrets: ['SMTP_PASSWORD'], memory: '512MiB', timeoutSeconds: 120 },
  async (request) => {
    // Staff only, by the role claim syncUserRoleClaim keeps in step with Users/{uid}.
    if (!request.auth || !STAFF_ROLES.includes(request.auth.token?.role)) {
      throw new HttpsError('permission-denied', 'Only staff can share candidate profiles.');
    }
    const { applicationIds, recipients, note } = validate(request.data);
    const db = getFirestore();
    const senderId = request.auth.uid;
    const senderSnap = await db.collection('Users').doc(senderId).get();
    // The claim lags the account: it survives deactivation (syncUserRoleClaim
    // does not read status) and a demotion until the ID token refreshes (up
    // to an hour). So check the Users doc too, the way firestore.rules does
    // with isActive() and userRole().
    const sender = senderSnap.exists ? senderSnap.data() : null;
    if (!sender || sender.status === 'inactive' || !STAFF_ROLES.includes(sender.role)) {
      throw new HttpsError('permission-denied', 'This account cannot share candidate profiles.');
    }
    const senderName = sender.name || request.auth.token?.name || 'A colleague';

    const appSnaps = await Promise.all(applicationIds.map((id) => db.collection('Applications').doc(id).get()));
    const missing = applicationIds.filter((_, i) => !appSnaps[i].exists);
    if (missing.length) throw new HttpsError('not-found', `Application not found: ${missing.join(', ')}`);
    const applications = appSnaps.map((s) => ({ id: s.id, ...s.data() }));

    // Question types, so a date answer reads as a date (C4).
    const jobIds = [...new Set(applications.map((a) => a.jobId).filter(Boolean))];
    const jobSnaps = await Promise.all(jobIds.map((id) => db.collection('Jobs').doc(id).get()));

    // SEC-3 F6 (I5): a hiring manager shares only candidates on jobs whose
    // hiring team includes them, the scope firestore.rules applies to reads.
    const jobsById = new Map(jobSnaps.filter((js) => js.exists).map((js) => [js.id, js.data()]));
    const outOfScope = outOfScopeApplicationIds({ uid: senderId, role: sender.role }, applications, jobsById);
    if (outOfScope.length) {
      throw new HttpsError(
        'permission-denied',
        `You are not on the hiring team for: ${outOfScope.join(', ')}. Nothing was sent.`
      );
    }

    const questionTypes = new Map();
    for (const js of jobSnaps) {
      for (const q of (js.exists && js.data().questions) || []) questionTypes.set(`${js.id}/${q.id}`, q.type);
    }

    const buckets = allowedBuckets();
    const candidates = await Promise.all(
      applications.map(async (a) => ({
        applicationId: a.id,
        name: a.candidateName || 'Candidate',
        email: a.email,
        phone: a.phone,
        location: [a.city, a.country].filter(Boolean).join(', '),
        jobTitle: a.jobTitle,
        department: a.department,
        status: a.status,
        prescreenScore: a.prescreenScore,
        answers: (a.answers || []).map((x) => ({ question: x.question, answer: x.answer, type: questionTypes.get(`${a.jobId}/${x.questionId}`) })),
        documents: await Promise.all(applicationDocuments(a).map((d) => inspectDocument(d, a, buckets))),
      }))
    );

    const plan = planAttachments(candidates, DEFAULT_CAP_BYTES);
    const { subject, text, html } = buildShareEmail({ candidates, note, senderName, plan });

    const byPath = new Map();
    for (const c of candidates) for (const d of c.documents) if (d.path) byPath.set(d.path, d);
    const attachments = await Promise.all(
      plan.attachments.map(async (att) => {
        const d = byPath.get(att.path);
        const [content] = await getStorage().bucket(d.bucket).file(d.path).download();
        return { filename: att.filename, content, contentType: d.contentType };
      })
    );

    let emailStatus;
    let emailError;
    let emailSkipReason;
    try {
      const result = await sendMail({ to: recipients, subject, text, html, attachments });
      if (result.skipped) {
        emailStatus = 'skipped';
        emailSkipReason = 'mail-disabled';
      } else {
        emailStatus = 'sent';
      }
    } catch (err) {
      emailStatus = 'failed';
      emailError = err?.message || 'SMTP send failed.';
    }

    // The record of what was (or would have been) sent: the outbox write-back
    // pattern (outbox.js), and what the LL-9 flow test reads with mail off.
    const shareRef = db.collection('ProfileShares').doc();
    await shareRef.set({
      applicationIds,
      recipients,
      note,
      subject,
      sharedById: senderId,
      sharedByName: senderName,
      attachments: plan.attachments.map((a) => ({ applicationId: a.applicationId, filename: a.filename, size: a.size })),
      skipped: plan.skipped.map((s) => ({ applicationId: s.applicationId, filename: s.filename, reason: s.reason })),
      totalBytes: plan.totalBytes,
      emailStatus,
      ...(emailSkipReason ? { emailSkipReason } : {}),
      ...(emailError ? { emailError } : {}),
      createdAt: FieldValue.serverTimestamp(),
    });

    // CLAUDE.md rule 3: one audit entry per shared application.
    const verb = emailStatus === 'sent' ? 'Shared' : emailStatus === 'skipped' ? 'Share not sent (mail off):' : 'Share failed:';
    const batch = db.batch();
    for (const c of candidates) {
      const n = plan.attachments.filter((a) => a.applicationId === c.applicationId).length;
      const left = plan.skipped.filter((s) => s.applicationId === c.applicationId).length;
      batch.set(db.collection('AuditLog').doc(), {
        actorId: senderId,
        actorName: senderName,
        action: 'share',
        entity: 'Application',
        entityId: c.applicationId,
        detail: `${verb} profile of ${c.name} to ${recipients.join(', ')} (${n} document(s) attached${left ? `, ${left} left out` : ''}; share ${shareRef.id})`,
        at: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();

    console.log(`shareCandidateProfiles: ${emailStatus} share ${shareRef.id}, ${applicationIds.length} application(s), ${attachments.length} attachment(s)`);
    if (emailStatus === 'failed') throw new HttpsError('internal', `The email could not be sent: ${emailError}`);

    return {
      shareId: shareRef.id,
      status: emailStatus,
      attached: plan.attachments.map((a) => a.filename),
      skipped: plan.skipped.map((s) => ({ filename: s.filename, reason: s.reason })),
    };
  }
);
