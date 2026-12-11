// SEC-3 (Wave I, batch I5 stage B): one allow and one deny test per cell of
// docs/sec-3-permission-matrix.md §3, named by cell id. Runs with the
// Firestore rules suite (pnpm test:rules), in its own emulator project so the
// two files' beforeEach clears never touch each other's data.
import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  setDoc,
  getDoc,
  getDocs,
  collection,
  query,
  where,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
  arrayUnion,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

const ADMIN = 'sec3-admin';
const REC = 'sec3-recruiter';
const HM = 'sec3-hm'; // on JOB_IN's hiring team
const HM2 = 'sec3-hm2'; // on JOB_OUT's hiring team only
const CAND = 'sec3-cand';
const CAND2 = 'sec3-cand2';

const JOB_IN = 'JOB-SEC3-IN';
const JOB_OUT = 'JOB-SEC3-OUT';
const JOB_LEGACY = 'JOB-SEC3-LEGACY'; // no hiringTeamIds yet (pre-backfill)

const APP_IN = 'APP-SEC3-IN'; // JOB_IN, longlisted
const APP_SL = 'APP-SEC3-SL'; // JOB_IN, shortlisted
const APP_OUT = 'APP-SEC3-OUT'; // JOB_OUT, longlisted
const APP_LEGACY = 'APP-SEC3-LEGACY'; // JOB_LEGACY, longlisted

const IV = 'IV-SEC3'; // JOB_IN, panel [HM], scheduled

const as = (uid: string): Firestore => testEnv.authenticatedContext(uid).firestore() as unknown as Firestore;

async function seed(write: (db: Firestore) => Promise<void>) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await write(ctx.firestore() as unknown as Firestore);
  });
}

function application(jobId: string, candidateId: string, status: string) {
  return {
    jobId,
    candidateId,
    candidateName: 'Candidate',
    jobTitle: 'Analyst',
    status,
    statusHistory: [],
    prescreenScore: 10,
    answers: [{ question: 'Q', answer: 'A', score: 5 }],
    consentGiven: true,
  };
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-sec3',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'Users', ADMIN), { role: 'admin', name: 'Admin' });
    await setDoc(doc(db, 'Users', REC), { role: 'recruiter', name: 'Recruiter' });
    await setDoc(doc(db, 'Users', HM), { role: 'hiring-manager', name: 'HM' });
    await setDoc(doc(db, 'Users', HM2), { role: 'hiring-manager', name: 'HM Two' });
    await setDoc(doc(db, 'Users', CAND), { role: 'candidate', name: 'Cand' });
    await setDoc(doc(db, 'Users', CAND2), { role: 'candidate', name: 'Cand Two' });

    await setDoc(doc(db, 'Jobs', JOB_IN), { title: 'In', status: 'Active', hiringTeamIds: [HM, REC], allowOtherDocuments: true });
    await setDoc(doc(db, 'Jobs', JOB_OUT), { title: 'Out', status: 'Active', hiringTeamIds: [HM2] });
    await setDoc(doc(db, 'Jobs', JOB_LEGACY), { title: 'Legacy', status: 'Active', hiringTeam: [{ id: HM, role: 'hiring-manager' }] });

    await setDoc(doc(db, 'Applications', APP_IN), application(JOB_IN, CAND, 'longlisted'));
    await setDoc(doc(db, 'Applications', APP_SL), application(JOB_IN, CAND2, 'shortlisted'));
    await setDoc(doc(db, 'Applications', APP_OUT), application(JOB_OUT, CAND, 'longlisted'));
    await setDoc(doc(db, 'Applications', APP_LEGACY), application(JOB_LEGACY, CAND, 'longlisted'));

    await setDoc(doc(db, 'Interviews', IV), {
      jobId: JOB_IN,
      applicationId: APP_IN,
      candidateId: CAND,
      status: 'scheduled',
      scheduledAt: '2027-01-10T10:00',
      panel: [{ id: HM, name: 'HM' }],
      panelIds: [HM],
      candidateResponse: 'pending',
    });
    await setDoc(doc(db, 'Interviews', IV, 'staff', 'details'), { questions: ['Why us?'] });
  });
});

// ── Users ────────────────────────────────────────────────────────────
// M2 and M3 are in tests/firestore-rules.test.ts (the self-reactivation fix,
// committed on its own). M1:
describe('SEC-3 M1: create own account', () => {
  it('M1 allow: a new user creates their own candidate account', async () => {
    await assertSucceeds(setDoc(doc(as('sec3-new'), 'Users', 'sec3-new'), { role: 'candidate', name: 'New' }));
  });
  it('M1 deny: a new user may not create their own account as recruiter', async () => {
    await assertFails(setDoc(doc(as('sec3-new'), 'Users', 'sec3-new'), { role: 'recruiter', name: 'New' }));
  });
});

// ── Requisitions ─────────────────────────────────────────────────────
const REQ = 'REQ-SEC3-1';
function req(status: string, extra: Record<string, unknown> = {}) {
  return {
    positionTitle: 'Analyst',
    grade: '5',
    priority: 'normal',
    vacancies: 1,
    status,
    hiringManagerId: HM,
    hiringManagerName: 'HM',
    createdById: HM,
    history: [],
    ...extra,
  };
}
async function seedReq(status: string, extra: Record<string, unknown> = {}) {
  await seed((db) => setDoc(doc(db, 'Requisitions', REQ), req(status, extra)));
}
const hist = (h: string) => ({ history: arrayUnion(h), updatedAt: serverTimestamp() });

describe('SEC-3 M4: create a requisition', () => {
  it('M4 allow: a recruiter raises one for a named HM, to pending-confirmation', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'Requisitions', REQ), req('pending-confirmation', { createdById: REC })));
  });
  it('M4 deny: a recruiter may not raise one straight to with-recruiter, for a non-HM, or in someone else\'s name', async () => {
    await assertFails(setDoc(doc(as(REC), 'Requisitions', REQ), req('with-recruiter', { createdById: REC })));
    await assertFails(setDoc(doc(as(REC), 'Requisitions', REQ), req('pending-confirmation', { createdById: REC, hiringManagerId: REC })));
    await assertFails(setDoc(doc(as(REC), 'Requisitions', REQ), req('pending-confirmation', { createdById: HM })));
    await assertFails(setDoc(doc(as(REC), 'Requisitions', REQ), req('approved', { createdById: REC })));
  });
  it('M4 allow: an HM raises their own, to the recruiter', async () => {
    await assertSucceeds(setDoc(doc(as(HM), 'Requisitions', REQ), req('with-recruiter')));
  });
  it('M4 deny: an HM may not raise one for another HM or in a later status; a candidate may not raise one', async () => {
    await assertFails(setDoc(doc(as(HM), 'Requisitions', REQ), req('with-recruiter', { hiringManagerId: HM2 })));
    await assertFails(setDoc(doc(as(HM), 'Requisitions', REQ), req('pending-admin')));
    await assertFails(setDoc(doc(as(CAND), 'Requisitions', REQ), req('with-recruiter', { createdById: CAND, hiringManagerId: CAND })));
  });
});

describe('SEC-3 M5: edit requisition details', () => {
  it('M5 allow: a recruiter edits the grade while it is with the recruiter', async () => {
    await seedReq('with-recruiter');
    await assertSucceeds(updateDoc(doc(as(REC), 'Requisitions', REQ), { grade: '7', ...hist('edited') }));
  });
  it('M5 deny: not at another stage, not with a status change, and never by the HM', async () => {
    await seedReq('pending-confirmation');
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { grade: '7', ...hist('edited') }));
    await seedReq('with-recruiter');
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { grade: '7', status: 'approved', ...hist('edited') }));
    await assertFails(updateDoc(doc(as(HM), 'Requisitions', REQ), { grade: '7', ...hist('edited') }));
  });
});

describe('SEC-3 M6: send for confirmation', () => {
  it('M6 allow: the recruiter sends it to the HM', async () => {
    await seedReq('with-recruiter');
    await assertSucceeds(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'pending-confirmation', ...hist('sent') }));
  });
  it('M6 deny: the HM may not send it', async () => {
    await seedReq('with-recruiter');
    await assertFails(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'pending-confirmation', ...hist('sent') }));
  });
});

describe('SEC-3 M7: confirm', () => {
  it('M7 allow: the named HM confirms to admin approval, or to approved with the skip recorded', async () => {
    await seedReq('pending-confirmation');
    await assertSucceeds(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'pending-admin', ...hist('confirmed') }));
    await seedReq('pending-confirmation');
    await assertSucceeds(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'approved', skippedApproval: true, skipReason: 'Urgent', ...hist('confirmed') }));
  });
  it('M7 allow: a legacy requisition with no hiringManagerId is confirmed by the HM who created it', async () => {
    await seed(async (db) => {
      const { hiringManagerId: _omit, ...legacy } = req('pending-confirmation');
      void _omit;
      await setDoc(doc(db, 'Requisitions', REQ), legacy);
    });
    await assertSucceeds(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'pending-admin', ...hist('confirmed') }));
  });
  it('M7 allow: the admin may confirm', async () => {
    await seedReq('pending-confirmation');
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Requisitions', REQ), { status: 'pending-admin', ...hist('confirmed') }));
  });
  it('M7 deny: another HM, the recruiter, and approved without recording the skip', async () => {
    await seedReq('pending-confirmation');
    await assertFails(updateDoc(doc(as(HM2), 'Requisitions', REQ), { status: 'pending-admin', ...hist('confirmed') }));
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'pending-admin', ...hist('confirmed') }));
    await assertFails(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'approved', ...hist('confirmed') }));
  });
});

describe('SEC-3 M8: return to recruiter', () => {
  it('M8 allow: the named HM returns it while awaiting confirmation; the admin while awaiting approval', async () => {
    await seedReq('pending-confirmation');
    await assertSucceeds(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'with-recruiter', ...hist('returned') }));
    await seedReq('pending-admin');
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Requisitions', REQ), { status: 'with-recruiter', ...hist('returned') }));
  });
  it('M8 deny: the recruiter, another HM, and the admin before it reaches them', async () => {
    await seedReq('pending-confirmation');
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'with-recruiter', ...hist('returned') }));
    await assertFails(updateDoc(doc(as(HM2), 'Requisitions', REQ), { status: 'with-recruiter', ...hist('returned') }));
    await assertFails(updateDoc(doc(as(ADMIN), 'Requisitions', REQ), { status: 'with-recruiter', ...hist('returned') }));
  });
});

describe('SEC-3 M9: approve / reject', () => {
  it('M9 allow: the admin approves or rejects', async () => {
    await seedReq('pending-admin');
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Requisitions', REQ), { status: 'approved', adminComment: 'ok', ...hist('approved') }));
    await seedReq('pending-admin');
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Requisitions', REQ), { status: 'rejected', ...hist('rejected') }));
  });
  it('M9 deny: recruiters and HMs do not approve requisitions', async () => {
    await seedReq('pending-admin');
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'approved', ...hist('approved') }));
    await assertFails(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'approved', ...hist('approved') }));
  });
});

describe('SEC-3 M10: mark published', () => {
  it('M10 allow: the recruiter marks an approved requisition published', async () => {
    await seedReq('approved');
    await assertSucceeds(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'published', jobId: JOB_IN, ...hist('published') }));
  });
  it('M10 deny: the HM may not, and nobody publishes one that is not approved', async () => {
    await seedReq('approved');
    await assertFails(updateDoc(doc(as(HM), 'Requisitions', REQ), { status: 'published', jobId: JOB_IN, ...hist('published') }));
    await seedReq('pending-admin');
    await assertFails(updateDoc(doc(as(REC), 'Requisitions', REQ), { status: 'published', jobId: JOB_IN, ...hist('published') }));
  });
});

describe('SEC-3 M11: approvals subcollection removed', () => {
  it('M11 deny: nobody writes Requisitions/{id}/approvals, admin included', async () => {
    await seedReq('pending-admin');
    for (const uid of [ADMIN, REC, HM]) {
      await assertFails(setDoc(doc(as(uid), 'Requisitions', REQ, 'approvals', '1'), { approverId: uid }));
    }
  });
  it('M11 allow (control): the requisition itself is still readable by staff', async () => {
    await seedReq('pending-admin');
    await assertSucceeds(getDoc(doc(as(HM), 'Requisitions', REQ)));
  });
});

// ── Jobs ─────────────────────────────────────────────────────────────
describe('SEC-3 M12: jobs', () => {
  const NEW_JOB = 'JOB-SEC3-NEW';
  it('M12a allow: a recruiter creates a job (draft); M12c publishes it', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'Jobs', NEW_JOB), { title: 'New', status: 'Draft', hiringTeamIds: [HM] }));
    await assertSucceeds(updateDoc(doc(as(REC), 'Jobs', NEW_JOB), { status: 'Active' }));
  });
  it('M12a deny: an HM may not create a job', async () => {
    await assertFails(setDoc(doc(as(HM), 'Jobs', NEW_JOB), { title: 'New', status: 'Draft', hiringTeamIds: [HM] }));
  });
  it('M12b allow: a recruiter edits content; an admin too', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Jobs', JOB_IN), { title: 'Edited' }));
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Jobs', JOB_IN), { title: 'Edited again' }));
  });
  it('M12b/M12c deny: an HM may not edit or publish, even a job they are on', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Jobs', JOB_IN), { title: 'Edited' }));
    await assertFails(updateDoc(doc(as(HM), 'Jobs', JOB_IN), { status: 'Active' }));
    await assertFails(updateDoc(doc(as(HM), 'Jobs', JOB_IN), { hiringTeamIds: [HM, HM2] }));
  });
  it('M12d/M12e/M12f allow: a recruiter closes, cancels, re-opens, archives and auto-closes', async () => {
    const db = as(REC);
    await assertSucceeds(updateDoc(doc(db, 'Jobs', JOB_IN), { status: 'Closed', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(db, 'Jobs', JOB_IN), { status: 'Re-advertised', closingDate: '2027-02-01' }));
    await assertSucceeds(updateDoc(doc(db, 'Jobs', JOB_IN), { status: 'Cancelled' }));
    await assertSucceeds(updateDoc(doc(db, 'Jobs', JOB_IN), { archived: true }));
  });
  it('M12d/M12e/M12f deny: an HM may not close, cancel, archive or auto-close', async () => {
    const db = as(HM);
    await assertFails(updateDoc(doc(db, 'Jobs', JOB_IN), { status: 'Closed', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, 'Jobs', JOB_IN), { status: 'Cancelled' }));
    await assertFails(updateDoc(doc(db, 'Jobs', JOB_IN), { archived: true }));
  });
  it('M12g allow: an admin deletes a job', async () => {
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'Jobs', JOB_OUT)));
  });
  it('M12g deny: a recruiter or HM may not delete a job', async () => {
    await assertFails(deleteDoc(doc(as(REC), 'Jobs', JOB_OUT)));
    await assertFails(deleteDoc(doc(as(HM), 'Jobs', JOB_OUT)));
  });
});

// I6.0 (I5 audit P2-6): adding a panel member or naming an offer approver
// also puts that HM on the job's hiring team, in the same commit
// (jobService.ensureOnHiringTeam). The writes are the app's own shapes.
describe('SEC-3 M12h: panel member or offer approver joins the hiring team', () => {
  const member = { id: HM2, name: 'HM Two', email: '', role: 'hiring-manager' };
  function panelAndTeam(db: Firestore) {
    const batch = writeBatch(db);
    batch.update(doc(db, 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(HM, REC, HM2), hiringTeam: arrayUnion(member), updatedAt: serverTimestamp() });
    batch.update(doc(db, 'Interviews', IV), { panel: [{ id: HM, name: 'HM' }, { id: HM2, name: 'HM Two' }], panelIds: [HM, HM2], updatedAt: serverTimestamp() });
    return batch.commit();
  }
  function offerAndTeam(db: Firestore) {
    const batch = writeBatch(db);
    batch.set(doc(db, 'Offers', 'O-M12H'), {
      applicationId: APP_IN, jobId: JOB_IN, candidateId: CAND, candidateName: 'Cand', salary: '100',
      status: 'pending-approval', approverId: HM2, approverName: 'HM Two', createdById: REC, createdByName: 'R',
    });
    batch.update(doc(db, 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(HM, REC, HM2), hiringTeam: arrayUnion(member), updatedAt: serverTimestamp() });
    return batch.commit();
  }
  it('M12h allow: a recruiter adds an HM to a panel and the team in one batch; an admin names an approver and adds them', async () => {
    await assertSucceeds(panelAndTeam(as(REC)));
    await assertSucceeds(offerAndTeam(as(ADMIN)));
  });
  it('M12h allow: the same write in a transaction (addPanelMember)', async () => {
    const db = as(REC);
    await assertSucceeds(runTransaction(db, async (tx) => {
      await tx.get(doc(db, 'Interviews', IV));
      await tx.get(doc(db, 'Jobs', JOB_IN));
      await tx.get(doc(db, 'Users', HM2));
      tx.update(doc(db, 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(HM, REC, HM2), hiringTeam: arrayUnion(member), updatedAt: serverTimestamp() });
      tx.update(doc(db, 'Interviews', IV), { panel: [{ id: HM, name: 'HM' }, { id: HM2, name: 'HM Two' }], panelIds: [HM, HM2], updatedAt: serverTimestamp() });
    }));
  });
  it('M12h deny: an HM may not add themselves or anyone else to a team, alone or with a panel change', async () => {
    await assertFails(updateDoc(doc(as(HM2), 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(HM2), hiringTeam: arrayUnion(member) }));
    await assertFails(updateDoc(doc(as(HM), 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(HM2) }));
    await assertFails(panelAndTeam(as(HM)));
  });
  it('M12h deny: a candidate may not write the team', async () => {
    await assertFails(updateDoc(doc(as(CAND), 'Jobs', JOB_IN), { hiringTeamIds: arrayUnion(CAND) }));
  });
});

// ── Applications: read scope (Q7) ───────────────────────────────────
describe('SEC-3 M12i: remove someone from a hiring team (I6 follow-up F1)', () => {
  // removeFromHiringTeam: the job's team without them, with its audit entry, in one commit.
  function removeHm(db: Firestore, uid: string) {
    const batch = writeBatch(db);
    batch.update(doc(db, 'Jobs', JOB_IN), { hiringTeamIds: [REC], hiringTeam: [], updatedAt: serverTimestamp() });
    batch.set(doc(collection(db, 'AuditLog')), {
      actorId: uid, actorName: uid, action: 'update', entity: 'Job', entityId: JOB_IN,
      detail: 'Removed HM from the hiring team', at: serverTimestamp(),
    });
    return batch.commit();
  }
  it('M12i allow: a recruiter or an admin removes someone', async () => {
    await assertSucceeds(removeHm(as(REC), REC));
    await assertSucceeds(removeHm(as(ADMIN), ADMIN));
  });
  it('M12i deny: a hiring manager, even on the team, removes no one; nor does a candidate', async () => {
    await assertFails(removeHm(as(HM), HM));
    await assertFails(removeHm(as(CAND), CAND));
  });
});

describe('SEC-3 Q7: Application reads scoped for HMs', () => {
  it('Q7 allow: an HM reads an in-scope application and lists an in-scope job\'s applications', async () => {
    await assertSucceeds(getDoc(doc(as(HM), 'Applications', APP_IN)));
    await assertSucceeds(getDocs(query(collection(as(HM), 'Applications'), where('jobId', '==', JOB_IN))));
  });
  it('Q7 deny: an HM may not read an out-of-scope application, list another job\'s, or list all', async () => {
    await assertFails(getDoc(doc(as(HM), 'Applications', APP_OUT)));
    await assertFails(getDocs(query(collection(as(HM), 'Applications'), where('jobId', '==', JOB_OUT))));
    await assertFails(getDocs(collection(as(HM), 'Applications')));
  });
  it('Q7 deny: a job without hiringTeamIds (not yet backfilled) puts no HM in scope', async () => {
    await assertFails(getDoc(doc(as(HM), 'Applications', APP_LEGACY)));
  });
  it('Q7 allow: recruiters and admins list every application; a candidate reads their own', async () => {
    await assertSucceeds(getDocs(collection(as(REC), 'Applications')));
    await assertSucceeds(getDocs(collection(as(ADMIN), 'Applications')));
    await assertSucceeds(getDocs(query(collection(as(CAND), 'Applications'), where('candidateId', '==', CAND))));
  });
});

describe('SEC-3 M13: create an application', () => {
  const draft = { ...application(JOB_IN, CAND, 'applied') };
  it('M13 allow: the candidate creates their own', async () => {
    await assertSucceeds(setDoc(doc(as(CAND), 'Applications', 'APP-SEC3-NEW'), draft));
  });
  it('M13 deny: no staff role creates an application', async () => {
    for (const uid of [ADMIN, REC, HM]) {
      await assertFails(setDoc(doc(as(uid), 'Applications', `APP-SEC3-NEW-${uid}`), draft));
    }
  });
});

describe('APP-3: other supporting documents on create (I6.2)', () => {
  const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `d${i + 1}.pdf`, url: `u${i + 1}` }));
  it('APP-3 allow: up to five documents on a job that allows them', async () => {
    await assertSucceeds(setDoc(doc(as(CAND), 'Applications', 'APP-SEC3-DOCS-5'), { ...application(JOB_IN, CAND, 'applied'), otherDocsUrls: docs(5) }));
  });
  it('APP-3 deny: a sixth document', async () => {
    await assertFails(setDoc(doc(as(CAND), 'Applications', 'APP-SEC3-DOCS-6'), { ...application(JOB_IN, CAND, 'applied'), otherDocsUrls: docs(6) }));
  });
  it('APP-3 deny: documents on a job that does not allow them (control: none attached is fine)', async () => {
    await assertSucceeds(setDoc(doc(as(CAND), 'Applications', 'APP-SEC3-DOCS-OFF-0'), application(JOB_OUT, CAND, 'applied')));
    await assertFails(setDoc(doc(as(CAND), 'Applications', 'APP-SEC3-DOCS-OFF'), { ...application(JOB_OUT, CAND, 'applied'), otherDocsUrls: docs(1) }));
  });
});

const move = (to: string) => ({
  status: to,
  statusHistory: arrayUnion({ status: to, byId: 'x', byName: 'x', at: new Date() }),
  updatedAt: serverTimestamp(),
});

describe('SEC-3 M14: status moves', () => {
  it('M14 allow: a recruiter makes any move (status, history, updatedAt)', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Applications', APP_IN), move('offer')));
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Applications', APP_OUT), move('interview')));
  });
  it('M14 deny: a recruiter status write may not change another field', async () => {
    await assertFails(updateDoc(doc(as(REC), 'Applications', APP_IN), { ...move('shortlisted'), prescreenScore: 99 }));
  });
  it('M14 allow: an in-scope HM shortlists or rejects a longlisted candidate, and rejects a shortlisted one', async () => {
    await assertSucceeds(updateDoc(doc(as(HM), 'Applications', APP_IN), move('shortlisted')));
    await assertSucceeds(updateDoc(doc(as(HM), 'Applications', APP_SL), move('rejected')));
    await seed((db) => setDoc(doc(db, 'Applications', APP_IN), application(JOB_IN, CAND, 'longlisted')));
    await assertSucceeds(updateDoc(doc(as(HM), 'Applications', APP_IN), move('rejected')));
  });
  it('M14 deny: an HM may not make any other move', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), move('interview')));
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), move('offer')));
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_SL), move('longlisted')));
    await seed((db) => setDoc(doc(db, 'Applications', APP_IN), application(JOB_IN, CAND, 'applied')));
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), move('longlisted')));
  });
  it('M14 deny: an HM may not move a candidate on a job outside their scope', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_OUT), move('shortlisted')));
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_LEGACY), move('shortlisted')));
  });
  it('M14 allow: an HM bulk-moves 25 in-scope candidates in one transaction (rules get() limit)', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `APP-SEC3-BULK-${i}`);
    await seed(async (db) => {
      for (const id of ids) await setDoc(doc(db, 'Applications', id), application(JOB_IN, CAND, 'longlisted'));
    });
    const db = as(HM);
    await assertSucceeds(
      runTransaction(db, async (tx) => {
        for (const id of ids) await tx.get(doc(db, 'Applications', id));
        for (const id of ids) tx.update(doc(db, 'Applications', id), move('shortlisted'));
      })
    );
  });
});

describe('SEC-3 M15: archive', () => {
  it('M15 allow: a recruiter archives (archived, updatedAt only)', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Applications', APP_IN), { archived: true, updatedAt: serverTimestamp() }));
  });
  it('M15 deny: an HM may not archive, and an archive write may not move the status', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), { archived: true, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as(REC), 'Applications', APP_IN), { archived: true, status: 'rejected' }));
  });
});

describe('SEC-3 M16: re-score answers', () => {
  it('M16 allow: a recruiter re-scores answers and the total', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Applications', APP_IN), { answers: [{ question: 'Q', answer: 'A', score: 9 }], prescreenScore: 9, updatedAt: serverTimestamp() }));
  });
  it('M16 deny: an in-scope HM may not re-score', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), { answers: [{ question: 'Q', answer: 'A', score: 9 }], prescreenScore: 9, updatedAt: serverTimestamp() }));
  });
});

describe('SEC-3 M17: rating aggregate', () => {
  const agg = { panelRatingAvg: 2.5, panelRatingCount: 2, updatedAt: serverTimestamp() };
  it('M17 allow: an in-scope HM and a recruiter write the aggregate', async () => {
    await assertSucceeds(updateDoc(doc(as(HM), 'Applications', APP_IN), agg));
    await assertSucceeds(updateDoc(doc(as(REC), 'Applications', APP_OUT), agg));
  });
  it('M17 deny: an out-of-scope HM, or an aggregate write that touches another field', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_OUT), agg));
    await assertFails(updateDoc(doc(as(HM), 'Applications', APP_IN), { ...agg, prescreenScore: 99 }));
  });
});

describe('SEC-3 M18: other fields', () => {
  it('M18 deny: no staff role edits a candidate\'s submitted data', async () => {
    for (const uid of [ADMIN, REC, HM]) {
      await assertFails(updateDoc(doc(as(uid), 'Applications', APP_IN), { candidateName: 'Changed' }));
      await assertFails(updateDoc(doc(as(uid), 'Applications', APP_IN), { cvUrl: 'https://example.com/x.pdf' }));
    }
  });
  it('M18 allow (control): the same recruiter may still make a status move on it', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Applications', APP_IN), move('shortlisted')));
  });
});

describe('SEC-3 M19a: comments', () => {
  const comment = (authorId: string) => ({ authorId, authorName: 'X', text: 'Strong', stage: 'shortlisting', createdAt: serverTimestamp() });
  it('M19a allow: a recruiter and an in-scope HM comment under their own name', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'Applications', APP_IN, 'comments', 'c1'), comment(REC)));
    await assertSucceeds(setDoc(doc(as(HM), 'Applications', APP_IN, 'comments', 'c2'), comment(HM)));
  });
  it('M19a deny: a forged authorId, or an HM outside scope', async () => {
    await assertFails(setDoc(doc(as(REC), 'Applications', APP_IN, 'comments', 'c3'), comment(HM)));
    await assertFails(setDoc(doc(as(ADMIN), 'Applications', APP_IN, 'comments', 'c4'), comment(REC)));
    await assertFails(setDoc(doc(as(HM), 'Applications', APP_OUT, 'comments', 'c5'), comment(HM)));
  });
});

describe('SEC-3 M19b: ratings', () => {
  const rating = (uid: string, score = 3) => ({ panelistId: uid, panelistName: 'X', score, stage: 'shortlisting' });
  it('M19b allow: an in-scope HM rates (own doc, 1-3) and clears it; a recruiter rates too', async () => {
    await assertSucceeds(setDoc(doc(as(HM), 'Applications', APP_IN, 'ratings', HM), rating(HM)));
    await assertSucceeds(deleteDoc(doc(as(HM), 'Applications', APP_IN, 'ratings', HM)));
    await assertSucceeds(setDoc(doc(as(REC), 'Applications', APP_OUT, 'ratings', REC), rating(REC)));
  });
  it('M19b deny: an HM outside scope, or at another uid', async () => {
    await assertFails(setDoc(doc(as(HM), 'Applications', APP_OUT, 'ratings', HM), rating(HM)));
    await assertFails(setDoc(doc(as(HM), 'Applications', APP_IN, 'ratings', HM2), rating(HM2)));
  });
  it('M19b allow: the rating and the aggregate in one transaction, as setPanelRating writes them', async () => {
    const db = as(HM);
    await assertSucceeds(
      runTransaction(db, async (tx) => {
        await tx.get(doc(db, 'Applications', APP_IN, 'ratings', HM));
        tx.set(doc(db, 'Applications', APP_IN, 'ratings', HM), rating(HM, 2));
        tx.update(doc(db, 'Applications', APP_IN), { panelRatingAvg: 2, panelRatingCount: 1, updatedAt: serverTimestamp() });
      })
    );
  });
});

// I6.3: reading bio-data status. getBioData is a get() on BioData/{applicationId};
// a pending record does not exist yet.
describe('SL-6: bio-data status read', () => {
  it('SL-6 allow: a candidate reads their own missing record (pending) and their own existing one (submitted)', async () => {
    const pending = await assertSucceeds(getDoc(doc(as(CAND), 'BioData', APP_IN)));
    if (pending.exists()) throw new Error('expected no record yet');
    await seed((db) => setDoc(doc(db, 'BioData', APP_IN), { candidateId: CAND, applicationId: APP_IN, nationalId: '1' }));
    const submitted = await assertSucceeds(getDoc(doc(as(CAND), 'BioData', APP_IN)));
    if (!submitted.exists()) throw new Error('expected the record');
  });
  it("SL-6 deny: another candidate's record, missing or existing, and a record for an application that does not exist", async () => {
    await assertFails(getDoc(doc(as(CAND2), 'BioData', APP_IN)));
    await seed((db) => setDoc(doc(db, 'BioData', APP_IN), { candidateId: CAND, applicationId: APP_IN, nationalId: '1' }));
    await assertFails(getDoc(doc(as(CAND2), 'BioData', APP_IN)));
    await assertFails(getDoc(doc(as(CAND), 'BioData', 'APP-SEC3-NONE')));
  });
  it('SL-6 allow: staff read a missing or existing record', async () => {
    await assertSucceeds(getDoc(doc(as(REC), 'BioData', APP_IN)));
  });
});

describe('SEC-3 M19c: BioData', () => {
  const bio = (candidateId: string, applicationId: string) => ({ candidateId, applicationId, nationalId: '123' });
  it('M19c allow: a candidate submits and updates bio-data for their own application', async () => {
    await assertSucceeds(setDoc(doc(as(CAND), 'BioData', APP_IN), bio(CAND, APP_IN)));
    await assertSucceeds(updateDoc(doc(as(CAND), 'BioData', APP_IN), { nationalId: '456' }));
  });
  it('M19c deny: another candidate may not squat it, nor create one for an application that does not exist', async () => {
    await assertFails(setDoc(doc(as(CAND2), 'BioData', APP_IN), bio(CAND2, APP_IN)));
    await assertFails(setDoc(doc(as(CAND), 'BioData', 'APP-SEC3-NONE'), bio(CAND, 'APP-SEC3-NONE')));
  });
  it('M19c deny: staff do not write bio-data', async () => {
    await assertFails(setDoc(doc(as(REC), 'BioData', APP_IN), bio(CAND, APP_IN)));
  });
});

// ── Interviews ───────────────────────────────────────────────────────
function interview(panelIds: string[]) {
  return {
    jobId: JOB_IN,
    applicationId: APP_IN,
    candidateId: CAND,
    status: 'scheduled',
    scheduledAt: '2027-01-11T10:00',
    panel: panelIds.map((id) => ({ id, name: id })),
    panelIds,
    candidateResponse: 'pending',
  };
}

describe('SEC-3 M20: schedule', () => {
  it('M20 allow: a recruiter schedules (parent + staff/details questions in one batch)', async () => {
    const db = as(REC);
    const batch = writeBatch(db);
    batch.set(doc(db, 'Interviews', 'IV-NEW'), interview([HM]));
    batch.set(doc(db, 'Interviews', 'IV-NEW', 'staff', 'details'), { questions: ['Q1'] });
    await assertSucceeds(batch.commit());
  });
  it('M20 deny: an HM may not schedule, even with themselves off the panel', async () => {
    const db = as(HM);
    const batch = writeBatch(db);
    batch.set(doc(db, 'Interviews', 'IV-NEW'), interview([HM2]));
    batch.set(doc(db, 'Interviews', 'IV-NEW', 'staff', 'details'), { questions: ['Q1'] });
    await assertFails(batch.commit());
    await assertFails(setDoc(doc(db, 'Interviews', 'IV-NEW2'), interview([HM2])));
  });
});

describe('SEC-3 M21: panel edits', () => {
  it('M21 allow: a recruiter adds someone else; an admin removes someone', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Interviews', IV), { panel: [{ id: HM, name: 'HM' }, { id: HM2, name: 'HM Two' }], panelIds: [HM, HM2] }));
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Interviews', IV), { panel: [{ id: HM2, name: 'HM Two' }], panelIds: [HM2] }));
  });
  it('M21 deny: an HM may not edit a panel (not even one they sit on); a recruiter may not add themselves', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Interviews', IV), { panel: [{ id: HM, name: 'HM' }, { id: HM2, name: 'HM Two' }], panelIds: [HM, HM2] }));
    await assertFails(updateDoc(doc(as(HM2), 'Interviews', IV), { panel: [], panelIds: [] }));
    await assertFails(updateDoc(doc(as(REC), 'Interviews', IV), { panel: [{ id: HM, name: 'HM' }, { id: REC, name: 'R' }], panelIds: [HM, REC] }));
  });
});

function completeBatch(db: Firestore, id: string, parentExtra: Record<string, unknown> = {}, details: Record<string, unknown> = {}) {
  const batch = writeBatch(db);
  batch.update(doc(db, 'Interviews', id), { status: 'completed', updatedAt: serverTimestamp(), ...parentExtra });
  batch.set(doc(db, 'Interviews', id, 'staff', 'details'), { result: 'recommended', notes: 'Good', updatedAt: serverTimestamp(), ...details }, { merge: true });
  return batch.commit();
}

describe('SEC-3 M22: complete', () => {
  it('M22 allow: an HM on the panel completes with the result and notes', async () => {
    await assertSucceeds(completeBatch(as(HM), IV));
  });
  it('M22 allow: an HM on the panel completes an interview whose details doc does not exist yet', async () => {
    await seed((db) => deleteDoc(doc(db, 'Interviews', IV, 'staff', 'details')));
    await assertSucceeds(completeBatch(as(HM), IV));
  });
  it('M22 allow: a recruiter completes any interview', async () => {
    await assertSucceeds(completeBatch(as(REC), IV));
  });
  it('M22 deny: an HM not on the panel may not complete', async () => {
    await assertFails(completeBatch(as(HM2), IV));
  });
  it('M22 deny: the panel HM may not change other fields, change questions, or write a result without completing', async () => {
    await assertFails(completeBatch(as(HM), IV, { scheduledAt: '2027-02-01T10:00' }));
    await assertFails(completeBatch(as(HM), IV, {}, { questions: ['Changed'] }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', IV, 'staff', 'details'), { result: 'recommended' }, { merge: true }));
  });
  it('M22 deny: the panel HM may not re-complete or rewrite the result once completed', async () => {
    await seed((db) => updateDoc(doc(db, 'Interviews', IV), { status: 'completed' }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', IV, 'staff', 'details'), { result: 'not-recommended' }, { merge: true }));
  });
});

describe('SEC-3 M23: cancel', () => {
  it('M23 allow: a recruiter cancels', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Interviews', IV), { status: 'cancelled', updatedAt: serverTimestamp() }));
  });
  it('M23 deny: an HM may not cancel, even on the panel', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Interviews', IV), { status: 'cancelled', updatedAt: serverTimestamp() }));
  });
});

describe('SEC-3 M24: other interview fields', () => {
  it('M24 allow: a recruiter moves the time and place', async () => {
    await assertSucceeds(updateDoc(doc(as(REC), 'Interviews', IV), { scheduledAt: '2027-02-01T10:00', locationOrLink: 'Room 2' }));
  });
  it('M24 deny: an HM may not, even on the panel', async () => {
    await assertFails(updateDoc(doc(as(HM), 'Interviews', IV), { scheduledAt: '2027-02-01T10:00' }));
  });
});

describe('SEC-3 M25: candidate response', () => {
  const answer = { candidateResponse: 'confirmed', respondedAt: serverTimestamp() };
  it('M25 allow: the candidate confirms their own scheduled interview', async () => {
    await assertSucceeds(updateDoc(doc(as(CAND), 'Interviews', IV), answer));
  });
  it('M25 deny: staff may not answer for the candidate', async () => {
    await assertFails(updateDoc(doc(as(REC), 'Interviews', IV), answer));
    await assertFails(updateDoc(doc(as(HM), 'Interviews', IV), answer));
  });
});

describe('SEC-3 M26: panel scores', () => {
  const score = (uid: string) => ({ panelistId: uid, panelistName: uid, score: 80, comments: '' });
  it('M26 allow: an HM on the panel scores', async () => {
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', IV, 'scores', HM), score(HM)));
  });
  it('M26 deny: a recruiter or HM not on the panel may not score', async () => {
    await assertFails(setDoc(doc(as(REC), 'Interviews', IV, 'scores', REC), score(REC)));
    await assertFails(setDoc(doc(as(HM2), 'Interviews', IV, 'scores', HM2), score(HM2)));
  });
});

// M51 (video interviews Wave 5, VI5.5): "Record result" on a completed async-video interview.
describe('SEC-3 M51: record the result of a completed video interview', () => {
  const VIV = 'IV-SEC3-VIDEO';
  const record = { result: 'recommended', notes: 'Clear, structured answers.', updatedAt: serverTimestamp() };
  async function seedVideoInterview(withDetails = true) {
    await seed(async (db) => {
      await setDoc(doc(db, 'Interviews', VIV), {
        jobId: JOB_IN,
        applicationId: APP_IN,
        candidateId: CAND,
        mode: 'async-video',
        videoInterviewId: VIV,
        status: 'completed',
        scheduledAt: '2027-01-10T10:00:00.000Z',
        panel: [{ id: REC, name: 'Recruiter' }, { id: HM, name: 'HM' }],
        panelIds: [REC, HM],
        candidateResponse: 'confirmed',
      });
      if (withDetails) await setDoc(doc(db, 'Interviews', VIV, 'staff', 'details'), { questions: ['Q1', 'Q2'] });
    });
  }

  it('M51 allow: an HM on the panel records a result (update and create); deny: they may not change the questions', async () => {
    await seedVideoInterview();
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { questions: ['Changed'] }, { merge: true }));
    await seed((db) => deleteDoc(doc(db, 'Interviews', VIV, 'staff', 'details')));
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
  });
  it('M51 (audit #2) deny: the panel HM writes a result the form does not offer, or notes over 5000 characters; allow: each of the three results (control)', async () => {
    await seedVideoInterview();
    for (const result of ['recommended', 'on-hold', 'not-recommended']) {
      await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, result }, { merge: true }));
    }
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, notes: 'x'.repeat(5000) }, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, result: 'hired' }, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, result: 42 }, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, notes: 'x'.repeat(5001) }, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), { ...record, notes: ['not', 'text'] }, { merge: true }));
  });
  it('M51 deny: an HM not on the panel is refused; allow: the panel HM (control)', async () => {
    await seedVideoInterview();
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
    await assertFails(setDoc(doc(as(HM2), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
  });
  it('M51 deny: an HM on the panel of a live completed interview is still refused, as today; allow: the video one (control)', async () => {
    await seedVideoInterview();
    await seed((db) => updateDoc(doc(db, 'Interviews', IV), { status: 'completed', mode: 'video' }));
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', IV, 'staff', 'details'), record, { merge: true }));
  });
  it('M51 deny: the panel HM is refused while the video interview is not completed; allow: once it is (control)', async () => {
    await seedVideoInterview();
    await assertSucceeds(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
    await seed((db) => updateDoc(doc(db, 'Interviews', VIV), { status: 'cancelled' }));
    await assertFails(setDoc(doc(as(HM), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
  });
  it('M51 allow: a recruiter records a result; deny: not in any staff doc but details', async () => {
    await seedVideoInterview();
    await assertSucceeds(setDoc(doc(as(REC), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
    await assertFails(setDoc(doc(as(REC), 'Interviews', VIV, 'staff', 'result'), record));
  });
  it('M51 deny: a candidate is refused; allow: they still read their own interview (control)', async () => {
    await seedVideoInterview();
    await assertSucceeds(getDoc(doc(as(CAND), 'Interviews', VIV)));
    await assertFails(setDoc(doc(as(CAND), 'Interviews', VIV, 'staff', 'details'), record, { merge: true }));
  });
});

describe('SEC-3 M27: delete an interview', () => {
  it('M27 allow: an admin deletes', async () => {
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'Interviews', IV)));
  });
  it('M27 deny: a recruiter or HM may not delete', async () => {
    await assertFails(deleteDoc(doc(as(REC), 'Interviews', IV)));
    await assertFails(deleteDoc(doc(as(HM), 'Interviews', IV)));
  });
});

// ── Offers ───────────────────────────────────────────────────────────
const OFFER = 'OFFER-SEC3';
function offer(status: string, extra: Record<string, unknown> = {}) {
  return {
    applicationId: APP_IN,
    jobId: JOB_IN,
    candidateId: CAND,
    candidateName: 'Cand',
    salary: '100',
    status,
    createdById: REC,
    createdByName: 'Recruiter',
    ...extra,
  };
}
async function seedOffer(status: string, extra: Record<string, unknown> = {}) {
  await seed((db) => setDoc(doc(db, 'Offers', OFFER), offer(status, extra)));
}

describe('SEC-3 M28: create an offer', () => {
  it('M28 allow: a recruiter creates one awaiting an HM or admin approver, or approved with no approver', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'Offers', 'O1'), offer('pending-approval', { approverId: HM, approverName: 'HM' })));
    await assertSucceeds(setDoc(doc(as(REC), 'Offers', 'O2'), offer('pending-approval', { approverId: ADMIN, approverName: 'Admin' })));
    await assertSucceeds(setDoc(doc(as(REC), 'Offers', 'O3'), offer('approved')));
    await assertSucceeds(setDoc(doc(as(ADMIN), 'Offers', 'O4'), offer('approved')));
  });
  it('M28 deny: a recruiter approver, an approved offer naming an approver, a sent offer, or an HM creating one', async () => {
    await assertFails(setDoc(doc(as(REC), 'Offers', 'O5'), offer('pending-approval', { approverId: REC })));
    await assertFails(setDoc(doc(as(REC), 'Offers', 'O6'), offer('approved', { approverId: HM })));
    await assertFails(setDoc(doc(as(REC), 'Offers', 'O7'), offer('sent')));
    await assertFails(setDoc(doc(as(HM), 'Offers', 'O8'), offer('pending-approval', { approverId: HM })));
  });
});

describe('SEC-3 M29: approve / decline an offer', () => {
  it('M29 allow: the named HM approves; the named admin declines', async () => {
    await seedOffer('pending-approval', { approverId: HM });
    await assertSucceeds(updateDoc(doc(as(HM), 'Offers', OFFER), { status: 'approved', approvalComment: 'ok', updatedAt: serverTimestamp() }));
    await seedOffer('pending-approval', { approverId: ADMIN });
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'Offers', OFFER), { status: 'declined-approval', updatedAt: serverTimestamp() }));
  });
  it('M29 deny: another HM, the recruiter, or the approver also changing the terms', async () => {
    await seedOffer('pending-approval', { approverId: HM });
    await assertFails(updateDoc(doc(as(HM2), 'Offers', OFFER), { status: 'approved', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as(REC), 'Offers', OFFER), { status: 'approved', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as(HM), 'Offers', OFFER), { status: 'approved', salary: '999', updatedAt: serverTimestamp() }));
  });
});

describe('SEC-3 M30: send an offer', () => {
  it('M30 allow: a recruiter sends an approved offer', async () => {
    await seedOffer('approved');
    await assertSucceeds(updateDoc(doc(as(REC), 'Offers', OFFER), { status: 'sent', updatedAt: serverTimestamp() }));
  });
  it('M30 deny: an HM may not send; nobody sends one still awaiting approval', async () => {
    await seedOffer('approved');
    await assertFails(updateDoc(doc(as(HM), 'Offers', OFFER), { status: 'sent', updatedAt: serverTimestamp() }));
    await seedOffer('pending-approval', { approverId: HM });
    await assertFails(updateDoc(doc(as(REC), 'Offers', OFFER), { status: 'sent', updatedAt: serverTimestamp() }));
  });
});

describe('SEC-3 M31: record the candidate\'s answer', () => {
  it('M31 allow: a recruiter records accepted', async () => {
    await seedOffer('sent');
    await assertSucceeds(updateDoc(doc(as(REC), 'Offers', OFFER), { status: 'accepted', updatedAt: serverTimestamp() }));
  });
  it('M31 deny: an HM may not record it', async () => {
    await seedOffer('sent');
    await assertFails(updateDoc(doc(as(HM), 'Offers', OFFER), { status: 'accepted', updatedAt: serverTimestamp() }));
  });
});

describe('SEC-3 M32: candidate offer response', () => {
  it('M32 allow: the candidate accepts their own sent offer', async () => {
    await seedOffer('sent');
    await assertSucceeds(updateDoc(doc(as(CAND), 'Offers', OFFER), { status: 'accepted', respondedByCandidate: true, updatedAt: serverTimestamp() }));
  });
  it('M32 deny: another candidate may not', async () => {
    await seedOffer('sent');
    await assertFails(updateDoc(doc(as(CAND2), 'Offers', OFFER), { status: 'accepted', respondedByCandidate: true, updatedAt: serverTimestamp() }));
  });
});

// ── ReferenceChecks ──────────────────────────────────────────────────
describe('SEC-3 M33: reference checks', () => {
  const check = { applicationId: APP_IN, candidateName: 'Cand', jobTitle: 'Analyst', referee: { name: 'R', email: 'r@example.com' }, emailBody: 'x', status: 'sent' };
  it('M33 allow: a recruiter and an admin create one and record the response', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'ReferenceChecks', 'RC1'), check));
    await assertSucceeds(updateDoc(doc(as(REC), 'ReferenceChecks', 'RC1'), { status: 'responded', response: 'Fine' }));
    await assertSucceeds(setDoc(doc(as(ADMIN), 'ReferenceChecks', 'RC2'), check));
  });
  it('M33 deny: an HM may not create one or record a response', async () => {
    await assertFails(setDoc(doc(as(HM), 'ReferenceChecks', 'RC3'), check));
    await seed((db) => setDoc(doc(db, 'ReferenceChecks', 'RC4'), check));
    await assertFails(updateDoc(doc(as(HM), 'ReferenceChecks', 'RC4'), { status: 'responded', response: 'Fine' }));
  });
});

// ── Notifications ────────────────────────────────────────────────────
const note = (userId: string, createdById: string) => ({ userId, title: 't', body: 'b', type: 'general', read: false, createdById, createdAt: serverTimestamp() });

describe('SEC-3 M34: create a notification', () => {
  it('M34 allow: staff address anyone, as themselves; a candidate addresses themselves', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'Notifications', 'n1'), note(CAND, REC)));
    await assertSucceeds(setDoc(doc(as(HM), 'Notifications', 'n2'), note(CAND, HM)));
    await assertSucceeds(setDoc(doc(as(ADMIN), 'Notifications', 'n3'), note(REC, ADMIN)));
    await assertSucceeds(setDoc(doc(as(CAND), 'Notifications', 'n4'), note(CAND, CAND)));
  });
  it('M34 deny: staff may not write a notification as someone else', async () => {
    await assertFails(setDoc(doc(as(REC), 'Notifications', 'n5'), note(CAND, HM)));
    await assertFails(setDoc(doc(as(HM), 'Notifications', 'n6'), note(CAND, REC)));
    await assertFails(setDoc(doc(as(ADMIN), 'Notifications', 'n7'), note(CAND, REC)));
  });
});

describe('SEC-3 M35: update a notification', () => {
  beforeEach(async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'Notifications', 'to-hm'), note(HM, REC));
      await setDoc(doc(db, 'Notifications', 'to-cand'), note(CAND, REC));
    });
  });
  it('M35 allow: staff mark their own read; a candidate updates their own', async () => {
    await assertSucceeds(updateDoc(doc(as(HM), 'Notifications', 'to-hm'), { read: true }));
    await assertSucceeds(updateDoc(doc(as(CAND), 'Notifications', 'to-cand'), { read: true }));
  });
  it('M35 deny: staff may not mark another user\'s read, or edit their own beyond read', async () => {
    await assertFails(updateDoc(doc(as(REC), 'Notifications', 'to-hm'), { read: true }));
    await assertFails(updateDoc(doc(as(ADMIN), 'Notifications', 'to-cand'), { read: true }));
    await assertFails(updateDoc(doc(as(HM), 'Notifications', 'to-hm'), { body: 'changed' }));
  });
});

describe('SEC-3 §5: Notification reads are the owner\'s (admin: all)', () => {
  beforeEach(async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'Notifications', 'to-hm'), note(HM, REC));
      await setDoc(doc(db, 'Notifications', 'to-cand'), note(CAND, REC));
    });
  });
  it('read allow: the owner reads and lists their own; the admin reads anyone\'s', async () => {
    await assertSucceeds(getDoc(doc(as(HM), 'Notifications', 'to-hm')));
    await assertSucceeds(getDocs(query(collection(as(HM), 'Notifications'), where('userId', '==', HM))));
    await assertSucceeds(getDoc(doc(as(ADMIN), 'Notifications', 'to-cand')));
    await assertSucceeds(getDocs(collection(as(ADMIN), 'Notifications')));
  });
  it('read deny: a recruiter or HM may not read someone else\'s, or list them all', async () => {
    await assertFails(getDoc(doc(as(REC), 'Notifications', 'to-cand')));
    await assertFails(getDoc(doc(as(HM), 'Notifications', 'to-cand')));
    await assertFails(getDocs(collection(as(REC), 'Notifications')));
  });
});

// ── Configuration, counters, the rest ────────────────────────────────
describe('SEC-3 M36: admin configuration', () => {
  it('M36 allow: an admin writes Positions, Templates, Workflows, Skills, QuestionBank', async () => {
    const db = as(ADMIN);
    await assertSucceeds(setDoc(doc(db, 'Positions', 'p1'), { title: 'Analyst' }));
    await assertSucceeds(setDoc(doc(db, 'Templates', 't1'), { name: 'T' }));
    await assertSucceeds(setDoc(doc(db, 'Workflows', 'w1'), { name: 'W' }));
    await assertSucceeds(setDoc(doc(db, 'Skills', 's1'), { name: 'S' }));
    await assertSucceeds(setDoc(doc(db, 'QuestionBank', 'q1'), { text: 'Q' }));
  });
  it('M36 deny: a recruiter or HM may not', async () => {
    for (const uid of [REC, HM]) {
      const db = as(uid);
      await assertFails(setDoc(doc(db, 'Positions', 'p1'), { title: 'Analyst' }));
      await assertFails(setDoc(doc(db, 'Templates', 't1'), { name: 'T' }));
      await assertFails(setDoc(doc(db, 'Workflows', 'w1'), { name: 'W' }));
      await assertFails(setDoc(doc(db, 'Skills', 's1'), { name: 'S' }));
      await assertFails(setDoc(doc(db, 'QuestionBank', 'q1'), { text: 'Q' }));
    }
  });
});

describe('SEC-3 M37: counters', () => {
  it('M37 allow: an HM numbers a requisition; a recruiter a job', async () => {
    await assertSucceeds(setDoc(doc(as(HM), 'Counters', 'requisitions'), { year: 2027, current: 1 }));
    await assertSucceeds(setDoc(doc(as(REC), 'Counters', 'jobs'), { year: 2027, current: 1 }));
  });
  it('M37 deny: a candidate may not; an HM may not touch the jobs counter', async () => {
    await assertFails(setDoc(doc(as(CAND), 'Counters', 'jobs'), { year: 2027, current: 9 }));
    await assertFails(setDoc(doc(as(HM), 'Counters', 'jobs'), { year: 2026, current: 0 }));
  });
});

describe('SEC-3 M38-M40: job alerts, audit log, profile shares', () => {
  it('M38 allow / deny: a candidate writes their own job alert, not another\'s', async () => {
    await assertSucceeds(setDoc(doc(as(CAND), 'JobAlerts', CAND), { email: 'c@example.com' }));
    await assertFails(setDoc(doc(as(CAND), 'JobAlerts', CAND2), { email: 'c@example.com' }));
  });
  it('M39 allow / deny: an audit entry as yourself, never as someone else', async () => {
    await assertSucceeds(setDoc(doc(as(HM), 'AuditLog', 'a1'), { actorId: HM, action: 'x' }));
    await assertFails(setDoc(doc(as(HM), 'AuditLog', 'a2'), { actorId: REC, action: 'x' }));
  });
  it('M40 allow / deny: staff read share records; no client writes one', async () => {
    await seed((db) => setDoc(doc(db, 'ProfileShares', 's1'), { sharedById: REC }));
    await assertSucceeds(getDoc(doc(as(HM), 'ProfileShares', 's1')));
    await assertFails(setDoc(doc(as(ADMIN), 'ProfileShares', 's2'), { sharedById: ADMIN }));
  });
});

// ── Video interviews (Wave 0): M41-M44 ───────────────────────────────
// docs/sec-3-permission-matrix.md §3 rows M41-M44 (prompt 11, D2). M45-M50
// are callables: the Admin SDK ignores rules, so Wave 1 tests them in the
// functions. Fixed seed ids, VI-SEC3-*.
const VI_KIT = 'VI-SEC3-KIT';
const VI_IN = 'VI-SEC3-IN'; // JOB_IN (HM in scope), candidate CAND
const VI_OUT = 'VI-SEC3-OUT'; // JOB_OUT (HM2 in scope), candidate CAND2

function videoKit(createdById: string) {
  return {
    title: 'Graduate screen',
    description: '',
    jobId: null,
    questions: [{ id: 'q_intro', order: 1, text: 'Tell us about yourself.', guidance: '', rubric: 'Clarity', thinkSeconds: 30, maxSeconds: 120, attemptsAllowed: 1 }],
    practiceEnabled: true,
    allowAudioOnly: true,
    retentionDays: 365,
    createdBy: { id: createdById, name: 'Someone' },
    archived: false,
  };
}

function videoInterview(jobId: string, applicationId: string, candidateId: string) {
  return {
    applicationId,
    candidateId,
    candidateName: 'Candidate',
    candidateEmail: 'c@example.com',
    jobId,
    jobTitle: 'Analyst',
    kitId: VI_KIT,
    kitSnapshot: [{ id: 'q_intro', order: 1, text: 'Tell us about yourself.', thinkSeconds: 30, maxSeconds: 120, attemptsAllowed: 1 }],
    practiceEnabled: true,
    allowAudioOnly: true,
    tokenHash: '0'.repeat(64),
    status: 'invited',
    extendedTime: false,
    answers: [],
    attempts: [],
    remindersSent: 0,
    resendsUsed: 0,
    invitedAt: new Date('2027-01-05T09:00:00Z'),
    expiresAt: new Date('2027-01-12T09:00:00Z'),
    createdBy: { id: REC, name: 'Recruiter' },
    updatedAt: new Date('2027-01-05T09:00:00Z'),
  };
}

async function seedVideo() {
  await seed(async (db) => {
    await setDoc(doc(db, 'VideoKits', VI_KIT), videoKit(REC));
    await setDoc(doc(db, 'VideoInterviews', VI_IN), videoInterview(JOB_IN, APP_IN, CAND));
    await setDoc(doc(db, 'VideoInterviews', VI_OUT), videoInterview(JOB_OUT, APP_OUT, CAND2));
    for (const id of [VI_IN, VI_OUT]) {
      await setDoc(doc(db, 'VideoInterviews', id, 'staff', 'review'), { rubrics: { q_intro: 'Clarity' }, scores: [] });
    }
  });
}

describe('SEC-3 M41: video kits, read and create / update', () => {
  it('M41 allow: a recruiter creates, edits and archives a kit, an admin edits it, and every staff role reads it', async () => {
    await assertSucceeds(setDoc(doc(as(REC), 'VideoKits', 'VI-SEC3-NEW'), videoKit(REC)));
    await assertSucceeds(updateDoc(doc(as(REC), 'VideoKits', 'VI-SEC3-NEW'), { title: 'Renamed' }));
    await assertSucceeds(updateDoc(doc(as(REC), 'VideoKits', 'VI-SEC3-NEW'), { archived: true }));
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'VideoKits', 'VI-SEC3-NEW'), { archived: false }));
    for (const uid of [REC, HM, ADMIN]) await assertSucceeds(getDoc(doc(as(uid), 'VideoKits', 'VI-SEC3-NEW')));
  });
  it('M41 deny: an HM may not create or edit a kit; a candidate may not read one', async () => {
    await seedVideo();
    // Positive controls: the kit exists and the HM can read it.
    await assertSucceeds(getDoc(doc(as(HM), 'VideoKits', VI_KIT)));
    await assertFails(setDoc(doc(as(HM), 'VideoKits', 'VI-SEC3-HM'), videoKit(HM)));
    await assertFails(updateDoc(doc(as(HM), 'VideoKits', VI_KIT), { title: 'Mine now' }));
    await assertFails(getDoc(doc(as(CAND), 'VideoKits', VI_KIT)));
    await assertFails(setDoc(doc(as(CAND), 'VideoKits', 'VI-SEC3-CAND'), videoKit(CAND)));
    await assertFails(updateDoc(doc(as(CAND), 'VideoKits', VI_KIT), { title: 'Mine now' }));
  });
});

describe('SEC-3 M42: video kits, delete', () => {
  it('M42 allow: an admin deletes a kit', async () => {
    await seedVideo();
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'VideoKits', VI_KIT)));
  });
  it('M42 deny: a recruiter, HM or candidate may not delete one', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(REC), 'VideoKits', VI_KIT))); // positive control: it is there
    await assertFails(deleteDoc(doc(as(REC), 'VideoKits', VI_KIT)));
    await assertFails(deleteDoc(doc(as(HM), 'VideoKits', VI_KIT)));
    await assertFails(deleteDoc(doc(as(CAND), 'VideoKits', VI_KIT)));
  });
});

describe('SEC-3 M43: read a video interview', () => {
  it('M43 allow: recruiters and admins read any invite', async () => {
    await seedVideo();
    for (const uid of [REC, ADMIN]) {
      await assertSucceeds(getDoc(doc(as(uid), 'VideoInterviews', VI_OUT)));
      await assertSucceeds(getDoc(doc(as(uid), 'VideoInterviews', VI_OUT, 'staff', 'review')));
    }
  });
  it('M43 allow: an HM in scope reads the job\'s invite, its review doc, and lists the job with jobId ==', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(HM), 'VideoInterviews', VI_IN)));
    await assertSucceeds(getDoc(doc(as(HM), 'VideoInterviews', VI_IN, 'staff', 'review')));
    await assertSucceeds(getDocs(query(collection(as(HM), 'VideoInterviews'), where('jobId', '==', JOB_IN))));
  });
  it('M43 deny: an HM out of scope reads neither the invite nor its review, nor lists that job or all jobs', async () => {
    await seedVideo();
    // Positive control: the same HM reads an in-scope invite.
    await assertSucceeds(getDoc(doc(as(HM), 'VideoInterviews', VI_IN)));
    await assertFails(getDoc(doc(as(HM), 'VideoInterviews', VI_OUT)));
    await assertFails(getDoc(doc(as(HM), 'VideoInterviews', VI_OUT, 'staff', 'review')));
    await assertFails(getDocs(query(collection(as(HM), 'VideoInterviews'), where('jobId', '==', JOB_OUT))));
    await assertFails(getDocs(collection(as(HM), 'VideoInterviews')));
  });
  it('M43 deny: an HM is not in scope on a job with no hiringTeamIds', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'VideoInterviews', 'VI-SEC3-LEGACY'), videoInterview(JOB_LEGACY, APP_LEGACY, CAND));
    });
    await assertSucceeds(getDoc(doc(as(REC), 'VideoInterviews', 'VI-SEC3-LEGACY'))); // positive control
    await assertFails(getDoc(doc(as(HM), 'VideoInterviews', 'VI-SEC3-LEGACY')));
  });
  it('M43 allow: a candidate reads their own invite and lists their own with candidateId ==', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN)));
    await assertSucceeds(getDocs(query(collection(as(CAND), 'VideoInterviews'), where('candidateId', '==', CAND))));
  });
  it('M43 deny: a candidate reads neither another\'s invite nor their own review doc, nor lists everyone\'s', async () => {
    await seedVideo();
    // Positive control: their own parent document is readable.
    await assertSucceeds(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN)));
    await assertFails(getDoc(doc(as(CAND), 'VideoInterviews', VI_OUT)));
    await assertFails(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN, 'staff', 'review')));
    await assertFails(getDocs(collection(as(CAND), 'VideoInterviews')));
  });
  it('M43 deny: a deactivated candidate no longer reads their own invite', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN))); // positive control while active
    await seed((db) => setDoc(doc(db, 'Users', CAND), { role: 'candidate', name: 'Cand', status: 'inactive' }));
    await assertFails(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN)));
  });
});

describe('SEC-3 M44: no client writes a video interview', () => {
  it('M44 allow: the invite and its review doc exist and staff can read them (so the denials below are real)', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(ADMIN), 'VideoInterviews', VI_IN)));
    await assertSucceeds(getDoc(doc(as(ADMIN), 'VideoInterviews', VI_IN, 'staff', 'review')));
  });
  it('M44 deny: every client write is refused, the admin\'s and the candidate\'s own included', async () => {
    await seedVideo();
    await assertSucceeds(getDoc(doc(as(CAND), 'VideoInterviews', VI_IN))); // positive control
    for (const uid of [ADMIN, REC, HM, CAND]) {
      const db = as(uid);
      await assertFails(setDoc(doc(db, 'VideoInterviews', `VI-SEC3-FORGED-${uid}`), videoInterview(JOB_IN, APP_IN, CAND)));
      await assertFails(updateDoc(doc(db, 'VideoInterviews', VI_IN), { status: 'submitted' }));
      await assertFails(updateDoc(doc(db, 'VideoInterviews', VI_IN), { expiresAt: new Date('2030-01-01T00:00:00Z') }));
      await assertFails(deleteDoc(doc(db, 'VideoInterviews', VI_IN)));
      await assertFails(setDoc(doc(db, 'VideoInterviews', VI_IN, 'staff', 'review'), { rubrics: {}, scores: [] }));
      await assertFails(deleteDoc(doc(db, 'VideoInterviews', VI_IN, 'staff', 'review')));
    }
  });
});
