// One-off migration for Wave I batch I3.0: moves the staff-only fields off
// every Interview document, where a candidate can read them.
//
// Before I3 the parent Interviews/{id} document carried `questions`, `notes`,
// `result` and (before G6) a `scores` array. firestore.rules lets a candidate
// read their own Interview document so their dashboard can show the schedule,
// which meant they could also fetch those fields over the API. Since I3 the
// app writes them elsewhere:
//   questions, notes, result -> Interviews/{id}/staff/details (staff-only)
//   scores array             -> Interviews/{id}/scores/{panelistId} (staff-only, G6)
// and reads the parent's old fields only as a fallback. This script moves the
// old copies and then deletes them from the parent.
//
// Per interview, in one transaction (so a panelist saving a score at the same
// moment cannot be overwritten):
//   - questions/notes/result: copied into staff/details only where
//     staff/details does not already have that field (staff/details is what
//     the app reads first, so it is the newer value);
//   - each legacy scores entry: copied to scores/{panelistId} only where no
//     document exists for that panelist (the subcollection copy is newer:
//     the app's read path already prefers it);
//   - a legacy entry with no panelistId cannot be keyed by its author, so it
//     is copied to scores/legacy-unkeyed-<n> (panelistId set to that id; it
//     shows as a former panel member's score and still counts once);
//   - then questions, notes, result and scores are deleted from the parent,
//     so nothing staff-only is left where the candidate can read it.
//   - panelIds is added from panel where it is missing (I3.1): an interview
//     without it lets any staff member score; with it, only its panel can.
//     Skipped, and reported, if a panel entry has no usable id.
//
// DRY RUN BY DEFAULT: it reads, prints counts and ids, and writes nothing.
// It writes only with --apply.
//
// Usage:
//   node scripts/migrate-interview-staff-fields.cjs path/to/serviceAccountKey.json
//   node scripts/migrate-interview-staff-fields.cjs path/to/serviceAccountKey.json --apply
//
// Against the emulator, set FIRESTORE_EMULATOR_HOST (e.g. 127.0.0.1:8080)
// first; the Admin SDK then talks to the emulator for the key's project_id.
//
// Deploy order (all three, in this order, close together):
//   1. firebase deploy --only firestore:rules
//   2. push the I3 frontend (Vercel) and wait until it is live
//   3. this script: dry run, read the output, then --apply
// Rules before frontend: the I3 frontend writes Interviews/{id}/staff/details,
// which the pre-I3 rules do not allow, so with the frontend first every
// interview scheduled or completed fails with permission-denied. The other
// way round has a smaller gap: the I3 rules refuse what a pre-I3 browser tab
// writes (questions/result/notes on the parent, no panelIds), so scheduling
// and completing interviews fail from old tabs until they reload the new
// frontend. That fails loudly and exposes nothing; keep the gap short.
// The migration goes last: the I3 frontend reads staff/details first and
// falls back to the parent, so it works before, during and after it; the
// pre-I3 frontend reads the parent only, so it must be gone first.
// Safe to re-run: a migrated interview has nothing left to move.

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const path = require('path');

const STAFF_FIELDS = ['questions', 'notes', 'result'];

const keyPath = process.argv[2];
const apply = process.argv.includes('--apply');

if (!keyPath || keyPath.startsWith('--')) {
  console.error('Usage: node scripts/migrate-interview-staff-fields.cjs <serviceAccountKey.json> [--apply]');
  process.exit(1);
}

const serviceAccount = require(path.resolve(keyPath));
initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
const db = getFirestore();

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * Work out, from the current documents, what migrating one interview means.
 * Pure over its inputs so the dry run and --apply (inside the transaction,
 * on fresh reads) use the same decision.
 */
function plan(parent, details, existingScoreIds) {
  const staffOnParent = STAFF_FIELDS.filter((f) => has(parent, f));
  const toDetails = {};
  for (const f of staffOnParent) {
    if (!details || !has(details, f)) toDetails[f] = parent[f];
  }

  const hasScoresField = has(parent, 'scores');
  const legacy = Array.isArray(parent.scores) ? parent.scores : [];
  const toCopy = [];
  const covered = [];
  const unkeyed = [];
  for (const entry of legacy) {
    const id = entry && typeof entry.panelistId === 'string' && entry.panelistId ? entry.panelistId : null;
    if (!id) {
      const key = `legacy-unkeyed-${unkeyed.length}`;
      unkeyed.push({ ...(entry && typeof entry === 'object' ? entry : { value: entry }), panelistId: key });
    } else if (existingScoreIds.has(id) || toCopy.some((e) => e.panelistId === id)) covered.push(entry);
    else toCopy.push(entry);
  }
  // A scores field that is not an array is junk either way: delete it.
  const deleteScores = hasScoresField;

  const panel = Array.isArray(parent.panel) ? parent.panel : null;
  const needsPanelIds = !has(parent, 'panelIds');
  const panelIdsUsable = !!panel && panel.every((m) => m && typeof m.id === 'string' && m.id);
  const panelIds = needsPanelIds && panelIdsUsable ? panel.map((m) => m.id) : null;
  return {
    staffOnParent,
    toDetails,
    hasScoresField,
    legacyCount: legacy.length,
    toCopy: [...toCopy, ...unkeyed.filter((u) => !existingScoreIds.has(u.panelistId))],
    covered,
    unkeyed,
    deleteScores,
    panelIds,
    panelIdsUnusable: needsPanelIds && !panelIdsUsable,
    touches: staffOnParent.length > 0 || deleteScores || panelIds !== null,
  };
}

async function readState(ref, scoreRefsFor, get) {
  const parentSnap = await get(ref);
  if (!parentSnap.exists) return null;
  const parent = parentSnap.data();
  const detailsSnap = await get(ref.collection('staff').doc('details'));
  const legacy = Array.isArray(parent.scores) ? parent.scores : [];
  const ids = [...new Set(legacy.map((e) => e && e.panelistId).filter((x) => typeof x === 'string' && x))];
  // The ids plan() gives unkeyed entries, so a re-run cannot copy them twice.
  legacy.filter((e) => !(e && typeof e.panelistId === 'string' && e.panelistId)).forEach((_, i) => ids.push(`legacy-unkeyed-${i}`));
  const existing = new Set();
  for (const id of ids) {
    const s = await get(scoreRefsFor(ref, id));
    if (s.exists) existing.add(id);
  }
  return { parent, details: detailsSnap.exists ? detailsSnap.data() : null, existing };
}

const scoreRef = (ref, panelistId) => ref.collection('scores').doc(panelistId);

(async () => {
  console.log(`Project: ${serviceAccount.project_id}${process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : ''}`);
  console.log(`Mode:    ${apply ? 'APPLY (writes)' : 'DRY RUN (no writes; pass --apply to write)'}\n`);

  const snap = await db.collection('Interviews').get();
  const totals = {
    scanned: snap.size,
    withStaffFields: [],
    fieldsToDetails: 0,
    withLegacyScores: [],
    legacyEntries: 0,
    scoresToCopy: 0,
    scoresAlreadyCovered: 0,
    unkeyed: [],
    panelIdsAdded: [],
    panelIdsUnusable: [],
    migrated: [],
    failed: [],
  };

  for (const d of snap.docs) {
    const state = await readState(d.ref, scoreRef, (r) => r.get());
    if (!state) continue;
    const p = plan(state.parent, state.details, state.existing);
    if (p.staffOnParent.length) {
      totals.withStaffFields.push(d.id);
      totals.fieldsToDetails += Object.keys(p.toDetails).length;
    }
    if (p.hasScoresField) {
      totals.withLegacyScores.push(d.id);
      totals.legacyEntries += p.legacyCount;
      totals.scoresToCopy += p.toCopy.length;
      totals.scoresAlreadyCovered += p.covered.length;
    }
    if (p.unkeyed.length) totals.unkeyed.push(`${d.id} (${p.unkeyed.length} entr${p.unkeyed.length === 1 ? 'y' : 'ies'} without panelistId)`);
    if (p.panelIds) totals.panelIdsAdded.push(d.id);
    if (p.panelIdsUnusable) totals.panelIdsUnusable.push(d.id);
    if (!apply || !p.touches) continue;

    try {
      await db.runTransaction(async (tx) => {
        // Fresh reads inside the transaction: the plan above may be stale.
        const fresh = await readState(d.ref, scoreRef, (r) => tx.get(r));
        if (!fresh) return;
        const fp = plan(fresh.parent, fresh.details, fresh.existing);
        if (Object.keys(fp.toDetails).length) {
          tx.set(d.ref.collection('staff').doc('details'), { ...fp.toDetails, migratedAt: FieldValue.serverTimestamp() }, { merge: true });
        }
        for (const entry of fp.toCopy) {
          tx.create(scoreRef(d.ref, entry.panelistId), { ...entry, migratedFromParentArray: true });
        }
        const removal = {}; // field changes on the parent: deletions, plus panelIds
        for (const f of fp.staffOnParent) removal[f] = FieldValue.delete();
        if (fp.deleteScores) removal.scores = FieldValue.delete();
        if (fp.panelIds) removal.panelIds = fp.panelIds;
        if (Object.keys(removal).length) tx.update(d.ref, removal);
      });
      totals.migrated.push(d.id);
    } catch (err) {
      totals.failed.push(`${d.id}: ${err && err.message ? err.message : err}`);
    }
  }

  const list = (ids) => (ids.length ? `\n    ${ids.join('\n    ')}` : '');
  console.log(`Interviews scanned:                         ${totals.scanned}`);
  console.log(`With questions/notes/result on the parent:  ${totals.withStaffFields.length}${list(totals.withStaffFields)}`);
  console.log(`  fields to copy into staff/details:        ${totals.fieldsToDetails} (the rest are already there and are only deleted from the parent)`);
  console.log(`With a legacy scores field on the parent:   ${totals.withLegacyScores.length}${list(totals.withLegacyScores)}`);
  console.log(`  legacy score entries:                     ${totals.legacyEntries}`);
  console.log(`  to copy into scores/{panelistId}:         ${totals.scoresToCopy}`);
  console.log(`  already in the subcollection (kept):      ${totals.scoresAlreadyCovered}`);
  console.log(`  of which with no panelistId (copied to legacy-unkeyed-<n>): ${totals.unkeyed.length} interview(s)${list(totals.unkeyed)}`);
  console.log(`Without panelIds, to add from panel:        ${totals.panelIdsAdded.length}${list(totals.panelIdsAdded)}`);
  console.log(`  left without (a panel entry has no id):   ${totals.panelIdsUnusable.length}${list(totals.panelIdsUnusable)}`);
  if (apply) {
    console.log(`\nMigrated:                                   ${totals.migrated.length}${list(totals.migrated)}`);
    console.log(`Failed:                                     ${totals.failed.length}${list(totals.failed)}`);
    if (totals.failed.length) process.exitCode = 1;
  } else {
    console.log('\nDry run: nothing was written.');
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
