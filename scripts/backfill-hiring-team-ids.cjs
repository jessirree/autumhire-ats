// One-off backfill for Wave I batch I5 stage B (SEC-3): gives every Job a
// `hiringTeamIds` array.
//
// firestore.rules decides which hiring managers may read and act on a job's
// candidates with inScope(): the HM's uid must be in Jobs/{id}.hiringTeamIds.
// Since I5 the app writes that field on every job save (the hiring team's
// ids plus the linked requisition's hiring manager). Jobs saved before I5
// do not have it, so until this script runs the new rules put no HM in scope
// for them: their HMs would lose Shortlisting, ratings and comments there.
//
// Per job, the ids are the union of:
//   - the job's existing hiringTeamIds, if any (never removes anyone);
//   - every hiringTeam entry's id;
//   - the hiring manager of the linked requisition: the requisition named
//     by job.requisitionId, and any requisition whose jobId is this job
//     (markRequisitionPublished writes that link). Its hiringManagerId, or
//     for a requisition from before hiringManagerId existed, its creator
//     (only HMs raised requisitions then; the same legacy reading as the
//     rules' requisitionHmIsMe() and the app's toRequisition()).
//   - I6 follow-up F3: every current panel member of the job's interviews
//     (panelIds, or panel[].id on interviews from before I3; cancelled
//     interviews excluded) and every named offer approver (approverId) for
//     the job, who is a hiring manager (Users role). This is what I6.0's
//     ensureOnHiringTeam does live for panels and approvals made since, so
//     those made before I6 get the same access. Like ensureOnHiringTeam,
//     someone not yet in hiringTeam also gets a team entry (name, email,
//     role 'hiring-manager'); others (recruiters, admins, unknown users) are
//     listed and skipped.
// The app's own save path (jobService.ts updateJob) keeps every stored id
// and team member (I6 follow-up F1), so editing a job later keeps what this
// script adds.
// A job is written only if that union adds something. Only hiringTeamIds
// (and, for panel members and approvers, hiringTeam) is written (not
// updatedAt). Each write is a transaction on a fresh read. It never removes
// anyone.
//
// DRY RUN BY DEFAULT: it reads, prints what it would do, and writes nothing.
// It writes only with --apply.
//
// Usage:
//   node scripts/backfill-hiring-team-ids.cjs path/to/serviceAccountKey.json
//   node scripts/backfill-hiring-team-ids.cjs path/to/serviceAccountKey.json --apply
//
// Against the emulator, set FIRESTORE_EMULATOR_HOST (e.g. 127.0.0.1:8080)
// first; the Admin SDK then talks to the emulator for the key's project_id.
//
// Deploy order (docs/STATUS.md): the I5 frontend first (it writes the field
// and reads it tolerantly), then this script (dry run, read it, --apply),
// then the I5 Firestore rules. Safe to re-run: a complete job is skipped.

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const path = require('path');

const keyPath = process.argv[2];
const apply = process.argv.includes('--apply');

if (!keyPath || keyPath.startsWith('--')) {
  console.error('Usage: node scripts/backfill-hiring-team-ids.cjs <serviceAccountKey.json> [--apply]');
  process.exit(1);
}

const serviceAccount = require(path.resolve(keyPath));
initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
const db = getFirestore();

const isId = (x) => typeof x === 'string' && x.length > 0;

/** The requisition's hiring manager, or null (with the reason, for the report). */
function requisitionHm(req) {
  if (!req) return { id: null, how: 'missing' };
  if (isId(req.hiringManagerId)) return { id: req.hiringManagerId, how: 'hiringManagerId' };
  if (isId(req.createdById)) return { id: req.createdById, how: 'legacy creator' };
  return { id: null, how: 'no hiring manager on the requisition' };
}

/**
 * What the job's hiringTeamIds (and hiringTeam) should be. Pure over its
 * inputs so the dry run and --apply (on a fresh read inside the
 * transaction) decide the same. `joiners` are the job's panel members and
 * offer approvers ({ uid, via }); `users` maps uid -> Users data.
 */
function plan(job, linkedRequisitions, joiners = [], users = new Map()) {
  const existing = Array.isArray(job.hiringTeamIds) ? job.hiringTeamIds.filter(isId) : [];
  const team = Array.isArray(job.hiringTeam) ? job.hiringTeam : [];
  const teamIds = team.map((m) => m && m.id).filter(isId);
  const teamWithoutId = team.length - teamIds.length;
  const hms = linkedRequisitions.map((r) => ({ reqId: r.id, ...requisitionHm(r.data) }));
  const hmIds = hms.map((h) => h.id).filter(isId);
  // F3: panel members and approvers, hiring managers only.
  const viaByUid = new Map();
  for (const j of joiners) {
    if (!isId(j.uid)) continue;
    if (!viaByUid.has(j.uid)) viaByUid.set(j.uid, []);
    if (!viaByUid.get(j.uid).includes(j.via)) viaByUid.get(j.uid).push(j.via);
  }
  const joinerHms = [];
  const joinersSkipped = [];
  for (const [uid, via] of viaByUid) {
    const u = users.get(uid);
    if (u && u.role === 'hiring-manager') joinerHms.push({ uid, via });
    else joinersSkipped.push({ uid, via, role: u ? u.role || 'no role' : 'no Users doc' });
  }
  const newTeamEntries = joinerHms
    .filter((j) => !teamIds.includes(j.uid))
    .map((j) => {
      const u = users.get(j.uid) || {};
      return { id: j.uid, name: u.name || u.email || j.uid, email: u.email || '', role: 'hiring-manager' };
    });
  const desired = [...new Set([...existing, ...teamIds, ...hmIds, ...joinerHms.map((j) => j.uid)])];
  const added = desired.filter((id) => !existing.includes(id));
  return {
    hadField: Array.isArray(job.hiringTeamIds),
    desired,
    added,
    teamWithoutId,
    hms,
    joinerHms,
    joinersSkipped,
    newTeamEntries,
    // Written when something is added, or when the field is missing (an
    // empty list is still written, so "no HM in scope" is explicit).
    write: added.length > 0 || newTeamEntries.length > 0 || !Array.isArray(job.hiringTeamIds),
  };
}

(async () => {
  console.log(`Project: ${serviceAccount.project_id}${process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : ''}`);
  console.log(`Mode:    ${apply ? 'APPLY (writes)' : 'DRY RUN (no writes; pass --apply to write)'}\n`);

  const [jobsSnap, reqSnap, interviewSnap, offerSnap, usersSnap] = await Promise.all([
    db.collection('Jobs').get(),
    db.collection('Requisitions').get(),
    db.collection('Interviews').get(),
    db.collection('Offers').get(),
    db.collection('Users').get(),
  ]);
  const users = new Map(usersSnap.docs.map((d) => [d.id, d.data()]));
  // F3: panel members and offer approvers, per job.
  const joinersByJob = new Map();
  const addJoiner = (jobId, uid, via) => {
    if (!isId(jobId) || !isId(uid)) return;
    if (!joinersByJob.has(jobId)) joinersByJob.set(jobId, []);
    joinersByJob.get(jobId).push({ uid, via });
  };
  let cancelledInterviews = 0;
  for (const d of interviewSnap.docs) {
    const iv = d.data();
    if (iv.status === 'cancelled') { cancelledInterviews++; continue; }
    const panelIds = Array.isArray(iv.panelIds) ? iv.panelIds : (Array.isArray(iv.panel) ? iv.panel.map((p) => p && p.id) : []);
    for (const uid of panelIds) addJoiner(iv.jobId, uid, `panel ${d.id}`);
  }
  for (const d of offerSnap.docs) {
    const o = d.data();
    addJoiner(o.jobId, o.approverId, `approver ${d.id}`);
  }
  const reqById = new Map(reqSnap.docs.map((d) => [d.id, d.data()]));
  const reqsByJobId = new Map();
  for (const d of reqSnap.docs) {
    const jobId = d.data().jobId;
    if (!isId(jobId)) continue;
    if (!reqsByJobId.has(jobId)) reqsByJobId.set(jobId, []);
    reqsByJobId.get(jobId).push({ id: d.id, data: d.data() });
  }
  const linkedFor = (jobId, job, byId) => {
    const out = [...(reqsByJobId.get(jobId) || [])];
    if (isId(job.requisitionId) && !out.some((r) => r.id === job.requisitionId)) {
      out.push({ id: job.requisitionId, data: byId.get(job.requisitionId) || null });
    }
    return out;
  };

  const totals = {
    scanned: jobsSnap.size,
    complete: [],
    toWrite: [],
    emptyScope: [],
    missingRequisition: [],
    requisitionWithoutHm: [],
    legacyCreator: [],
    teamWithoutId: [],
    joinersToAdd: [],
    joinersSkipped: [],
    written: [],
    failed: [],
  };

  for (const d of jobsSnap.docs) {
    const job = d.data();
    const joiners = joinersByJob.get(d.id) || [];
    const p = plan(job, linkedFor(d.id, job, reqById), joiners, users);
    for (const j of p.joinerHms) {
      if (!(Array.isArray(job.hiringTeamIds) && job.hiringTeamIds.includes(j.uid)) || p.newTeamEntries.some((e) => e.id === j.uid)) {
        totals.joinersToAdd.push(`${d.id}: ${j.uid} (${j.via.join(', ')})`);
      }
    }
    for (const j of p.joinersSkipped) totals.joinersSkipped.push(`${d.id}: ${j.uid} (${j.role}; ${j.via.join(', ')})`);
    for (const h of p.hms) {
      if (h.how === 'missing') totals.missingRequisition.push(`${d.id} -> ${h.reqId}`);
      if (h.how === 'no hiring manager on the requisition') totals.requisitionWithoutHm.push(`${d.id} -> ${h.reqId}`);
      if (h.how === 'legacy creator') totals.legacyCreator.push(`${d.id} -> ${h.reqId} (creator ${h.id})`);
    }
    if (p.teamWithoutId) totals.teamWithoutId.push(`${d.id} (${p.teamWithoutId} entr${p.teamWithoutId === 1 ? 'y' : 'ies'})`);
    if (p.desired.length === 0) totals.emptyScope.push(d.id);
    if (!p.write) {
      totals.complete.push(d.id);
      continue;
    }
    const teamNote = p.newTeamEntries.length ? ` + team [${p.newTeamEntries.map((e) => e.id).join(', ')}]` : '';
    totals.toWrite.push(`${d.id}: ${p.hadField ? 'add' : 'set'} [${p.added.join(', ')}] -> [${p.desired.join(', ')}]${teamNote}`);
    if (!apply) continue;

    try {
      await db.runTransaction(async (tx) => {
        const fresh = await tx.get(d.ref);
        if (!fresh.exists) return;
        const freshJob = fresh.data();
        const linked = linkedFor(d.id, freshJob, reqById);
        const fp = plan(freshJob, linked, joiners, users);
        if (!fp.write) return;
        const team = Array.isArray(freshJob.hiringTeam) ? freshJob.hiringTeam : [];
        tx.update(d.ref, {
          hiringTeamIds: fp.desired,
          ...(fp.newTeamEntries.length ? { hiringTeam: [...team, ...fp.newTeamEntries] } : {}),
        });
      });
      totals.written.push(d.id);
    } catch (err) {
      totals.failed.push(`${d.id}: ${err && err.message ? err.message : err}`);
    }
  }

  const list = (ids) => (ids.length ? `\n    ${ids.join('\n    ')}` : '');
  console.log(`Jobs scanned:                               ${totals.scanned}`);
  console.log(`Already complete (skipped):                 ${totals.complete.length}`);
  console.log(`To write:                                   ${totals.toWrite.length}${list(totals.toWrite)}`);
  console.log(`  of which no one in scope (empty list):    ${totals.emptyScope.length}${list(totals.emptyScope)}`);
  console.log(`Requisition HM from the legacy creator:     ${totals.legacyCreator.length}${list(totals.legacyCreator)}`);
  console.log(`Linked requisition not found:               ${totals.missingRequisition.length}${list(totals.missingRequisition)}`);
  console.log(`Linked requisition with no hiring manager:  ${totals.requisitionWithoutHm.length}${list(totals.requisitionWithoutHm)}`);
  console.log(`Hiring team entries without an id (skipped): ${totals.teamWithoutId.length}${list(totals.teamWithoutId)}`);
  console.log(`Panel members / approvers to add (HMs):     ${totals.joinersToAdd.length}${list(totals.joinersToAdd)}`);
  console.log(`Panel members / approvers not HMs (skipped): ${totals.joinersSkipped.length}${list(totals.joinersSkipped)}`);
  console.log(`Cancelled interviews (panels not added):    ${cancelledInterviews}`);
  if (apply) {
    console.log(`\nWritten:                                    ${totals.written.length}${list(totals.written)}`);
    console.log(`Failed:                                     ${totals.failed.length}${list(totals.failed)}`);
    if (totals.failed.length) process.exitCode = 1;
  } else {
    console.log('\nDry run: nothing was written.');
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
