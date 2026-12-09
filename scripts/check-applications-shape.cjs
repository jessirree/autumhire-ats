// READ-ONLY. This script never writes, updates or deletes anything. It only
// calls .get() on the Applications collection and prints counts.
//
// Wave I batch I3.5, for C17 ("shortlisted candidates missing from the
// scheduling list"). I2 found that the scheduler used to drop applications
// with no `appliedAt` (fixed in code), but nothing in the app creates that
// shape, so whether production has it is unproven. This reports, across all
// Applications:
//   - documents with no appliedAt field (or a null one);
//   - documents whose status is not one of the ApplicationStatus values in
//     src/services/applicationService.ts;
//   - of those, the ones that are a valid status in the wrong case or with
//     stray whitespace (e.g. "Shortlisted", "shortlisted ");
// with up to 10 example document ids each, plus a count per status value.
//
// Usage:
//   node scripts/check-applications-shape.cjs path/to/serviceAccountKey.json
//
// Against the emulator, set FIRESTORE_EMULATOR_HOST first.

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const path = require('path');

// Keep in step with ApplicationStatus in src/services/applicationService.ts.
const APPLICATION_STATUSES = [
  'applied',
  'longlisted',
  'shortlisted',
  'interview',
  'offer',
  'hired',
  'regretted',
  'rejected',
  'withdrawn',
];
const EXAMPLES = 10;
const PAGE = 500;

const keyPath = process.argv[2];
if (!keyPath || keyPath.startsWith('--')) {
  console.error('Usage: node scripts/check-applications-shape.cjs <serviceAccountKey.json>');
  process.exit(1);
}

const serviceAccount = require(path.resolve(keyPath));
initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
const db = getFirestore();

/** One finding: a count and the first few ids. */
function bucket() {
  return { count: 0, examples: [] };
}
function add(b, id, note) {
  b.count += 1;
  if (b.examples.length < EXAMPLES) b.examples.push(note ? `${id} (${note})` : id);
}

/** Classify one application's shape. */
function classify(data) {
  const status = data.status;
  const noAppliedAt = data.appliedAt === undefined || data.appliedAt === null;
  let statusProblem = null;
  if (typeof status !== 'string') statusProblem = 'not-a-string';
  else if (!APPLICATION_STATUSES.includes(status)) {
    statusProblem = APPLICATION_STATUSES.includes(status.trim().toLowerCase()) ? 'odd-casing' : 'unknown';
  }
  return { noAppliedAt, statusProblem };
}

(async () => {
  console.log(`Project: ${serviceAccount.project_id}${process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : ''}`);
  console.log('Read-only: nothing is written.\n');

  const noAppliedAt = bucket();
  const noAppliedAtShortlisted = bucket();
  const outsideUnion = bucket();
  const oddCasing = bucket();
  const perStatus = new Map();
  let scanned = 0;

  // Paged by document id so a large collection is not read in one response.
  let last = null;
  for (;;) {
    let q = db.collection('Applications').orderBy('__name__').limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const d of snap.docs) {
      scanned += 1;
      const data = d.data();
      const key = JSON.stringify(data.status === undefined ? '(missing)' : data.status);
      perStatus.set(key, (perStatus.get(key) || 0) + 1);
      const c = classify(data);
      if (c.noAppliedAt) {
        add(noAppliedAt, d.id, `status ${key}`);
        if (typeof data.status === 'string' && data.status.trim().toLowerCase() === 'shortlisted') add(noAppliedAtShortlisted, d.id);
      }
      if (c.statusProblem) {
        add(outsideUnion, d.id, `status ${key}`);
        if (c.statusProblem === 'odd-casing') add(oddCasing, d.id, `status ${key}`);
      }
    }
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < PAGE) break;
  }

  const show = (label, b) => {
    console.log(`${label.padEnd(52)} ${b.count}`);
    for (const e of b.examples) console.log(`    ${e}`);
    if (b.count > b.examples.length) console.log(`    … and ${b.count - b.examples.length} more`);
  };
  console.log(`Applications scanned:                                ${scanned}`);
  show('No appliedAt:', noAppliedAt);
  show('  of which shortlisted (any casing):', noAppliedAtShortlisted);
  show('Status outside the ApplicationStatus union:', outsideUnion);
  show('  of which a valid status in odd casing/whitespace:', oddCasing);
  console.log('\nCount per stored status value:');
  for (const [k, n] of [...perStatus.entries()].sort((a, b) => b[1] - a[1])) console.log(`    ${k.padEnd(20)} ${n}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
