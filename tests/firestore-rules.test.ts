import { readFileSync } from 'fs';
import { execSync } from 'child_process';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, collection, addDoc, updateDoc, deleteDoc, deleteField, arrayUnion, serverTimestamp } from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

// Fixed uids so the assertions read clearly.
const ADMIN = 'uid-admin';
const RECRUITER = 'uid-recruiter';
const PANEL1 = 'uid-panel1';
const PANEL2 = 'uid-panel2';
const CANDIDATE = 'uid-candidate';
const CANDIDATE2 = 'uid-candidate2';
const APP = 'APP-TEST-01';

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-autumhire',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  // isStaff()/isAdmin() resolve the role (and now status) with a get() against
  // Users/{uid}, so those documents must exist or every staff rule evaluates
  // false. This is exactly what the Console Playground could not do.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'Users', ADMIN), { role: 'admin', name: 'Admin' });
    // RECRUITER deliberately has NO status field — this is the
    // backward-compatibility fixture for S3's "no status at all" case.
    await setDoc(doc(db, 'Users', RECRUITER), { role: 'recruiter', name: 'Recruiter' });
    await setDoc(doc(db, 'Users', PANEL1), { role: 'hiring-manager', name: 'Panel One' });
    await setDoc(doc(db, 'Users', PANEL2), { role: 'hiring-manager', name: 'Panel Two' });
    await setDoc(doc(db, 'Users', CANDIDATE), { role: 'candidate', name: 'Candidate' });
    await setDoc(doc(db, 'Users', CANDIDATE2), { role: 'candidate', name: 'Candidate Two' });

    // SEC-3 (I5): the HM panelists are on this job's hiring team, so the
    // scoped Application rules (ratings, comments, moves) put them in scope.
    await setDoc(doc(db, 'Jobs', 'JOB-TEST-9001'), {
      title: 'Research Data Analyst',
      status: 'Active',
      hiringTeamIds: [PANEL1, PANEL2],
    });
    await setDoc(doc(db, 'Applications', APP), {
      jobId: 'JOB-TEST-9001',
      candidateId: CANDIDATE,
      candidateName: 'Asha Wanjiru',
      status: 'longlisted',
      prescreenScore: 72,
      consentGiven: true,
    });
  });
});

const rating = (panelistId: string, score: unknown) => ({
  panelistId,
  panelistName: 'Panel',
  score,
  stage: 'shortlisting',
});

// ── Baseline regression: panel ratings (from docs/rules-testing-setup.md) ──
describe('Applications/{id}/ratings', () => {
  it('a panelist may write their own rating', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL1, 3))
    );
  });

  // The P0. One panel member silently overwriting another's score.
  it('a panelist may NOT write at another panelist id', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL2), rating(PANEL2, 3))
    );
  });

  it('the document id and the panelistId field must agree', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL2, 3))
    );
  });

  it('rejects a score below 1', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL1, 0))
    );
  });

  it('rejects a score above 3', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL1, 4))
    );
  });

  // Tests `is int`, not just the range. "3" passes a naive >= 1 && <= 3.
  it('rejects a score that is a string', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL1, '3'))
    );
  });

  it('a candidate may not read panel ratings about themselves', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), 'Applications', APP, 'ratings', PANEL1),
        rating(PANEL1, 3)
      );
    });
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDoc(doc(db, 'Applications', APP, 'ratings', PANEL1)));
  });

  it('a panelist may not delete another panelist rating', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), 'Applications', APP, 'ratings', PANEL1),
        rating(PANEL1, 3)
      );
    });
    const db = testEnv.authenticatedContext(PANEL2).firestore();
    await assertFails(deleteDoc(doc(db, 'Applications', APP, 'ratings', PANEL1)));
  });

  it('a panelist may delete their own rating', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), 'Applications', APP, 'ratings', PANEL1),
        rating(PANEL1, 3)
      );
    });
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertSucceeds(deleteDoc(doc(db, 'Applications', APP, 'ratings', PANEL1)));
  });

  it('a signed-out user may not write a rating', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', APP, 'ratings', PANEL1), rating(PANEL1, 3))
    );
  });
});

// ── S1 — any new account can make itself an admin ──────────────────────
describe('Users create (S1 — self-elevation to admin)', () => {
  it('a signed-in user may create their own Users doc as candidate', async () => {
    const db = testEnv.authenticatedContext('uid-new').firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Users', 'uid-new'), { role: 'candidate', name: 'New' })
    );
  });

  it('a signed-in user may NOT create their own Users doc as admin', async () => {
    const db = testEnv.authenticatedContext('uid-new').firestore();
    await assertFails(
      setDoc(doc(db, 'Users', 'uid-new'), { role: 'admin', name: 'New' })
    );
  });

  it('a signed-in user may NOT create their own Users doc as recruiter', async () => {
    const db = testEnv.authenticatedContext('uid-new').firestore();
    await assertFails(
      setDoc(doc(db, 'Users', 'uid-new'), { role: 'recruiter', name: 'New' })
    );
  });

  it('a signed-in user may NOT create their own Users doc as hiring-manager', async () => {
    const db = testEnv.authenticatedContext('uid-new').firestore();
    await assertFails(
      setDoc(doc(db, 'Users', 'uid-new'), { role: 'hiring-manager', name: 'New' })
    );
  });

  it('an admin may create another user doc with any role', async () => {
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Users', 'uid-new'), { role: 'recruiter', name: 'New' })
    );
  });

  it('a non-admin may not create a document at someone else’s uid', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      setDoc(doc(db, 'Users', 'uid-someone-else'), { role: 'candidate', name: 'X' })
    );
  });
});

// ── S2 — any candidate can read every other candidate's PII and CV ─────
describe('Users read (S2 — candidate PII and CV leak)', () => {
  it('a candidate may read their own Users doc', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(getDoc(doc(db, 'Users', CANDIDATE)));
  });

  it('a candidate may NOT read another candidate’s Users doc', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDoc(doc(db, 'Users', CANDIDATE2)));
  });

  it('a candidate may NOT read a recruiter’s Users doc', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDoc(doc(db, 'Users', RECRUITER)));
  });

  it('a recruiter may read a candidate’s Users doc', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDoc(doc(db, 'Users', CANDIDATE)));
  });

  it('a signed-out user may NOT read any Users doc', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'Users', CANDIDATE)));
  });
});

// ── S3 — deactivation is cosmetic ───────────────────────────────────────
describe('Deactivation (S3 — isActive gating)', () => {
  it('an inactive recruiter may NOT read Applications', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'Users', RECRUITER), { status: 'inactive' });
    });
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(getDoc(doc(db, 'Applications', APP)));
  });

  it('an inactive recruiter may still read their own Users doc (deliberate exception)', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'Users', RECRUITER), { status: 'inactive' });
    });
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDoc(doc(db, 'Users', RECRUITER)));
  });

  it('an inactive candidate may NOT create an Application', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'Users', CANDIDATE2), { status: 'inactive' });
    });
    const db = testEnv.authenticatedContext(CANDIDATE2).firestore();
    await assertFails(
      setDoc(doc(db, 'Applications', 'APP-NEW'), {
        jobId: 'JOB-TEST-9001',
        candidateId: CANDIDATE2,
        candidateName: 'X',
        status: 'applied',
        consentGiven: true,
      })
    );
  });

  // The backward-compatibility case. RECRUITER was seeded above with no
  // `status` field at all — accounts created before this field existed must
  // keep working exactly as if they were active.
  it('a user with no status field at all behaves exactly as active', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDoc(doc(db, 'Applications', APP)));
  });
});

// ── SEC-3 M2 / M3: own Users doc, never role or status (matrix §6 #1) ──
describe('SEC-3 M2: own Users doc, not role and not status', () => {
  it('M2 allow: a candidate may edit their own profile fields', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(updateDoc(doc(db, 'Users', CANDIDATE), { phone: '0700000000' }));
  });

  it('M2 allow: a staff member may edit their own name', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertSucceeds(updateDoc(doc(db, 'Users', PANEL1), { name: 'Panel One Renamed' }));
  });

  it('M2 deny: a deactivated user may NOT reactivate themselves', async () => {
    for (const uid of [CANDIDATE, RECRUITER, PANEL1]) {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'Users', uid), { status: 'inactive' });
      });
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(updateDoc(doc(db, 'Users', uid), { status: 'active' }));
      await assertFails(updateDoc(doc(db, 'Users', uid), { status: deleteField() }));
    }
  });

  it('M2 deny: an active user may NOT write their own status either (no deactivate-then-add-field trick)', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(updateDoc(doc(db, 'Users', RECRUITER), { status: 'active' }));
  });

  it('M2 deny: a user may NOT change their own role', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(updateDoc(doc(db, 'Users', PANEL1), { role: 'admin' }));
  });

  it('M3 allow: an admin may deactivate and reactivate another account', async () => {
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertSucceeds(updateDoc(doc(db, 'Users', RECRUITER), { status: 'inactive' }));
    await assertSucceeds(updateDoc(doc(db, 'Users', RECRUITER), { status: 'active' }));
  });

  it('M3 deny: a recruiter may NOT edit another user\'s doc', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(updateDoc(doc(db, 'Users', PANEL1), { status: 'inactive' }));
  });
});

// ── S4 — JobAlerts has no match block ───────────────────────────────────
describe('JobAlerts (S4 — missing match block)', () => {
  it('a candidate may create JobAlerts/{own uid}', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'JobAlerts', CANDIDATE), { subscribedAt: '2026-10-03' })
    );
  });

  it('a candidate may NOT create JobAlerts/{another uid}', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      setDoc(doc(db, 'JobAlerts', CANDIDATE2), { subscribedAt: '2026-10-03' })
    );
  });

  it('a recruiter may list the whole JobAlerts collection', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDocs(collection(db, 'JobAlerts')));
  });

  it('a candidate may NOT list the whole JobAlerts collection', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDocs(collection(db, 'JobAlerts')));
  });
});

// ── AuditLog regression (F8) — already fixed, guarded against regressing ──
describe('AuditLog (F8 regression)', () => {
  it('a user may create an audit entry with their own actorId', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(
      addDoc(collection(db, 'AuditLog'), {
        actorId: RECRUITER,
        actorName: 'Recruiter',
        action: 'update',
        entity: 'Application',
        entityId: APP,
        detail: 'x',
      })
    );
  });

  it('a user may NOT create an audit entry with a forged actorId', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(
      addDoc(collection(db, 'AuditLog'), {
        actorId: ADMIN,
        actorName: 'Admin',
        action: 'update',
        entity: 'Application',
        entityId: APP,
        detail: 'forged',
      })
    );
  });

  it('a candidate may create an audit entry for their own action (apply)', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      addDoc(collection(db, 'AuditLog'), {
        actorId: CANDIDATE,
        actorName: 'Candidate',
        action: 'apply',
        entity: 'Application',
        entityId: APP,
        detail: 'x',
      })
    );
  });

  it('an admin may read the AuditLog collection', async () => {
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertSucceeds(getDocs(collection(db, 'AuditLog')));
  });

  it('a non-admin may NOT read the AuditLog collection', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(getDocs(collection(db, 'AuditLog')));
  });

  it('nobody, including admin, may update or delete an existing audit entry', async () => {
    let entryId = '';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await addDoc(collection(ctx.firestore(), 'AuditLog'), {
        actorId: RECRUITER,
        actorName: 'Recruiter',
        action: 'update',
        entity: 'Application',
        entityId: APP,
        detail: 'x',
      });
      entryId = ref.id;
    });
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertFails(updateDoc(doc(db, 'AuditLog', entryId), { detail: 'edited' }));
    await assertFails(deleteDoc(doc(db, 'AuditLog', entryId)));
  });
});

// ── F0 §0 — Notifications create was an open relay ──────────────────────
describe('Notifications create (F0 §0 — open relay)', () => {
  it('a candidate may create a notification addressed to themselves', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE,
        title: 'x',
        body: 'x',
        type: 'application-received',
        createdById: CANDIDATE,
      })
    );
  });

  // The open relay this rule exists to close: before this fix, any signed-in
  // candidate could plant a Notifications doc addressed to someone else.
  it('a candidate may NOT create a notification addressed to another user', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE2,
        title: 'x',
        body: 'x',
        type: 'general',
        createdById: CANDIDATE,
      })
    );
  });

  it('a candidate may NOT forge createdById as someone else, even when userId is their own', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE,
        title: 'x',
        body: 'x',
        type: 'general',
        createdById: ADMIN,
      })
    );
  });

  // Acceptance criterion 7, second half: the rule only controls WHO a
  // non-staff write is addressed to by uid. An arbitrary `email` field is
  // allowed through at this layer — the future sender (F0b) is what ignores
  // it and resolves the real address itself, never trusting a client-
  // supplied email from a non-staff creator.
  it('a candidate may write an arbitrary email field onto their own notification (the sender ignores it, not this rule)', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE,
        email: 'someone-else@example.com',
        title: 'x',
        body: 'x',
        type: 'general',
        createdById: CANDIDATE,
      })
    );
  });

  it('staff may create a notification addressed to any user', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE,
        title: 'x',
        body: 'x',
        type: 'status-update',
        createdById: RECRUITER,
      })
    );
  });

  it('a signed-out user may NOT create a notification', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      addDoc(collection(db, 'Notifications'), {
        userId: CANDIDATE,
        title: 'x',
        body: 'x',
        type: 'general',
        createdById: CANDIDATE,
      })
    );
  });
});

// ── BioData read — null `resource` on a not-yet-submitted document ──────
describe('BioData read (clean negative, not a thrown error)', () => {
  it('a candidate checking their own not-yet-submitted bio-data gets a clean negative', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    const snap = await assertSucceeds(getDoc(doc(db, 'BioData', APP)));
    expect(snap.exists()).toBe(false);
  });

  it('a candidate may read their own existing bio-data', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'BioData', APP), {
        candidateId: CANDIDATE,
        applicationId: APP,
      });
    });
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    const snap = await assertSucceeds(getDoc(doc(db, 'BioData', APP)));
    expect(snap.exists()).toBe(true);
  });

  // Regression guard: the null-resource fix must not widen access to a
  // real document belonging to someone else.
  it('a different candidate may NOT read that bio-data once it exists', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'BioData', APP), {
        candidateId: CANDIDATE,
        applicationId: APP,
      });
    });
    const db = testEnv.authenticatedContext(CANDIDATE2).firestore();
    await assertFails(getDoc(doc(db, 'BioData', APP)));
  });

  it('staff may read bio-data that does not exist yet', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    const snap = await assertSucceeds(getDoc(doc(db, 'BioData', APP)));
    expect(snap.exists()).toBe(false);
  });
});

// ── Offers — respondToOffer's notification moved server-side ────────────
describe('Offers (candidate response notification moved to a Cloud Function)', () => {
  const OFFER = 'OFFER-TEST-01';

  const seedOffer = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Offers', OFFER), {
        applicationId: APP,
        jobId: 'JOB-TEST-9001',
        jobTitle: 'Research Data Analyst',
        candidateId: CANDIDATE,
        candidateName: 'Asha Wanjiru',
        candidateEmail: 'asha@example.com',
        status: 'sent',
        createdById: RECRUITER,
        createdByName: 'Recruiter',
      });
    });

  // Regression guard: offerService.createOffer always writes `notes`. An I3
  // edit to the identical-looking Interviews create rule once also matched
  // this block and refused it; nothing caught it until this test.
  it('staff may create an offer that carries notes', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Offers', 'OFFER-TEST-NOTES'), {
        // SEC-3 M28: a pending offer names an HM or admin approver.
        applicationId: APP, candidateId: CANDIDATE, status: 'pending-approval', approverId: PANEL1, notes: 'Start in March', salary: 1,
      })
    );
  });

  // This is deliberately denied, same as the general open-relay case above —
  // a non-staff client still cannot address a notification to someone else.
  // respondToOffer used to do exactly this (addressed to offer.createdById)
  // and relied on it succeeding; it was silently broken by the F0 §0 fix.
  // The replacement is notifyOfferResponse (functions/offerNotifications.js),
  // a Cloud Function using the Admin SDK, which bypasses this rule entirely.
  // A future reader must not see this test pass and conclude the
  // notification doesn't need to exist anywhere — it does, just not here.
  it('a candidate may NOT notify the offer owner directly — delivery is server-side now', async () => {
    await seedOffer();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      addDoc(collection(db, 'Notifications'), {
        userId: RECRUITER,
        title: 'Offer accepted',
        body: 'x',
        type: 'offer',
        createdById: CANDIDATE,
      })
    );
  });

  it('a candidate may flip their own sent offer to accepted, setting respondedByCandidate in the same write', async () => {
    await seedOffer();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      updateDoc(doc(db, 'Offers', OFFER), {
        status: 'accepted',
        respondedByCandidate: true,
        updatedAt: new Date(),
      })
    );
  });

  // Regression guard: adding respondedByCandidate to the allowed field list
  // must not accidentally widen it further — any other field in the same
  // write is still denied.
  it('a candidate may NOT smuggle another field in alongside status and respondedByCandidate', async () => {
    await seedOffer();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      updateDoc(doc(db, 'Offers', OFFER), {
        status: 'accepted',
        respondedByCandidate: true,
        salary: '999999',
        updatedAt: new Date(),
      })
    );
  });
});

// ── Interviews/{id}/scores — G6, the identical ratings race, in a new place ──
describe('Interviews/{id}/scores (G6 — panel score subcollection)', () => {
  const INTERVIEW = 'INTERVIEW-TEST-01';

  const panelScore = (panelistId: string, score: unknown) => ({
    panelistId,
    panelistName: 'Panel',
    score,
  });

  const seedInterview = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Interviews', INTERVIEW), {
        applicationId: APP,
        jobId: 'JOB-TEST-9001',
        jobTitle: 'Research Data Analyst',
        candidateId: CANDIDATE,
        candidateName: 'Asha Wanjiru',
        candidateEmail: 'asha@example.com',
        scheduledAt: new Date().toISOString(),
        panel: [{ id: PANEL1, name: 'Panel One' }, { id: PANEL2, name: 'Panel Two' }],
        panelIds: [PANEL1, PANEL2],
        status: 'scheduled',
      });
    });

  // Every test needs the parent: since I3.1 the score rule get()s it, and a
  // missing parent denies every write, which would make each "may NOT" test
  // below pass whatever its own condition says (audit finding, I3).
  beforeEach(seedInterview);

  it('a panellist may write their own score', async () => {
    await seedInterview();
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL1), panelScore(PANEL1, 85))
    );
  });

  // The identical race recordPanelScore used to lose: two panellists each
  // writing the whole array from their own stale copy, second write wins. A
  // panellist-id-keyed document makes that impossible by construction.
  it('a panellist may NOT write at another panellist id', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL2), panelScore(PANEL2, 85))
    );
  });

  it('the document id and the panelistId field must agree', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL1), panelScore(PANEL2, 85))
    );
  });

  it('rejects a score below 0', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL1), panelScore(PANEL1, -1))
    );
  });

  it('rejects a score above 100', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL1), panelScore(PANEL1, 101))
    );
  });

  it('rejects a score that is a string', async () => {
    const db = testEnv.authenticatedContext(PANEL1).firestore();
    await assertFails(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL1), panelScore(PANEL1, '85'))
    );
  });

  // The second reason to prefer a subcollection over a transaction on the
  // parent array: it is never returned by a read of the parent document, so
  // the candidate's own-Interview read (allowed, for their schedule) cannot
  // also hand them the panel's scores the way the old array field did.
  it('a candidate may NOT read the scores subcollection of their own interview', async () => {
    await seedInterview();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDocs(collection(db, 'Interviews', INTERVIEW, 'scores')));
  });

  it('a candidate may still read the parent Interview document itself', async () => {
    await seedInterview();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(getDoc(doc(db, 'Interviews', INTERVIEW)));
  });
});

// ── INT-3 (I3.1): only active panel members may score ───────────────────
describe('INT-3: Interviews/{id}/scores, active panel only (I3.1)', () => {
  const INTERVIEW = 'INTERVIEW-I3-PANEL';
  const LEGACY = 'INTERVIEW-I3-LEGACY';
  const score = (panelistId: string, value: number) => ({ panelistId, panelistName: 'Panel', score: value, comments: '' });
  const scoreDoc = (uid: string, interviewId: string, panelistId: string) =>
    doc(testEnv.authenticatedContext(uid).firestore(), 'Interviews', interviewId, 'scores', panelistId);

  // PANEL1 is on the panel; PANEL2 was on it, scored, and was removed.
  const seed = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const parent = {
        applicationId: APP, jobId: 'JOB-TEST-9001', jobTitle: 'Research Data Analyst', candidateId: CANDIDATE,
        candidateName: 'Asha Wanjiru', scheduledAt: '2027-06-15T10:00', status: 'scheduled',
      };
      await setDoc(doc(db, 'Interviews', INTERVIEW), { ...parent, panel: [{ id: PANEL1, name: 'Panel One' }], panelIds: [PANEL1] });
      await setDoc(doc(db, 'Interviews', INTERVIEW, 'scores', PANEL2), score(PANEL2, 55));
      // Created before I3: panel but no panelIds.
      await setDoc(doc(db, 'Interviews', LEGACY), { ...parent, panel: [{ id: PANEL1, name: 'Panel One' }] });
    });

  it('INT-3: a panelist may write and then change their own score', async () => {
    await seed();
    await assertSucceeds(setDoc(scoreDoc(PANEL1, INTERVIEW, PANEL1), score(PANEL1, 70)));
    await assertSucceeds(setDoc(scoreDoc(PANEL1, INTERVIEW, PANEL1), score(PANEL1, 75)));
  });

  it('INT-3: a staff member who is not on the panel may NOT score', async () => {
    await seed();
    await assertFails(setDoc(scoreDoc(RECRUITER, INTERVIEW, RECRUITER), score(RECRUITER, 70)));
    await assertFails(setDoc(scoreDoc(ADMIN, INTERVIEW, ADMIN), score(ADMIN, 70)));
  });

  it('INT-3: a removed panelist may NOT change, delete or re-create their old score', async () => {
    await seed();
    await assertFails(setDoc(scoreDoc(PANEL2, INTERVIEW, PANEL2), score(PANEL2, 99)));
    await assertFails(deleteDoc(scoreDoc(PANEL2, INTERVIEW, PANEL2)));
    // ...and their score is still there for staff to read.
    await assertSucceeds(getDoc(scoreDoc(RECRUITER, INTERVIEW, PANEL2)));
  });

  it('INT-3: a removed panelist with no score may NOT write a new one', async () => {
    await seed();
    await testEnv.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), 'Interviews', INTERVIEW, 'scores', PANEL2)));
    await assertFails(setDoc(scoreDoc(PANEL2, INTERVIEW, PANEL2), score(PANEL2, 60)));
  });

  it('INT-3: nobody writes another uid\'s score document, panel member or admin', async () => {
    await seed();
    await assertFails(setDoc(scoreDoc(PANEL1, INTERVIEW, PANEL2), score(PANEL2, 10)));
    await assertFails(setDoc(scoreDoc(ADMIN, INTERVIEW, PANEL1), score(PANEL1, 10)));
  });

  it('INT-3: an interview with no panelIds (pre-I3) still lets staff score their own document', async () => {
    await seed();
    await assertSucceeds(setDoc(scoreDoc(RECRUITER, LEGACY, RECRUITER), score(RECRUITER, 65)));
    await assertFails(setDoc(scoreDoc(RECRUITER, LEGACY, PANEL1), score(PANEL1, 65)));
  });

  // Audit I3 #2: panelIds is what the score rule trusts, so it cannot be
  // edited around: not out of step with panel, not deleted, not self-added.
  const parentRef = (uid: string) => doc(testEnv.authenticatedContext(uid).firestore(), 'Interviews', INTERVIEW);
  const p1 = { id: PANEL1, name: 'Panel One' };
  const p2 = { id: PANEL2, name: 'Panel Two' };
  const rec = { id: RECRUITER, name: 'Recruiter' };

  it('INT-3: a staff member may NOT add themselves to the panel, so cannot then score', async () => {
    await seed();
    // panelIds alone (the auditor's probe), or both fields together.
    await assertFails(updateDoc(parentRef(RECRUITER), { panelIds: arrayUnion(RECRUITER) }));
    await assertFails(updateDoc(parentRef(RECRUITER), { panel: [p1, rec], panelIds: [PANEL1, RECRUITER] }));
    await assertFails(setDoc(scoreDoc(RECRUITER, INTERVIEW, RECRUITER), score(RECRUITER, 70)));
  });

  it('INT-3: a removed panelist may NOT re-add themselves', async () => {
    await seed();
    await assertFails(updateDoc(parentRef(PANEL2), { panel: [p1, p2], panelIds: [PANEL1, PANEL2] }));
  });

  it('INT-3: panelIds cannot be deleted or edited out of step with panel', async () => {
    await seed();
    await assertFails(updateDoc(parentRef(RECRUITER), { panelIds: deleteField() }));
    await assertFails(updateDoc(parentRef(RECRUITER), { panelIds: [PANEL1, PANEL2] })); // panel still has one member
    await assertFails(updateDoc(parentRef(RECRUITER), { panel: [p1, p2] }));
    await assertFails(updateDoc(parentRef(RECRUITER), { panel: [p1, p2], panelIds: 'x' }));
  });

  // SEC-3 M21 (I5): only recruiters and admins edit panels now; an HM on
  // the panel no longer removes themselves (tests/sec3-rules.test.ts M21).
  it('INT-3: someone else (recruiter or admin) may add or remove a panel member', async () => {
    await seed();
    await assertSucceeds(updateDoc(parentRef(RECRUITER), { panel: [p1, p2], panelIds: [PANEL1, PANEL2] }));
    await assertSucceeds(updateDoc(parentRef(ADMIN), { panel: [p1], panelIds: [PANEL1] }));
    // ...and the scheduler may put themselves on a panel when creating the interview.
    await assertSucceeds(
      setDoc(doc(testEnv.authenticatedContext(RECRUITER).firestore(), 'Interviews', 'INTERVIEW-I3-SELF'), {
        candidateId: CANDIDATE, status: 'scheduled', panel: [rec], panelIds: [RECRUITER],
      })
    );
  });

  it('INT-3: a new interview must carry panelIds matching its panel', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(setDoc(doc(db, 'Interviews', 'INTERVIEW-I3-NOIDS'), { candidateId: CANDIDATE, status: 'scheduled', panel: [p1] }));
    await assertFails(
      setDoc(doc(db, 'Interviews', 'INTERVIEW-I3-MISMATCH'), { candidateId: CANDIDATE, status: 'scheduled', panel: [p1], panelIds: [] })
    );
  });

  it('INT-3: candidates still cannot read scores', async () => {
    await seed();
    await assertFails(getDocs(collection(testEnv.authenticatedContext(CANDIDATE).firestore(), 'Interviews', INTERVIEW, 'scores')));
  });
});

// ── Interviews/{id}/staff/details — I3.0, staff-only interview fields ─────
describe('Interviews/{id}/staff/details (I3.0 — staff-only questions, notes, result)', () => {
  const INTERVIEW = 'INTERVIEW-I3-STAFF';
  const details = { questions: ['Walk us through a survey you cleaned'], notes: 'Strong on R', result: 'recommended' };

  const seed = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'Interviews', INTERVIEW), {
        applicationId: APP,
        jobId: 'JOB-TEST-9001',
        jobTitle: 'Research Data Analyst',
        candidateId: CANDIDATE,
        candidateName: 'Asha Wanjiru',
        scheduledAt: '2027-06-15T10:00',
        panel: [{ id: PANEL1, name: 'Panel One' }],
        panelIds: [PANEL1],
        status: 'scheduled',
      });
      await setDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'details'), details);
    });

  it('a candidate may still read their own Interview document', async () => {
    await seed();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(getDoc(doc(db, 'Interviews', INTERVIEW)));
  });

  it('a candidate may NOT read staff/details of their own interview', async () => {
    await seed();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(getDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'details')));
    await assertFails(getDocs(collection(db, 'Interviews', INTERVIEW, 'staff')));
  });

  it('a candidate may NOT write staff/details', async () => {
    await seed();
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(setDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'details'), { notes: 'hired me' }));
  });

  it('staff may read staff/details', async () => {
    await seed();
    for (const uid of [ADMIN, RECRUITER, PANEL2]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertSucceeds(getDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'details')));
    }
  });

  // Audit I3 #1: the move is enforced, not a convention. A pre-I3 browser tab
  // would otherwise write these back onto the parent the candidate reads.
  it('staff may NOT create an interview with questions, notes, result or scores on the parent', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    const parent = { candidateId: CANDIDATE, status: 'scheduled', panel: [], panelIds: [] };
    await assertSucceeds(setDoc(doc(db, 'Interviews', 'INTERVIEW-I3-CREATE-OK'), parent));
    for (const [field, value] of [['questions', ['Q']], ['notes', 'n'], ['result', 'recommended'], ['scores', []]] as const) {
      await assertFails(setDoc(doc(db, 'Interviews', `INTERVIEW-I3-CREATE-${field}`), { ...parent, [field]: value }));
    }
  });

  it('staff may NOT put questions, notes, result or scores back on the parent', async () => {
    await seed();
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    const ref = doc(db, 'Interviews', INTERVIEW);
    await assertSucceeds(updateDoc(ref, { status: 'completed' })); // positive control
    await assertFails(updateDoc(ref, { questions: ['Q1 secret'] }));
    await assertFails(updateDoc(ref, { notes: 'weak', result: 'not-recommended' }));
    await assertFails(updateDoc(ref, { scores: [{ panelistId: PANEL1, score: 10 }] }));
    await assertFails(updateDoc(doc(testEnv.authenticatedContext(ADMIN).firestore(), 'Interviews', INTERVIEW), { result: 'recommended' }));
  });

  it('staff may still edit an unmigrated interview that has the old fields, and may remove them', async () => {
    await testEnv.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), 'Interviews', 'INTERVIEW-I3-OLD'), {
        candidateId: CANDIDATE, status: 'scheduled', panel: [], questions: ['Old Q'], notes: 'old', scores: [],
      })
    );
    const ref = doc(testEnv.authenticatedContext(RECRUITER).firestore(), 'Interviews', 'INTERVIEW-I3-OLD');
    await assertSucceeds(updateDoc(ref, { status: 'cancelled' }));
    await assertFails(updateDoc(ref, { questions: ['Changed'] }));
    await assertSucceeds(updateDoc(ref, { questions: deleteField() }));
  });

  it('staff may write staff/details, and only that document id', async () => {
    await seed();
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'details'), { result: 'on-hold', notes: 'Second round' }, { merge: true })
    );
    await assertFails(setDoc(doc(db, 'Interviews', INTERVIEW, 'staff', 'other'), { notes: 'x' }));
  });
});

// ── Interviews candidate response — I2.5 (C19) ─────────────────────────
describe('Interviews candidate response (I2.5, C19)', () => {
  const INTERVIEW = 'INTERVIEW-I2-RESPONSE';

  const seed = (status = 'scheduled', candidateId = CANDIDATE) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Interviews', INTERVIEW), {
        applicationId: APP,
        jobId: 'JOB-TEST-9001',
        jobTitle: 'Research Data Analyst',
        candidateId,
        candidateName: 'Asha Wanjiru',
        candidateEmail: 'asha@example.com',
        scheduledAt: '2027-06-15T10:00',
        durationMinutes: 60,
        mode: 'video',
        panel: [{ id: PANEL1, name: 'Panel One' }],
        questions: [],
        scores: [],
        status,
        scheduledById: RECRUITER,
        scheduledByName: 'Recruiter',
        candidateResponse: 'pending',
        declineReason: '',
      });
    });

  const respond = (uid: string, data: Record<string, unknown>) =>
    updateDoc(doc(testEnv.authenticatedContext(uid).firestore(), 'Interviews', INTERVIEW), data);

  it('a candidate may confirm their own scheduled interview', async () => {
    await seed();
    await assertSucceeds(
      respond(CANDIDATE, { candidateResponse: 'confirmed', respondedAt: serverTimestamp(), declineReason: '' })
    );
  });

  it('a candidate may decline their own scheduled interview with a reason', async () => {
    await seed();
    await assertSucceeds(
      respond(CANDIDATE, { candidateResponse: 'declined', respondedAt: serverTimestamp(), declineReason: 'Travelling that week' })
    );
  });

  it('a candidate may NOT change scheduledAt, even alongside a valid response', async () => {
    await seed();
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'confirmed', respondedAt: serverTimestamp(), scheduledAt: '2027-06-16T10:00' })
    );
    await assertFails(respond(CANDIDATE, { scheduledAt: '2027-06-16T10:00' }));
  });

  it('a candidate may NOT change status', async () => {
    await seed();
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'declined', respondedAt: serverTimestamp(), status: 'cancelled' })
    );
    await assertFails(respond(CANDIDATE, { status: 'completed' }));
  });

  it('a candidate may NOT respond on someone else\'s interview', async () => {
    await seed('scheduled', CANDIDATE2);
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'confirmed', respondedAt: serverTimestamp(), declineReason: '' })
    );
  });

  it('a candidate may NOT respond once the interview is completed', async () => {
    await seed('completed');
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'confirmed', respondedAt: serverTimestamp(), declineReason: '' })
    );
  });

  it('a candidate may NOT respond once the interview is cancelled', async () => {
    await seed('cancelled');
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'declined', respondedAt: serverTimestamp(), declineReason: '' })
    );
  });

  it('only confirmed or declined, with the server time and a bounded reason', async () => {
    await seed();
    await assertFails(respond(CANDIDATE, { candidateResponse: 'pending', respondedAt: serverTimestamp() }));
    await assertFails(respond(CANDIDATE, { candidateResponse: 'maybe', respondedAt: serverTimestamp() }));
    await assertFails(respond(CANDIDATE, { candidateResponse: 'confirmed', respondedAt: new Date('2020-01-01') }));
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'declined', respondedAt: serverTimestamp(), declineReason: 'x'.repeat(1001) })
    );
    await assertFails(
      respond(CANDIDATE, { candidateResponse: 'declined', respondedAt: serverTimestamp(), declineReason: 42 })
    );
  });

  it('a candidate still may NOT create an interview', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(setDoc(doc(db, 'Interviews', 'INTERVIEW-I2-NEW'), { candidateId: CANDIDATE, status: 'scheduled' }));
  });

  it('staff may still update the interview itself', async () => {
    await seed();
    await assertSucceeds(respond(RECRUITER, { scheduledAt: '2027-06-16T10:00', status: 'cancelled' }));
  });

  // The response notification tells the panel "the candidate confirmed";
  // a staff write would forge that.
  it('staff may NOT write the candidate response fields', async () => {
    await seed();
    await assertFails(respond(RECRUITER, { candidateResponse: 'confirmed', respondedAt: serverTimestamp() }));
    await assertFails(respond(PANEL1, { candidateResponse: 'declined', respondedAt: serverTimestamp(), declineReason: 'x' }));
    await assertFails(respond(ADMIN, { declineReason: 'edited by staff' }));
  });
});

// ── Skills taxonomy (candidate-matching spec §2.1, step 1) ──────────────
describe('Skills', () => {
  it('staff may read the Skills collection', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDocs(collection(db, 'Skills')));
  });

  it('a candidate may read the Skills collection (the profile typeahead needs it)', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(getDocs(collection(db, 'Skills')));
  });

  it('a deactivated user may NOT read the Skills collection', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'Users', CANDIDATE2), { status: 'inactive' });
    });
    const db = testEnv.authenticatedContext(CANDIDATE2).firestore();
    await assertFails(getDocs(collection(db, 'Skills')));
  });

  it('an admin may create a skill', async () => {
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertSucceeds(addDoc(collection(db, 'Skills'), { name: 'JavaScript', active: true }));
  });

  it('a non-admin staff member may NOT create a skill', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(addDoc(collection(db, 'Skills'), { name: 'JavaScript', active: true }));
  });

  it('an admin may deactivate a skill', async () => {
    let skillId = '';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await addDoc(collection(ctx.firestore(), 'Skills'), { name: 'Python', active: true });
      skillId = ref.id;
    });
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertSucceeds(updateDoc(doc(db, 'Skills', skillId), { active: false }));
  });

  it('a non-admin staff member may NOT update a skill', async () => {
    let skillId = '';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await addDoc(collection(ctx.firestore(), 'Skills'), { name: 'Python', active: true });
      skillId = ref.id;
    });
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertFails(updateDoc(doc(db, 'Skills', skillId), { active: false }));
  });
});

// ── Match scoring import discipline (candidate-matching spec §3.4) ──────
// Compute-on-read means there is no stored matchScore document for a rule
// to protect — the inputs (public job requirements, the candidate's own
// profile) are each independently readable by the candidate anyway, so
// the real control is architectural: nobody imports src/lib/matching from
// a candidate-facing file. A rule can't enforce that; this sweep can, the
// same way the coverage sweep below enforces a different convention by
// scanning src/ instead of trusting a comment.
describe('Match scoring import discipline', () => {
  it('no candidate-facing file imports the match scoring module', () => {
    const files = execSync('git ls-files src', { encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.(ts|tsx)$/.test(f) && f.trim().length > 0);

    // Everything under src/pages/candidate/ — which already covers
    // JobBoard.tsx, JobDetail.tsx and ApplicationForm.tsx by name, plus
    // whatever the next candidate page turns out to be called.
    const candidateFacing = files.filter((f) => f.startsWith('src/pages/candidate/'));

    const offenders = candidateFacing.filter((f) => {
      const text = readFileSync(f, 'utf8');
      return /from\s+['"][^'"]*\/matching['"]/.test(text);
    });

    expect(
      offenders,
      `Candidate-facing files importing the match scoring module: ${offenders.join(', ') || '(none)'}`
    ).toEqual([]);
  });
});

// ── Sweep: the control that stops instance seven ────────────────────────
// ── Users/{uid}/appliedJobs — G2, one application per job (row 4.7) ──────
describe('Users/{uid}/appliedJobs (G2 — duplicate application guard)', () => {
  const JOB_ID = 'JOB-TEST-9001';

  it('a candidate may create their own appliedJobs guard document', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      })
    );
  });

  // The actual G2 guarantee: a second submission's guard write targets a
  // document that already exists, which Firestore classifies as `update`
  // regardless of which SDK method the client calls — denied by the same
  // rule that allowed the first one.
  it('a second application for the same job is denied (create became update)', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      });
    });
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      setDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: 'APP-TEST-DUPLICATE',
        appliedAt: new Date(),
      })
    );
  });

  it('a candidate may NOT create a guard document under another candidate\'s uid', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(
      setDoc(doc(db, 'Users', CANDIDATE2, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      })
    );
  });

  it('a candidate may read their own guard document', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      });
    });
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertSucceeds(getDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID)));
  });

  it('staff may read a candidate\'s guard document', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      });
    });
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(getDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID)));
  });

  it('nobody may update or delete a guard document, not even the owning candidate', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'Users', CANDIDATE, 'appliedJobs', JOB_ID), {
        applicationId: APP,
        appliedAt: new Date(),
      });
    });
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(updateDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID), { applicationId: 'x' }));
    await assertFails(deleteDoc(doc(db, 'Users', CANDIDATE, 'appliedJobs', JOB_ID)));
  });
});

// SEC-1 (row traceability v2) — "No amendments/deletions of applications
// by the applicant." The app has no edit/delete control for this on the
// candidate side, but absence of a UI control is not evidence the rule
// denies the write — this is the direct rule-layer assertion that was
// missing (docs/traceability-v2.md flagged it explicitly).
describe('Applications update/delete (SEC-1 — candidate cannot amend or delete)', () => {
  it('the owning candidate cannot update their own application', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(updateDoc(doc(db, 'Applications', APP), { prescreenScore: 999 }));
  });

  it('the owning candidate cannot delete their own application', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE).firestore();
    await assertFails(deleteDoc(doc(db, 'Applications', APP)));
  });

  it('a different candidate cannot update or delete it either', async () => {
    const db = testEnv.authenticatedContext(CANDIDATE2).firestore();
    await assertFails(updateDoc(doc(db, 'Applications', APP), { prescreenScore: 999 }));
    await assertFails(deleteDoc(doc(db, 'Applications', APP)));
  });

  it('staff CAN update it — the denial above is candidate-specific, not a blanket lockout', async () => {
    const db = testEnv.authenticatedContext(RECRUITER).firestore();
    await assertSucceeds(updateDoc(doc(db, 'Applications', APP), { status: 'shortlisted' }));
  });

  it('even staff cannot delete it — delete is unconditionally denied', async () => {
    const db = testEnv.authenticatedContext(ADMIN).firestore();
    await assertFails(deleteDoc(doc(db, 'Applications', APP)));
  });
});

// ── ProfileShares (I4.3, LL-9): written by the shareCandidateProfiles function only ──
describe('ProfileShares (I4.3 — Send via Autumhire record)', () => {
  const SHARE = 'share-test-1';
  const record = { applicationIds: [APP], recipients: ['panel@example.com'], emailStatus: 'skipped', sharedById: RECRUITER };

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'ProfileShares', SHARE), record);
    });
  });

  it('staff may read a share record', async () => {
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext(RECRUITER).firestore(), 'ProfileShares', SHARE)));
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext(PANEL1).firestore(), 'ProfileShares', SHARE)));
  });

  it('a candidate may NOT read a share record, even one about their own application', async () => {
    await assertFails(getDoc(doc(testEnv.authenticatedContext(CANDIDATE).firestore(), 'ProfileShares', SHARE)));
  });

  it('no client may create, change or delete a share record, admin included', async () => {
    for (const uid of [ADMIN, RECRUITER, CANDIDATE]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(setDoc(doc(db, 'ProfileShares', `forged-${uid}`), { ...record, sharedById: uid }));
      await assertFails(updateDoc(doc(db, 'ProfileShares', SHARE), { emailStatus: 'sent' }));
      await assertFails(deleteDoc(doc(db, 'ProfileShares', SHARE)));
    }
  });
});

describe('Rule coverage sweep', () => {
  it('every top-level collection written anywhere in src/ has a match block in firestore.rules', () => {
    const rulesText = readFileSync('firestore.rules', 'utf8');
    const ruledCollections = new Set(
      [...rulesText.matchAll(/match\s+\/([A-Za-z0-9_]+)\/\{/g)].map((m) => m[1])
    );

    const files = execSync('git ls-files src', { encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.(ts|tsx)$/.test(f) && f.trim().length > 0);

    const writtenCollections = new Set<string>();
    for (const file of files) {
      const text = readFileSync(file, 'utf8');

      // Local `const X = 'CollectionName';` aliases — this codebase's
      // convention (e.g. `const COL = 'Applications';`) means most calls
      // pass an identifier, not a literal, as the collection name.
      const localConsts = new Map<string, string>();
      for (const m of text.matchAll(/const\s+([A-Za-z_]\w*)\s*=\s*['"]([A-Za-z0-9_]+)['"]/g)) {
        localConsts.set(m[1], m[2]);
      }

      // `collection(db, <X>` / `doc(db, <X>` where <X> is a quoted literal
      // or a bare identifier resolved against the local consts above.
      const callPattern = /\b(?:collection|doc)\(\s*db\s*,\s*(['"]([A-Za-z0-9_]+)['"]|[A-Za-z_]\w*)/g;
      for (const m of text.matchAll(callPattern)) {
        const literal = m[2];
        if (literal) {
          writtenCollections.add(literal);
        } else {
          const resolved = localConsts.get(m[1]);
          if (resolved) writtenCollections.add(resolved);
        }
      }
    }

    const missing = [...writtenCollections].filter((c) => !ruledCollections.has(c)).sort();
    expect(
      missing,
      `Collections written in src/ with no firestore.rules match block: ${missing.join(', ') || '(none)'}`
    ).toEqual([]);
  });
});
