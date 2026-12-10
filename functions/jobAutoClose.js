/**
 * JA-7 (Wave I batch I6.5): "Automatic closure of job adverts after the
 * closing date unless otherwise re-opened."
 *
 * Every day shortly after midnight in Nairobi, every Active or Re-advertised
 * job whose closing date is over (the whole closing day, Nairobi time) is
 * set to Closed, with one AuditLog entry per job. A re-opened job has a new
 * closing date (or, re-opened with none, no closing date at all), so it is
 * left alone until that date is over. Before this, the stored status only
 * flipped when a recruiter or admin happened to load a job list
 * (jobService.autoCloseExpired), and reports counted stale-open adverts.
 *
 * Admin SDK: firestore.rules do not apply. The selection logic is pure and
 * unit-tested (tests/jobAutoClose.test.ts); the handler is tested against
 * the Firestore emulator (tests/jobAutoClose.emulator.test.ts), because the
 * Functions emulator cannot trigger a scheduled function.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');

const TIME_ZONE = 'Africa/Nairobi';
/** Statuses a job can be auto-closed from (the ones candidates can apply to). */
const CLOSABLE_STATUSES = ['Active', 'Re-advertised'];
const SYSTEM_ACTOR = { id: 'system:job-auto-close', name: 'Scheduled job auto-close' };
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar date (yyyy-mm-dd) at `now` in `timeZone`. */
function dateInZone(now, timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * True when this job should be closed on `today` (yyyy-mm-dd in Nairobi):
 * it is open to candidates and its closing date is before today, so the
 * closing day itself has fully passed. A missing or malformed closing date
 * means no deadline, never "closed".
 */
function shouldAutoClose(job, today) {
  return (
    !!job &&
    CLOSABLE_STATUSES.includes(job.status) &&
    typeof job.closingDate === 'string' &&
    DATE_ONLY.test(job.closingDate) &&
    job.closingDate < today
  );
}

/** Ids of the jobs to close at `now`. `jobs` are `{ id, ...data }`. */
function selectJobsToClose(jobs, now, timeZone = TIME_ZONE) {
  const today = dateInZone(now, timeZone);
  return jobs.filter((job) => shouldAutoClose(job, today)).map((job) => job.id);
}

/**
 * Close every expired job. Each job is re-read and re-checked inside its own
 * transaction, so one re-opened (or edited) after the query is left alone,
 * and its audit entry is written in the same transaction as the status.
 * A failure on one job does not stop the others; the run then throws, so it
 * shows as failed in the function logs, after doing all it could.
 */
async function closeExpiredJobs(db, now = new Date(), timeZone = TIME_ZONE) {
  const today = dateInZone(now, timeZone);
  const snap = await db.collection('Jobs').where('status', 'in', CLOSABLE_STATUSES).get();
  const expired = snap.docs.filter((d) => shouldAutoClose(d.data(), today));
  const closed = [];
  const failed = [];
  for (const d of expired) {
    try {
      const didClose = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(d.ref);
        const data = fresh.exists ? fresh.data() : null;
        if (!shouldAutoClose(data, today)) return false;
        tx.update(d.ref, { status: 'Closed', updatedAt: now });
        tx.create(db.collection('AuditLog').doc(), {
          actorId: SYSTEM_ACTOR.id,
          actorName: SYSTEM_ACTOR.name,
          action: 'update',
          entity: 'Job',
          entityId: d.id,
          detail: `Auto-closed: closing date ${data.closingDate} has passed (was ${data.status})`,
          at: now,
        });
        return true;
      });
      if (didClose) closed.push(d.id);
    } catch (err) {
      failed.push({ id: d.id, message: err && err.message ? err.message : String(err) });
      console.error(`closeExpiredJobs: could not close ${d.id}`, err);
    }
  }
  console.log(JSON.stringify({ closeExpiredJobs: { today, considered: snap.size, closed, failed } }));
  if (failed.length) {
    throw new Error(`closeExpiredJobs: ${failed.length} of ${expired.length} expired job(s) could not be closed: ${failed.map((f) => f.id).join(', ')}`);
  }
  return { today, closed, failed };
}

// 00:15 every day in Nairobi: the first run after each closing day ends.
const closeExpiredJobsDaily = onSchedule(
  { schedule: '15 0 * * *', timeZone: TIME_ZONE },
  async () => {
    const { getFirestore } = require('firebase-admin/firestore');
    await closeExpiredJobs(getFirestore(), new Date());
  }
);

module.exports = {
  TIME_ZONE,
  CLOSABLE_STATUSES,
  SYSTEM_ACTOR,
  dateInZone,
  shouldAutoClose,
  selectJobsToClose,
  closeExpiredJobs,
  closeExpiredJobsDaily,
};
