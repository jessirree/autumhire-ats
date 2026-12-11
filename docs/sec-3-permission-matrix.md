# SEC-3 permission matrix (Wave I, batch I5, stage A)

Written 2026-12-10. Trace only: no rules, functions or app code changed. Stage B
implements whatever Maina approves here.

Sources read: `CLAUDE.md`, `docs/wave-i-brief.md` §1 and §6, `docs/STATUS.md`,
`firestore.rules` (389 lines, as of b0c71a1), `storage.rules`, `functions/*.js`,
every write in `src/services/*` and the pages that call them,
`RECRUITMENT SYSTEM REQUIREMENTS.docx.md`, `docs/requirements-source.md`.

**How roles are checked today.** `firestore.rules` reads the role from the
`Users/{uid}` document (`userDoc().role`, :21) and requires `status != 'inactive'`
(`isActive()`, :17). `isStaff()` (:31) is admin, recruiter or hiring-manager.
`storage.rules` and the callable functions read the `role` custom claim instead
(`storage.rules:13`, kept in step by `syncUserRoleClaim`, `functions/index.js:26`).
The rules only ever ask "staff or not"; except for admin-only configuration
collections, they never tell a recruiter from a hiring manager.

---

## 1. Requirements this matrix rests on

The requirements doc says very little about who does what. These are all the lines
that speak to roles. Where a matrix cell needs more than this, it relies on the duty
text the app already shows hiring managers (SL-7's `DutyBanner`) or on the
requisition workflow, and says so (**basis** column in §3: R = requirement line,
D = duty banner or existing workflow, J = my judgement).

| ID | Line relied on (quoted) | Where |
|---|---|---|
| SEC-3 | "Different roles and access levels for Administrators, candidates, hiring managers, etc." | requirements-source.md:159, docx.md:136 |
| SEC-2 | "No access to unauthorized personnel" | requirements-source.md:158 |
| SEC-1 | "No amendments/ deletions on applications by the applicant" | requirements-source.md:157 |
| PR-3 | "The system should support single/multiple levels of approval of the employment requisition." | requirements-source.md:21, docx.md:40 |
| JE-3 | "Notify hiring manager of the job grade for their approval" | requirements-source.md:32, docx.md:47 |
| SL-1 | "Allow for sharing of the long list with the hiring manager and panel for purposes of shortlisting" | requirements-source.md:91, docx.md:90 |
| SL-2 | "Ability update the status after shortlisting" | requirements-source.md:92 |
| SL-3 | "Functionality for collaboration between the panel members without affecting the results when doing short listing" | requirements-source.md:93, docx.md:92 |
| SL-7 | "For every page, have specified duties of the hiring manager" | requirements-source.md:97, docx.md:96 |
| JA-11 | "Ability to set/define scores for the answers of the pre-screening questions during long listing" | requirements-source.md:48 |
| INT-3 | "Ability to record interview scores and results with detailed comments." | requirements-source.md:105 |
| REF-1 | "Allow resourcing team to perform reference checks on the selected candidate" | requirements-source.md:112, docx.md:104 |
| OFF-2 | "Send a notification to the hiring manager keeping them updated of the status of the process" | requirements-source.md:120, docx.md:108 |
| DTM-2 | "Ability to support various templates that can be managed by administrators" | requirements-source.md:234, docx.md:158 |

The SL-7 duty text (written by us, shown to HMs, not signed by the client):

| Page | Duty text | Where |
|---|---|---|
| HM dashboard | "review and confirm requisitions raised for your team, approve job grades, approve or reject offers, and monitor candidates moving through your pipeline" | HiringManagerDashboard.tsx:110 |
| Requisitions | "confirm requisitions the recruiter has refined for you, including the job grade, or return them with comments" | RequisitionApprovals.tsx:95 |
| Shortlisting | "review the recruiter's longlist, apply the job's shortlisting criteria ... and shortlist or reject candidates with a documented rationale" | ShortlistingPage.tsx:305 |
| Candidate detail | "review this candidate's profile, screening results, and interview history, then move them through the pipeline or make an offer decision with supporting comments" | recruiter/CandidateDetail.tsx:243 |
| Interviews | "join scheduled interviews as a panel member, record your own score and comments, and submit a recommendation once the interview is complete" | recruiter/InterviewsPage.tsx:464 |
| Offer approvals | "review each pending offer's terms and either approve it ... or decline with a note" | OfferApprovalPage.tsx:45 |

Read together: OFF-2 makes the HM someone who is *told* about the offer process, not
someone who runs it; REF-1 gives reference checks to the "resourcing team"
(recruiters); DTM-2 gives templates to administrators; SL-1 and the Shortlisting duty
make shortlisting the HM's step on a longlist the recruiter prepared. The
candidate-detail duty ("move them through the pipeline or make an offer decision")
is broader than every other HM page and broader than OFF-2. I read it as written
before the role split was designed and propose narrowing it (Q3, Q8).

---

## 2. Write inventory and current rules

Roles that reach a call site are worked out from the routes in `src/App.tsx`
(`/admin` :364, `/recruiter` :434, `/hiring` :522, `/candidate` :345) and the shared
pages: the HM's Interviews page *is* the recruiter's (`hiring-manager/InterviewsPage.tsx:4`),
the HM's candidate detail *is* the recruiter's (`hiring-manager/CandidateDetail.tsx:5`),
and `JobViewPage` is mounted for every staff role (App.tsx :420, :513, :555).
Admin has no Applications, Interviews or Offers page, but reaches the recruiter's
candidate detail (App.tsx:423).

### 2.1 Firestore, client SDK

| # | Call site | Function | Roles in UI today | Fields written | Current rule (firestore.rules) |
|---|---|---|---|---|---|
| **Users** |
| W1 | AuthContext.tsx:109 | signup | candidate (self-registration) | name, email, role='candidate', … | :90-93 `isAdmin() \|\| (isSignedIn() && request.auth.uid == userId && request.resource.data.role == 'candidate')` |
| W2 | UserManagement.tsx:106 | create staff account | admin | name, email, role, status | :90 same |
| W3 | UserManagement.tsx:140 | activate / deactivate | admin | status | :94-96 `isAdmin() \|\| (request.auth.uid == userId && !('role' in …affectedKeys()))` |
| W4 | profileService.ts:62 | updateCandidateProfile (CandidateDashboard.tsx:272; backfill from apply :94; profile CV :109) | candidate, own doc | profile fields, cvUrl, cvFileName | :94-96 same (self, anything but role) |
| W5 | applicationService.ts:343 | applyToJob guard doc `Users/{uid}/appliedJobs/{jobId}` | candidate | applicationId, appliedAt | :107 `allow create: if request.auth.uid == userId` |
| **Positions, Counters** |
| W6 | requisitionService.ts:135 | createPosition (PositionsPage.tsx:69) | admin | position fields | :115 `allow write: if isAdmin()` |
| W7 | requisitionService.ts:148 | updatePosition (PositionsPage.tsx:67, :85) | admin | fields, isActive | :115 same |
| W8 | requisitionService.ts:161 | requisition reference number (inside createRequisition) | HM, recruiter | year, current | :120 `allow write: if isStaff()` |
| W9 | jobService.ts:166 | job reference number (inside createJob) | recruiter, admin | year, current | :120 same |
| **Requisitions** |
| W10 | requisitionService.ts:279 | createRequisition (NewRequisitionPage.tsx:83) | HM (`/hiring/requisitions/new`), recruiter (`/recruiter/requisitions/new`) | everything; status `with-recruiter` (HM) or `pending-confirmation` (recruiter), hiringManagerId, createdById, history | :125 `allow create: if isStaff()` |
| W11 | requisitionService.ts:309 | updateRequisitionDetails (JobRequisitionsPage.tsx:97) | recruiter | grade, priority, vacancies, advertType, questions, notes, jobDescription, history | :126 `allow update: if isStaff()` |
| W12 | requisitionService.ts:325 | sendForConfirmation (JobRequisitionsPage.tsx:108) | recruiter | status→pending-confirmation, history | :126 same |
| W13 | requisitionService.ts:355, :372 | confirmRequisition (RequisitionApprovals.tsx:61, HiringManagerDashboard.tsx:63) | HM | status→pending-admin, or →approved + skippedApproval, skipReason; history | :126 same |
| W14 | requisitionService.ts:390 | returnToRecruiter (RequisitionApprovals.tsx:73, HiringManagerDashboard.tsx:75) | HM, admin | status→with-recruiter, history | :126 same |
| W15 | requisitionService.ts:410 | adminDecideRequisition (RequisitionApprovals.tsx:84) | admin | status→approved/rejected, adminComment, history | :126 same |
| W16 | requisitionService.ts:440 | markRequisitionPublished (CreateJob.tsx:705) | recruiter (only the recruiter's post-job route passes `?req=`) | status→published, jobId, history | :126 same |
| — | (none) | `Requisitions/{id}/approvals/{level}` | no writer anywhere in src/ | — | :130-131 `create: isStaff()`, `update: request.auth.uid == resource.data.approverId` |
| **Jobs** |
| W17 | jobService.ts:255 | createJob (CreateJob.tsx:702) | recruiter, admin | every job field incl. status (Draft/Active), hiringTeam, isConfidential, showOnCareerSite | :144 `allow create, update: if isStaff()` |
| W18 | jobService.ts:267 | updateJob (CreateJob.tsx:699) | recruiter (`post-job?edit=`), admin (`edit-job/:id`) | any field incl. status (publish a draft) | :144 same |
| W19 | jobService.ts:272 | closeJob (AdminDashboard.tsx:60, JobAdvertsPage.tsx:187) | admin, recruiter | status→Closed | :144 same |
| W20 | jobService.ts:283 | cancelJob (JobAdvertsPage.tsx:212) | recruiter | status→Cancelled | :144 same |
| W21 | jobService.ts:293 | reopenJob (JobAdvertsPage.tsx:230) | recruiter | status→Re-advertised, closingDate, postedAt | :144 same |
| W22 | jobService.ts:332 | setJobsArchived (AdminDashboard.tsx:76, JobAdvertsPage.tsx:278) | admin, recruiter | archived | :144 same |
| W23 | jobService.ts:223 | autoCloseExpired, a side effect of every `getJobs()` | **all staff**, HM included (ShortlistingPage.tsx:170, InterviewsPage.tsx:193) | status→Closed; error swallowed (:227) | :144 same |
| **Applications** |
| W24 | applicationService.ts:342 | applyToJob (ApplicationForm.tsx:223) | candidate | whole document, status 'applied', consentGiven | :154-158 candidate branch; **also** `isStaff()` with no conditions |
| W25 | applicationService.ts:467 | updateApplicationStatus | CandidateDetail.tsx:167 (Longlist/Shortlist/Interview/Offer/Reject buttons :351-367, **no role gate: recruiter, admin, HM**); ShortlistingPage.tsx:265 (HM: shortlisted/rejected); ScreeningPage.tsx:124, :135 (recruiter); interviewService.ts:426 (scheduler → interview: recruiter, HM); offerService.ts:105, :176, :254, :262 (recruiter); applicationService.ts:864 regrets (recruiter) | status, statusHistory, updatedAt | :159 `allow update: if isStaff()` |
| W26 | applicationService.ts:620 | bulkMoveApplications (BulkStatusBar.tsx:104 on ApplicationsPage, recruiter; and on JobViewPage, all staff) | recruiter, admin: full table; HM: longlisted→shortlisted, longlisted/shortlisted→rejected (`bulkActionsFor`, bulkTransitions.ts:76-84) | status, statusHistory (arrayUnion), updatedAt | :159 same. **The HM limit is client-only:** the role is a parameter the caller passes (applicationService.ts:594) |
| W27 | applicationService.ts:410 | setApplicationsArchived (ApplicationsPage.tsx:254) | recruiter | archived | :159 same |
| W28 | applicationService.ts:682 | setAnswerScores (CandidateDetail.tsx:148, save button :501) | recruiter, admin, HM | answers, prescreenScore | :159 same |
| W29 | applicationService.ts:662 | setPrescreenScore | no caller (dead code) | prescreenScore | :159 same |
| W30 | applicationService.ts:781, :824 | rating aggregate in setPanelRating / clearPanelRating (ShortlistingPage.tsx:213, :226, :249) | HM | panelRatingAvg, panelRatingCount, updatedAt | :159 same |
| W31 | applicationService.ts:698 | addPanelComment → `Applications/{id}/comments` (ShortlistingPage.tsx:275 HM; CandidateDetail.tsx:176 all staff; ScreeningPage.tsx:146 recruiter) | recruiter, HM, admin | authorId, authorName, text, stage | :164 `allow read, create: if isStaff()` (authorId not checked) |
| W32 | applicationService.ts:772, :823 | setPanelRating / clearPanelRating → `Applications/{id}/ratings/{uid}` | HM (only the Shortlisting page offers it) | panelistId, panelistName, score 1-3, comment, stage | :172-178 any staff, own uid only, score 1-3 |
| **BioData** |
| W33 | bioDataService.ts:30 | submitBioData (CandidateDashboard.tsx:181) | candidate | bio-data fields, candidateId, applicationId | :193-195 `isActive() && candidateId == uid && applicationId == path id` |
| **Interviews** |
| W34 | interviewService.ts:400 | scheduleInterviews create (InterviewsPage.tsx:293; button :473) | recruiter, **HM** (same page, not gated) | application/candidate/job ids and names, scheduledAt, mode, locationOrLink, panel, panelIds, status 'scheduled', scheduledById, candidateResponse 'pending' | :214-216 `isStaff() && no staff-only field && panelFieldsValid()` |
| W35 | interviewService.ts:403 | `staff/details` create, same batch | recruiter, HM | questions | :252 `isStaff() && docId == 'details'` |
| W36 | interviewService.ts:533 | respondToInterview (CandidateDashboard.tsx:151) | candidate | candidateResponse, respondedAt, declineReason | :232-239 own, scheduled, those three fields, server time, reason ≤1000 |
| W37 | interviewService.ts:584 | changePanel via addPanelMember (InterviewsPage.tsx:350, button :971) / removePanelMember (:376, button :952) | recruiter, **HM** | panel, panelIds | :227-231 any staff, plus `panelChangeAllowed()` :65-71: same length, panelIds not removable, **cannot add yourself** (I3 interim rule) |
| W38 | interviewService.ts:652, :653 | completeInterview (InterviewsPage.tsx:419, button :1051) | recruiter, HM (any staff, panel or not) | parent: status→completed; staff/details: result, notes | parent :227-231; details :252 |
| W39 | interviewService.ts:659 | cancelInterview (InterviewsPage.tsx:432, button :1054) | recruiter, HM | status→cancelled | :227-231 |
| W40 | interviewService.ts:555 | recordPanelScore → `Interviews/{id}/scores/{uid}` (InterviewsPage.tsx:395, button :1025, shown only when on the panel) | any staff on the panel | panelistId, panelistName, score 0-100, comments | :270-277 own uid, `onActivePanel()` (:75), 0-100 |
| **Offers** |
| W41 | offerService.ts:104 | createOffer (OffersPage.tsx:102) | recruiter | terms; status 'pending-approval' with approverId, or **'approved' when "No approval needed"** (OffersPage.tsx:437) | :284 `allow create: if isStaff()` |
| W42 | offerService.ts:200 | decideOfferApproval (OfferApprovalPage.tsx:35) | HM (lists only offers where approverId == me, :19) | status→approved/declined-approval, approvalComment | :291 `allow update: if isStaff() \|\| …` |
| W43 | offerService.ts:225 | sendOffer (OffersPage.tsx:120) | recruiter | status→sent | :291 same |
| W44 | offerService.ts:249 | recordOfferDecision (OffersPage.tsx:161) | recruiter | status→accepted/rejected | :291 same |
| W45 | offerService.ts:156 | respondToOffer (CandidateDashboard.tsx:120) | candidate | status, respondedByCandidate, updatedAt | :292-296 own, 'sent' → accepted/rejected, those fields only |
| **ReferenceChecks** |
| W46 | offerService.ts:308 | createReferenceCheck (CandidateDetail.tsx:187, button :684) | recruiter, admin, **HM** | referee, emailBody, status 'sent' | :301 `allow read, create, update: if isStaff()` |
| W47 | offerService.ts:335 | recordReferenceResponse (CandidateDetail.tsx:196, link :766) | recruiter, admin, HM | status, response | :301 same |
| **Notifications** |
| W48 | notificationService.ts:64 | notify(): every service; also notifyRole (requisitionService.ts:173) and job alerts (jobAlertService.ts:63, from CreateJob.tsx:731) | staff → any addressee; candidate → self (apply confirmation, applicationService.ts:366) | userId, email, title, body, type, relatedId, createdById | :316-319 staff: anything; others: userId == createdById == uid |
| W49 | notificationService.ts:89 | markNotificationRead (NotificationBell.tsx:50, :59) | every role, own notifications | read | :320-321 **staff: any notification**; others: own |
| **Configuration (admin)** |
| W50 | questionBankService.ts:99-165 | saveQuestionBank (PrescreeningBuilder.tsx:180) | admin | QuestionBank + choices | :329, :334 `isAdmin()` |
| W51 | skillService.ts:59, :79 | createSkill / updateSkill (SkillsPage.tsx:113-132) | admin | skill fields | :350 `isAdmin()` |
| W52 | templateService.ts:42, :59, :72 | create / update / delete template (TemplateManagement.tsx:88-102) | admin | template fields | :356 `isAdmin()` |
| W53 | workflowService.ts:67, :83, :93 | create / update / delete workflow (WorkflowConfiguration.tsx:244-275) | admin | name, stages, type | :362 `isAdmin()` |
| **Candidate-owned, audit** |
| W54 | jobAlertService.ts:25, :34 | subscribe / unsubscribe (JobBoard.tsx:99, :102) | candidate | email, name / delete | :368 own uid |
| W55 | auditService.ts:45 | logAudit, called by every mutation above | every role | actorId, actorName, action, entity, entityId, detail | :376-377 `isSignedIn() && actorId == uid` |
| W56 | videoInterviewService.ts `createVideoKit` (video Wave 0, 2026-12-10; screens in Wave 4) | create a video kit | recruiter, admin | kit fields + AuditLog entry in one batch | VideoKits `create: isRecruiterOrAdmin()` (M41) |
| W57 | videoInterviewService.ts `updateVideoKit` | edit a kit | recruiter, admin | kit fields, updatedAt + AuditLog | VideoKits `update: isRecruiterOrAdmin()` (M41) |
| W58 | videoInterviewService.ts `setVideoKitArchived` | archive / restore a kit | recruiter, admin | archived, updatedAt + AuditLog | VideoKits `update: isRecruiterOrAdmin()` (M41) |
| W59 | videoInterviewService.ts `deleteVideoKit` | delete a kit | admin | delete + AuditLog | VideoKits `delete: isAdmin()` (M42) |
| W60 | interviewService.ts `recordVideoInterviewResult` (video Wave 5, VI5.5, 2026-12-11; InterviewsPage "Record result") | record the verdict on a completed recorded video interview | recruiter, admin, HM on its panel | `Interviews/{id}/staff/details` result, notes, updatedAt (set, merge) + AuditLog | Interviews `staff/{docId}` create/update: `isRecruiterOrAdmin()`, or `hmRecordingVideoResult()` with exactly those fields (M51) |

### 2.2 Storage, client SDK

| # | Call site | Path | Roles in UI | Current rule (storage.rules) |
|---|---|---|---|---|
| S1 | applicationService.ts:216 | `applications/{jobId}/{uid}/{kind}-{name}` | candidate | :43-48 owner writes (create **or overwrite**), PDF, <10 MB; staff + owner read |
| S2 | profileService.ts:107 | `profiles/{uid}/{name}` | candidate | :33-39 owner writes, PDF, <10 MB |
| S3 | requisitionService.ts:243 | `job-descriptions/{reqId}/{name}` | HM, recruiter | :21-24 `allow read, write: if isStaff()` |
| S4 | feedService.ts:52 | `public/jobs-feed.xml` (CreateJob.tsx:717; JobAdvertsPage.tsx:108, :169, :231, :283) | recruiter, admin | :27-30 world read, `write: if isStaff()` |

### 2.3 Cloud Functions (server-side, Admin SDK, rules do not apply)

| # | Function | Trigger / caller | Who can cause it | Writes |
|---|---|---|---|---|
| F1 | syncUserRoleClaim (index.js:26) | `Users/{uid}` written | whoever may write Users (W1-W4) | Auth custom claim `role` |
| F2 | sendTestEmail (index.js:56) | callable, SystemSettings.tsx:16 | admin claim (:57) | no Firestore write; sends mail |
| F3 | deliverNotificationEmail (outbox.js:90) | `Notifications/{id}` created | anyone who may create a Notification (W48) | emailStatus, emailSentAt, emailMessageId / emailError on the same doc (:105-131) |
| F4 | notifyOfferResponse (offerNotifications.js:52) | `Offers/{id}` updated with respondedByCandidate | candidate (W45) | `Notifications/offer-response-{id}` to the resolved HM (:74) |
| F5 | notifyInterviewResponse (interviewNotifications.js:47) | `Interviews/{id}` candidateResponse changes | candidate (W36) | `Notifications/interview-response-…` per scheduler and panel member (:78) |
| F6 | shareCandidateProfiles (shareProfiles.js:80) | callable, ShareProfilesDialog.tsx:48 (on ApplicationsPage, JobViewPage, CandidateDetail) | any staff claim plus active staff Users doc (:84, :96); **any application id, no job scope** | `ProfileShares/{id}` (:163), one `AuditLog` entry per application (:185); sends mail |
| F8 | createVideoInterviewInvites (videoInterviews.js, Wave 1) | callable, video InviteDialog | recruiter or admin claim plus active Users doc (M45) | `VideoInterviews/{id}` + `staff/review`, Application `statusHistory`, `Notifications` (no link), `AuditLog`; sends mail with the link |
| F9 | viSession (Wave 1) | HTTPS GET, `/vi/:token` page | holder of a live invite token (no Firebase Auth) | `VideoInterviews` status → opened / expired, `openedAt` |
| F10 | viStartAnswer (Wave 1) | HTTPS POST, recorder | token holder | `VideoInterviews` `attempts`, `rateWindow`, status → in-progress; presigns R2 PUTs |
| F11 | viFinalizeAnswer (Wave 1) | HTTPS POST, recorder | token holder | `VideoInterviews` `answers`, status → submitted; on the last answer `Interviews/{id}` + `staff/details`, Application `statusHistory`, `Notifications` |
| F12 | viPlaybackUrl (Wave 1) | callable, review player | recruiter or admin, or an HM in scope (M49) | `AuditLog`; presigns an R2 GET (900 s) |
| F13 | viSweepExpired (Wave 1) | onSchedule, hourly | the scheduler | `VideoInterviews` status → expired, `tokenHash` and `remindersSent` on reminders; `Notifications`; sends mail |
| F14 | viSubmitScore (Wave 1) | callable, scorecard | recruiter or admin, or an HM in scope (M48) | `VideoInterviews/{id}/staff/review` scores; on submit `Interviews/{id}` panel/panelIds and `scores/{uid}`; `AuditLog` |
| F15 | viCancelInvite (Wave 1) | callable, tracker | recruiter or admin (M46) | `VideoInterviews` status → cancelled; `AuditLog` |
| F16 | viSendReminder (Wave 1) | callable, tracker | recruiter or admin (M47) | `VideoInterviews` `tokenHash`, `remindersSent`; `AuditLog`; sends mail |
| F17 | viResendMyLink (Wave 1) | callable, candidate dashboard | candidate, own invite, at most 3 (M50) | `VideoInterviews` `tokenHash`, `resendsUsed`; `AuditLog`; sends mail |

**Added 2026-12-10 (video interviews Wave 0):** W56-W59 (VideoKits, no UI caller until Wave 4) and F8-F17 (Wave 1 functions, not built yet). The count below is as of I5.

**Count:** 55 client Firestore write paths (W1-W55; W29 has no caller, so 54 live),
4 Storage paths, 6 functions (5 of which write) — **65 in all**, plus one rule block
with no writer (`Requisitions/{id}/approvals`).

### 2.4 The three interim rules this batch was asked to settle

1. **I3, panel edits.** Today any staff member may add or remove someone else, never
   themselves: `panelChangeAllowed()`, firestore.rules:65-71, on an update allowed to
   any `isStaff()` (:227). Proposed: M20.
2. **I4 auditor #2, HM moves only what Shortlisting offers.** **UI and client service
   only, not rules.** `bulkActionsFor('hiring-manager')` (bulkTransitions.ts:78-82)
   limits the bulk bar, but the role is passed in by the caller
   (`bulkMoveApplications(…, user.role, …)`, BulkStatusBar.tsx:104), the rule is a bare
   `allow update: if isStaff()` (:159), and the HM's candidate detail page
   (CandidateDetail.tsx:351-367) still offers Longlist, Interview and Offer with no
   role check. An HM can move any application to any status from the UI today,
   one at a time. Proposed: M12.
3. **I4 auditor #5, HMs have no jobs list.** Confirmed: `/hiring` has `jobs/:id`
   (App.tsx:555) but no list route; HMs reach a job page only through the "View job"
   link on candidate detail (CandidateDetail.tsx:257-260). See Q1.

---

## 3. Proposed matrix

**Scope** (used below): an HM is *in scope* for a job when their uid is in the job's
hiring team. Today `hiringTeam` is a list of `{id, name, role}` maps
(jobService.ts:99), which rules cannot search, and the requisition's
`hiringManagerId` lives on another document. Stage B therefore needs one new field,
`Jobs.hiringTeamIds: string[]` (written by CreateJob, the requisition's HM always
included, existing jobs migrated), and rules reach it with
`get(/Jobs/$(resource.data.jobId))`. See Q1.

Cell values: **allow**, **deny**, **if:** condition. "Panel" is a condition on the
interview (`uid in panelIds`), not a role, so it shows in the conditions rather than
as a separate allow. Admin keeps every staff right unless a cell says otherwise.
**Bold** cells are stricter than today.

| # | Collection · operation (field group) | Candidate | Recruiter | Hiring manager | Admin | Panel member (condition) | Basis |
|---|---|---|---|---|---|---|---|
| **Users** |
| M1 | create own account | if: role = candidate | n/a | n/a | allow | — | unchanged |
| M2 | update own doc | **if: not role, not status** | **if: not role, not status** | **if: not role, not status** | allow | — | SEC-2 (J) |
| M3 | create / edit other accounts, role, status | deny | deny | deny | allow | — | unchanged |
| **Requisitions** |
| M4 | create | deny | **if: createdById = me, status = pending-confirmation, hiringManagerId is an HM** | **if: createdById = hiringManagerId = me, status = with-recruiter** | allow | — | PR-3 (D) |
| M5 | edit details (with-recruiter only) | deny | **if: status = with-recruiter, detail fields + history only** | **deny** | allow | — | D |
| M6 | send for confirmation (with-recruiter → pending-confirmation) | deny | allow | **deny** | allow | — | D |
| M7 | confirm (pending-confirmation → pending-admin, or → approved with skippedApproval) | deny | **deny** | **if: hiringManagerId = me** (legacy: createdById) | allow | — | PR-3, JE-3 (D) |
| M8 | return to recruiter (→ with-recruiter) | deny | **deny** | **if: hiringManagerId = me, status = pending-confirmation** | **if: status = pending-admin** | — | D |
| M9 | approve / reject (pending-admin → approved / rejected) | deny | **deny** | **deny** | allow | — | PR-3 (D), Q4 |
| M10 | mark published (approved → published, jobId) | deny | allow | **deny** | allow | — | D |
| M11 | `approvals` subcollection | deny | **deny** | **deny** | **deny** (no writer; remove the block) | — | J |
| **Jobs** |
| M12a | create (draft or publish) | deny | allow | **deny** | allow | — | D |
| M12b | edit content (minor edits, JA-10) | deny | allow | **deny** | allow | — | D |
| M12c | publish (Draft → Active) | deny | allow | **deny** | allow | — | D |
| M12d | close / cancel / re-open | deny | allow | **deny** | allow | — | D |
| M12e | archive / unarchive | deny | allow | **deny** | allow | — | ARC-1 (D) |
| M12f | auto-close (Active → Closed, status only) | deny | allow | **deny** (moves to the I6.5 scheduled function) | allow | — | J |
| M12g | delete | deny | deny | deny | allow | — | unchanged |
| M12h | add a hiring manager to the team (hiringTeam, hiringTeamIds) when they are put on an interview panel or named offer approver, in the same commit (I6.0) | deny | allow | **deny** | allow | — | I5 audit P2-6 (J, placeholder pending the client) |
| M12i | remove someone from a job's hiring team (hiringTeam, hiringTeamIds; coordinator cleared if it was them), as its own audited action; a job save never removes anyone (I6 follow-up F1) | deny | allow | **deny** | allow | — | I6 audit #1 |
| **Applications** |
| M13 | create | if: own, consent, status = applied (unchanged) | **deny** | **deny** | **deny** | — | SEC-1 (J: no staff writer exists) |
| M14 | status move (status, statusHistory, updatedAt only) | deny | **allow, those fields only** | **if: in scope and longlisted → shortlisted, or longlisted / shortlisted → rejected** | **allow, those fields only** | — | SL-1, SL-2, Shortlisting duty (D), Q3 |
| M15 | archive (archived only) | deny | **allow, that field only** | **deny** | **allow, that field only** | — | ARC-1 (D) |
| M16 | re-score answers (answers, prescreenScore) | deny | **allow, those fields only** | **deny** | **allow, those fields only** | — | JA-11 "during long listing" (R), Q8 |
| M17 | rating aggregate (panelRatingAvg, panelRatingCount) | deny | **allow, those fields only** | **if: in scope, those fields only** | **allow, those fields only** | — | SL-3 (J) |
| M18 | any other field (candidate's answers, documents, PII) | deny | **deny** | **deny** | **deny** | — | SEC-1 (J: no staff writer exists) |
| M19a | `comments` create | deny | **if: authorId = me** | **if: authorId = me and in scope** | **if: authorId = me** | — | SL-3, SL-4 (R) |
| M19b | `ratings/{me}` create, update, delete | deny | allow (own, 1-3) | **if: in scope** (own, 1-3) | allow (own, 1-3) | — | SL-1, SL-3 (R) |
| **BioData** |
| M19c | create / update | **if: own and the application's candidateId = me** | deny | deny | deny | — | SL-6 (J) |
| **Interviews** |
| M20 | schedule (create + staff/details questions) | deny | allow | **deny** | allow | — | Interviews duty (D), Q5 |
| M21 | panel edit (panel, panelIds) | deny | if: not adding self (unchanged) | **deny** | if: not adding self | — | Q2 |
| M22 | complete (status → completed) + result, notes in staff/details | deny | allow | **if: on the panel** | allow | the HM cell's condition | INT-3 (R), Interviews duty (D), Q5 |
| M23 | cancel (status → cancelled) | deny | allow | **deny** | allow | — | D, Q5 |
| M24 | other parent fields (time, place, mode, instructions) | deny | allow | **deny** | allow | — | J (no UI writer yet) |
| M25 | candidate response (3 fields, own, while scheduled) | allow (unchanged) | deny | deny | deny | — | unchanged |
| M26 | `scores/{me}` create, update, delete | deny | if: on the panel | if: on the panel | if: on the panel | required for every role | INT-3 (R), unchanged |
| M27 | delete | deny | deny | deny | allow | — | unchanged |
| **Offers** |
| M28 | create | deny | **if: status = pending-approval with an HM or admin approverId, or approved with none** | **deny** | **same as recruiter** | — | OFF-2 (R), Q6 |
| M29 | approve / decline (pending-approval → approved / declined-approval, approvalComment) | deny | **deny** | **if: approverId = me** | **if: approverId = me** | — | Offer approvals duty (D) |
| M30 | send (approved → sent) | deny | **allow, status only** | **deny** | **allow, status only** | — | D |
| M31 | record the candidate's answer for them (sent → accepted / rejected) | deny | **allow, status only** | **deny** | **allow, status only** | — | OFF-1, OFF-3 (D) |
| M32 | candidate response | allow (unchanged) | — | — | — | — | OFF-1 |
| **ReferenceChecks** |
| M33 | create / record response | deny | allow | **deny** | allow | — | REF-1 "resourcing team" (R), Q8 |
| **Notifications** |
| M34 | create | if: addressed to self (unchanged) | **if: createdById = me** | **if: createdById = me** | **if: createdById = me** | — | J |
| M35 | update | if: own (unchanged) | **if: own, read only** | **if: own, read only** | **if: own, read only** | — | J |
| **Positions, QuestionBank, Skills, Templates, Workflows** |
| M36 | write | deny | deny | deny | allow | — | DTM-2 (R), unchanged |
| **Counters** |
| M37 | write | deny | allow | allow (requisition numbers) | allow | — | unchanged |
| **JobAlerts, AuditLog, ProfileShares** |
| M38 | JobAlerts own doc | allow (unchanged) | — | — | — | — | APP-10 |
| M39 | AuditLog create (actorId = me) | allow | allow | allow | allow | — | SEC-4, unchanged |
| M40 | ProfileShares | deny (server only) | deny | deny | deny | — | unchanged |
| **VideoKits, VideoInterviews** (video interviews Wave 0, 2026-12-10; prompt 11 D2. M45-M50 are callables: rules do not apply, the function checks the cell) |
| M41 | VideoKits read; create / update (incl. archive) | deny | allow | read: allow; write: deny | allow | — | D2; kits are reusable recruiter tools |
| M42 | VideoKits delete | deny | deny | deny | allow | — | D2 |
| M43 | VideoInterviews read (and `staff/review`: staff cells only) | if: own invite (active account) | allow | if: in scope for the job | allow | — | D2, SEC-3 Q7 (as Applications) |
| M44 | VideoInterviews any client write (incl. `staff/review`) | deny | deny | deny | deny | — | CLAUDE.md VI rule 4: Cloud Functions only (as M40) |
| M45 | invite (F8 createVideoInterviewInvites) | deny | allow | deny | allow | — | D2: as M20 |
| M46 | cancel an invite (F15 viCancelInvite) | deny | allow | deny | allow | — | D2: as M23 |
| M47 | send a reminder (F16 viSendReminder; new link only before recording starts; at most 2 with the sweeper) | deny | allow | deny | allow | — | D2: as M20 |
| M48 | score (F14 viSubmitScore; own scorecard, keyed by uid) | deny | allow | if: in scope | allow | joins the linked Interview's panel on submit (D3) | D2, INT-3 |
| M49 | playback URL (F12 viPlaybackUrl) | deny | allow | if: in scope | allow | — | D2: the staff half of M43 |
| M50 | resend my link (F17 viResendMyLink) | if: own invite, open, at most 3 | deny | deny | deny | — | D2, A2 |
| M51 | Interviews `staff/details` result and notes on a **completed async-video** interview ("Record result", W60) | deny | allow | **if: on the panel** (result, notes, updatedAt only) | allow | the HM cell's condition | INT-3; Maina 2026-12-10 (DM-5 audit #3). Live interviews unchanged (M22) |
| **Storage** |
| S1 | `applications/…` | **create only, no overwrite** | deny | deny | deny | — | SEC-1 (R) |
| S3 | `job-descriptions/…` | deny | allow | allow | allow | — | PR-4, unchanged |
| S4 | `public/…` | deny | allow | **deny** | allow | — | J |
| **Functions** |
| F6 | shareCandidateProfiles | deny | allow | **if: every application in scope** | allow | — | LL-9, SL-1 (J) |
| F2 | sendTestEmail | deny | deny | deny | allow | — | unchanged |

Stage B notes, not decisions: M14 for recruiters and admins deliberately does *not*
put the C8b transition table in the rules (single moves on candidate detail can go
anywhere today, and the client hasn't asked for that to change); it limits which
fields a status write may touch. M8 for admins and M9 together keep the admin as the
second level of PR-3. M12f is deny for HMs because their auto-close write already
fails silently (jobService.ts:227) and the job is closed by the next recruiter or admin
load, or by I6.5's scheduled function.

---

## 4. What would break

One row per stricter cell. "Hidden" means the HM or recruiter UI already gives no way
to reach it, so only a hand-made API call notices.

| Cell | Role | What stops working | UI already hides it? |
|---|---|---|---|
| M2 | candidate, recruiter, HM | Changing your own `status` (today a **deactivated user can reactivate themselves** with one update to their own Users doc: :94-96 checks role, not status) | Hidden: no screen writes your own status |
| M4 | recruiter, HM | Creating a requisition in someone else's name or in a later status | Hidden: NewRequisitionPage writes exactly the allowed shape |
| M5, M6 | HM | Editing / sending a requisition | Hidden: those buttons are on the recruiter's JobRequisitionsPage only |
| M7 | recruiter | Confirming a requisition | Hidden |
| M7 | HM | Confirming a requisition named for another HM | Hidden: RequisitionApprovals.tsx:47 filters `hiringManagerId === me`. Note HiringManagerDashboard.tsx:46 filters `createdById === me`, so recruiter-raised requisitions never show there (I6.6), and nothing breaks |
| M8 | recruiter; HM | Returning a requisition (recruiter); returning one not named to you (HM) | Hidden |
| M9 | recruiter, HM | Approving or rejecting at admin level | Hidden: admin branch of RequisitionApprovals.tsx:187 only |
| M10 | HM | Marking a requisition published | Hidden |
| M5 | recruiter | Editing a requisition outside `with-recruiter`, or changing its status in the same write | Hidden: updateRequisitionDetails already refuses other stages (requisitionService.ts:305) |
| M8 | admin | Returning a requisition that isn't `pending-admin` | Hidden: the admin list shows `pending-admin` only (RequisitionApprovals.tsx:46) |
| M11 | recruiter, HM, admin | `approvals` subcollection | Hidden: no writer |
| M12a-e | HM | Create, edit, publish, close, cancel, re-open, archive a job | Hidden: no HM route to CreateJob or JobAdverts; `jobEditPath` returns null for HMs (JobViewPage.tsx:77) |
| M12f | HM | Auto-closing an expired job on page load | Invisible: the write is already swallowed and the list shows it Closed locally (jobService.ts:226-229). The stored status stays Active until a recruiter, an admin or the I6.5 function runs |
| M13 | recruiter, HM, admin | Creating an application as staff | Hidden: no staff writer |
| **M14** | **HM** | **Candidate detail: Move to Longlist, Move to Interview, Move to Offer, and Shortlist / Reject outside the allowed moves** (CandidateDetail.tsx:351-367). **Shortlisting: Shortlist / Reject on a job the HM isn't on** (the page loads every application in the system, ShortlistingPage.tsx:170-173). **Job page bulk bar for a job outside scope.** | **No.** Candidate detail shows all five buttons to HMs; Shortlisting lists every job. Stage B must hide the buttons and scope the list, or HMs get permission errors |
| M14 | recruiter, admin | A status write that also changes other fields | Hidden: every status write touches only status, statusHistory, updatedAt |
| M15 | HM | Archiving applications | Hidden: ApplicationsPage is recruiter-only |
| M15-M18, M30, M31 | recruiter, admin | A write in one field group that also changes fields of another (e.g. a status move that edits answers) | Hidden: each service function writes exactly one group |
| **M16** | **HM** | **Candidate detail: per-answer re-scoring and "Save score"** (CandidateDetail.tsx:501) | **No** |
| M17 | HM | Rating a candidate on a job outside scope (aggregate write) | **No** (Shortlisting lists every job), same fix as M14 |
| M18 | recruiter, HM, admin | Editing a candidate's submitted data | Hidden: no writer |
| M19a | all staff | Posting a comment under someone else's name | Hidden: addPanelComment sets authorId to the signed-in user (applicationService.ts:699) |
| M19a, M19b | HM | Commenting / rating outside scope | **No** (same list as M14) |
| M19c | candidate | Creating BioData for someone else's application id (today allowed, and it blocks the real candidate's own submission) | Hidden |
| **M20** | **HM** | **Interviews: "Schedule Interview"** (InterviewsPage.tsx:473) | **No** |
| **M21** | **HM** | **Interviews: panel "Remove" and "Add to panel"** (InterviewsPage.tsx:952, :971) | **No** |
| **M22** | **HM not on the panel** | **Interviews: "Complete"** (InterviewsPage.tsx:1051) | **No**: shown for every scheduled interview |
| **M23** | **HM** | **Interviews: "Cancel"** (InterviewsPage.tsx:1054) | **No** |
| M24 | HM | Editing an interview's time or place | Hidden: no screen edits these |
| M28 | HM | Creating an offer | Hidden: OffersPage is recruiter-only |
| M28 | recruiter | Creating an offer with a non-HM, non-admin approver | Hidden: approver list is HMs and admins (OffersPage.tsx:87) |
| M29 | recruiter; HM | Approving an offer (recruiter); approving one where you aren't the approver (HM) | Hidden: OfferApprovalPage lists only `approverId == me` (:19) |
| M28, M29 | admin | Creating an offer with a non-HM approver; approving an offer not assigned to you | Hidden: admin has no Offers or Offer Approvals page |
| M30, M31 | HM | Sending an offer, recording the candidate's answer | Hidden |
| **M33** | **HM** | **Candidate detail: "Add Referee" and "Record response"** (CandidateDetail.tsx:684, :766) | **No** |
| M34 | all staff | Writing a notification with someone else as createdById | Hidden: every notify() call passes the actor's id |
| M35 | all staff | Marking another user's notification read, or editing its body | Hidden: the bell only loads your own (notificationService.ts:83) |
| S1 | candidate | Overwriting an uploaded application document after submitting | Hidden: one application per job, so the same path is never written twice |
| S4 | HM | Writing the public RSS feed | Hidden: HMs have no feed trigger |
| **F6** | **HM** | **"Send via Autumhire" for an application outside scope** (JobViewPage, CandidateDetail) | **No**: same list problem as M14 |

**Count: 75 stricter cells** (the bold cells in §3, each role counted once; many
are field-group limits on something the role may still do). **11** change
something an HM can do from a screen today (the bold rows above: M14, M16, M17,
M19a, M19b, M20, M21, M22, M23, M33, F6). The other 64 are hidden in the UI already,
so only a direct API call notices.

**Top 5 that break for real users (HM, none hidden today):**

1. **Interviews page:** Schedule, panel Add/Remove, Cancel, and Complete when not on
   the panel (InterviewsPage.tsx:473, :952, :971, :1051, :1054). The HM sees the
   recruiter's full page.
2. **Candidate detail status buttons:** Longlist, Interview, Offer (and Offer sets
   the status with no Offer document behind it) (CandidateDetail.tsx:351-367).
3. **Shortlisting shows every job in the system** (ShortlistingPage.tsx:170-173):
   once moves, ratings and comments are scoped, any action on a job the HM isn't on
   fails. Needs the scoped list from Q1 in the same change.
4. **Re-scoring answers and reference checks on candidate detail**
   (CandidateDetail.tsx:501, :684, :766).
5. **Send via Autumhire for out-of-scope candidates** (server-side check in
   `shareCandidateProfiles`).

Stage B has to ship the UI changes with the rules (hide the buttons by role, scope the
HM lists), or each of these turns into a raw permission error. Rules go first only if
the frontend follows in the same deploy window.

---

## 5. Reads a role has today that the matrix says it shouldn't

| Read | Rule | Who reads it today | Proposed |
|---|---|---|---|
| **Every Application in the system, by any HM** | :152 `isStaff()` | ShortlistingPage.tsx:170, HiringManagerDashboard.tsx:41 (`getAllApplications`) | HM: in-scope jobs only. Needs per-job queries and an emulator check that a `get()` on the job works in list rules; else a denormalized field. Q7 |
| Every Interview (incl. `staff/details` questions, notes, results, all scores), Offer (salary), ReferenceCheck, BioData (PII) and ProfileShare, by any HM | :211, :251, :269, :282, :301, :191, :386 | HiringManagerDashboard.tsx:42 (`getInterviews`), InterviewsPage | HM: in scope, or on the panel for interviews. Q7 |
| **Every Notification, by any staff member** (candidates' regret and offer notices, other staff's) | :314 `isStaff()` | Nothing in the UI: the bell queries `userId == me` (notificationService.ts:83) | Own only (admin: all, for support). Breaks nothing in the UI; tests that read others' notifications use the admin context |
| Every Users doc, candidates' profiles included, by any staff member | :85 `isStaff()` | Staff pickers (InterviewsPage.tsx:56, OffersPage.tsx:81, CreateJob.tsx:432, requisitionService.ts:181) list staff by role | Keep for now (pickers need staff names); flag: candidate profile PII is readable by every HM |
| Every application document and profile CV in Storage, by any staff claim | storage.rules:34, :44 | Downloads on candidate detail and the job page | Leave: Storage rules can't reliably read Firestore here (storage.rules:10-12). Flag only |

---

## 6. Found while tracing (not SEC-3 proper, but rule-layer)

1. **Self-reactivation (high).** firestore.rules:94-96 lets any user update their own
   Users doc as long as `role` doesn't change, so a deactivated account can set its
   own `status` back to `active`, after which `isActive()` passes again. M2 fixes it;
   no test covers it today (tests/firestore-rules.test.ts:234-276 only checks that an
   inactive user is denied). Worth shipping in stage B even if the rest waits.
2. **Application documents can be overwritten after submission** (storage.rules:45,
   `write` covers update). A SEC-1 gap in Storage; S1 fixes it.
3. **BioData squatting** (firestore.rules:193-195): the rule doesn't check that the
   application belongs to the writer. M19c fixes it.
4. **Comments don't check authorId** (firestore.rules:164). M19a fixes it.
5. **Offer approval is optional.** "No approval needed" (OffersPage.tsx:437) creates
   an offer already `approved`; Q6.
6. Dead code / dead rules: `setPrescreenScore` has no caller (applicationService.ts:657);
   `Requisitions/{id}/approvals` has a rule and no writer (firestore.rules:128-132).
7. HiringManagerDashboard.tsx:46 filters requisitions by `createdById` rather than
   `hiringManagerId` (PR-3 / I6.6), so recruiter-raised requisitions don't show on the
   HM dashboard.

---

## 7. Open questions for Maina (recommended answer first)

1. **Do HMs get a jobs list, and which jobs?** *Recommended: yes, `/hiring/jobs`,
   listing jobs where the HM is on the hiring team; the requisition's HM is always
   added to the team when the job is published.* One field (`hiringTeamIds`) then
   drives the list, the scoped Shortlisting page and every "in scope" rule.
   Alternative: only jobs where they are the requisition's HM (narrower; HMs added to
   a team later see nothing).
2. **Who may edit an interview panel?** *Recommended: recruiters and admins only,
   never adding themselves (the I3 rule stays for them). HMs ask the recruiter.*
   Alternative: also an HM on an in-scope job.
3. **May HMs reject, or only recommend?** *Recommended: reject, as today on
   Shortlisting: longlisted or shortlisted → rejected, in scope, with the regret
   notice.* SL-2 and the Shortlisting duty both say they update the status; a
   recommend-only flow would need a new state and a recruiter step.
4. **May recruiters approve requisitions?** *Recommended: no.* Recruiter raises,
   refines, sends for confirmation and marks published; the named HM confirms; admin
   approves (PR-3's two levels). The HM's documented "skip admin approval" stays.
5. **May HMs schedule, cancel or complete interviews?** *Recommended: no scheduling or
   cancelling; complete with the result and notes only when on the panel* (the
   Interviews duty: "join … as a panel member … submit a recommendation once the
   interview is complete").
6. **Must every offer be approved by an HM?** *Recommended: keep it optional (nobody
   has asked otherwise), but only the named approver can approve, and the approver
   must be an HM or admin.* If the client expects mandatory approval, M28 becomes
   "status = pending-approval only".
7. **Scope HM reads in stage B, or writes only?** *Recommended: writes plus the
   Applications read in stage B (the biggest exposure, and the Shortlisting list has to
   be scoped anyway for the writes to work); Interviews/Offers/BioData reads in a
   follow-up.* Needs a short emulator check of `get()` in list rules first.
8. **Re-scoring answers and reference checks: recruiter-only?** *Recommended: yes.*
   JA-11 places re-scoring "during long listing" (the recruiter's step) and REF-1 gives
   reference checks to the "resourcing team". The HM keeps comments and ratings.

---

## 8. Decisions (Maina, 2026-12-10)

The matrix in §3 is approved as written, with these decisions:

1. **Q1-Q5, Q7, Q8: the recommended answers are accepted.** HMs get `/hiring/jobs`
   listing the jobs whose hiring team includes them; the requisition's HM is always
   added to the team when the job is published. Panels are edited by recruiters and
   admins only. HMs may reject. Recruiters do not approve requisitions. HMs do not
   schedule or cancel interviews, and may complete one only when on its panel. In
   stage B, HM reads are limited to their own jobs for Applications (after the
   emulator check); Interviews, Offers and BioData reads follow later. Re-scoring
   and reference checks are recruiter-only.
2. **Q6 goes to the client:** must every offer be approved by an HM? Until they
   answer, approval stays optional (M28 as written). Stage B writes the rule so that
   switching to mandatory is a one-line change: one rules helper (for example
   `offerApprovalRequired()` returning `false`), not a rewrite of M28.
3. **`hiringTeamIds` backfill before the rules.** Existing jobs have no
   `hiringTeamIds`, so the scoped rules would lock HMs out of their own jobs. Prompt
   09 writes a backfill script with a dry run by default (Maina runs it). Deploy
   order: **frontend, then backfill, then rules.**
4. **Self-reactivation (§6 #1) is fixed first, in its own commit**, with its own
   rules tests, so it can be deployed alone even if the rest of the batch slips.
5. **The other three rule gaps in §6 are fixed in this batch:** #2 application
   documents overwritable after submission (S1), #3 BioData squatting (M19c), #4
   comment authorId not checked (M19a).

---

## 9. Write paths added after I5

| Cell | Batch | Call site | Rule | Tests |
|---|---|---|---|---|
| M12h | I6.0 (2026-12-10) | `jobService.ensureOnHiringTeam`, called by `scheduleInterviews` (same batch), `addPanelMember` (same transaction) and `createOffer` (same batch) | The existing Jobs `allow update: if isRecruiterOrAdmin()` (M12b); no rule change | `sec3-rules.test.ts` "SEC-3 M12h"; flow `client-changes-i6.spec.ts` "SEC-3: an HM added to a panel can open that candidate" |
| M12f (changed) | I6.5 (2026-12-10) | `jobService.autoCloseExpired`, only when `getJobs` is given a recruiter or admin reader; per-job transaction with its AuditLog entry (M39) | Unchanged: Jobs update `isRecruiterOrAdmin()`; HMs no longer attempt it | `sec3-rules.test.ts` M12f; flow `JA-7: a job past its closing date shows as Closed and is stored Closed, with an audit entry` |
| F7 | I6.5 (2026-12-10) | `closeExpiredJobsDaily` (`functions/jobAutoClose.js`), onSchedule 00:15 Africa/Nairobi; Admin SDK, rules do not apply | n/a (server). Writes Jobs status → Closed and one AuditLog entry per job (actorId `system:job-auto-close`) | `tests/jobAutoClose.test.ts`, `tests/jobAutoClose.emulator.test.ts` |
| M12i | I6 follow-up F1 (2026-12-10) | `jobService.removeFromHiringTeam`, from the job form's team step (confirmed, takes effect at once); one transaction with its AuditLog entry. The requisition's HM cannot be removed | The existing Jobs `allow update: if isRecruiterOrAdmin()`; no rule change | `sec3-rules.test.ts` "SEC-3 M12i"; flow `client-changes-i6f.spec.ts` "SEC-3: removing someone from the hiring team is explicit and audited, and a stale form does not put them back" |
| M12b (changed) | I6 follow-up F1 (2026-12-10) | `jobService.updateJob`: the hiring team is merged in a transaction on the stored job (keeps everyone, adds only the form's additions against the team it loaded with), audit entry in the same commit | Unchanged | Unit `hiringTeamMerge.test.ts`; flow "SEC-3: a stale job edit keeps a panel member on the hiring team" |
| M13 (changed) | I6.2 audit (2026-12-10) | `applicationService.applyToJob` | Applications create: `otherDocsUrls` only when the job has `allowOtherDocuments`, at most 5 (`get()` on the Job only when documents are attached) | `sec3-rules.test.ts` "APP-3" |
| Read (not a write) | I6.3 (2026-12-10) | `bioDataService.getBioData` | BioData read: a missing record only for the candidate whose Application it would be (`get()` on the Application) | `sec3-rules.test.ts` "SL-6" |
| M51 | Video interviews Wave 5, VI5.5 (2026-12-11) | `interviewService.recordVideoInterviewResult`, InterviewsPage "Record result" (shown by `canRecordVideoResult`, `src/lib/permissions.ts`); audited | `firestore.rules` Interviews `staff/{docId}`: new `hmRecordingVideoResult()` (HM, `uid in panelIds`, `mode == 'async-video'`, `status == 'completed'`), `changedOnly(['result', 'notes', 'updatedAt'])` on update, `keys().hasOnly(...)` on create, and `videoResultValues()` (result one of recommended/on-hold/not-recommended, notes text of at most 5000 characters; wave-auditor #2). Recruiter/admin branch unchanged; the result and its AuditLog entry are written in one batch | `sec3-rules.test.ts` "SEC-3 M51" (7 tests, one allow and one deny each; break-then-fix on the branch, the mode, the panel and the status conditions); unit `permissions.test.ts` M51; flow `INT-3: an HM on the panel records the result of a completed video interview` |
| M41-M50, F8-F17 | Video interviews Wave 0 (2026-12-10) | `videoInterviewService.ts` (kits: create/update/archive/delete, batched with their AuditLog entry); the callables are Wave 1 | `firestore.rules` VideoKits, VideoInterviews (+ `staff/{docId}`) blocks | `sec3-rules.test.ts` "SEC-3 M41" to "SEC-3 M44"; M45-M50 server-side, tested in Wave 1 |

M12h is a placeholder decision (Maina, 2026-12-10) until the client answers:
only hiring managers are added (an admin approver is not); removing someone from a
panel never takes them off the team. Switching to "pickers limited to the hiring
team" is one place: drop the `ensureOnHiringTeam` calls and filter the two pickers.
