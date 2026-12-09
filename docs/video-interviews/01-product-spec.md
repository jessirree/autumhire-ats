# Video Interviews — Product Spec

## 1. The job to be done

A recruiter has 80 applicants for one role and four hours. Phone screening all of them is impossible. Async video interviews let every applicant answer the same 4 to 6 questions on their own time, and let the recruiter get through all 80 in ninety minutes with better signal than a CV gives.

That framing drives every decision below. **Reviewer throughput is the product.** The recording flow just has to not lose answers.

## 2. Requirement traceability

From `RECRUITMENT SYSTEM REQUIREMENTS.docx.md`, this module directly serves:

| Requirement | How |
|---|---|
| Ability to load interview questions | Video kits, backed by reusable templates |
| Ability to record interview scores and results with detailed comments | Per-question scorecard writing into the existing `PanelScore` shape |
| Support for generation of interview reports | Video scores feed `lib/printInterviewReport.ts` |
| Functionality for collaboration between panel members without affecting the results | Independent scoring, scores hidden from other panelists until submitted |
| System should assist in online tracking/monitoring of applicants through each stage | New application statuses and timeline entries |
| Audit trail for all user actions with time and date | `logAudit` on every staff action; server-stamped timestamps on every candidate action |
| No amendments/deletions on applications by the applicant | Submitted answers are immutable; retakes are capped and counted server-side |
| Ability to share candidate profiles through email | Panel share links for video review |
| Different roles and access levels | Staff-only review, token-only candidate access |
| Location independent | Works on mobile web, no install, low-bandwidth mode |

## 3. Scope this session

### Candidate experience

1. Opens an emailed link `/vi/:token`. **No account, no login.**
2. Landing screen: role, company, how many questions, time per question, retakes allowed, deadline. A single "Begin" action.
3. Device check: live camera preview, microphone level meter, a 10-second test recording played back, connection speed estimate. Cannot proceed until camera and mic are confirmed working.
4. Optional practice question that is never stored and never scored.
5. Question runner, per question:
   - question text revealed, think timer counts down (default 30s), candidate may skip ahead to record
   - recording starts, hard cap with visible countdown and a colour shift in the last 15 seconds
   - auto-stop at the cap, or manual stop
   - if retakes remain: review own answer, keep or re-record; if not: answer is submitted immediately on stop
   - upload runs in the background while the candidate reads the next question
6. Completion screen with a summary of what was submitted and a confirmation email.

### Recruiter experience

1. **Kit builder** (`/admin/video-kits`): create reusable question sets. Per question: text, think seconds, max seconds, retakes allowed, optional guidance text for the candidate, and a scoring rubric prompt shown only to reviewers. Kits are duplicable and attachable to any job.
2. **Invite**: from the existing applications or shortlisting screens, select candidates, pick a kit, set a deadline, send. Bulk invite from a multi-select.
3. **Tracker**: invited / opened / in progress / submitted / expired, with time remaining and a one-click reminder.
4. **Review player**: the differentiator. Question text and rubric beside the video, keyboard shortcuts (space to play, J/K to seek, 1-5 to score), auto-advance to the next answer, scoring panel that persists as you go.
5. **Compare grid**: pick one question, watch every candidate's answer to it back to back. This is how a recruiter actually calibrates, and most cheap ATS products do not have it.
6. **Blind review mode**: hides name, photo, age, gender and nationality during scoring. Reduces bias and is defensible against the diversity-ratio reporting the requirements document asks for.
7. **Scorecard**: per-question 1 to 5 plus comments, rolls into an overall recommendation that writes back to the `Interviews` record so existing reports pick it up with no change.

### Integrity

Not surveillance, just defensible signal. Recorded per answer and shown to reviewers as small neutral badges:

- server-stamped `startedAt` and `submittedAt`
- attempt number out of allowed
- count of window blur events during recording
- whether low-bandwidth mode was used
- user agent string

No face detection, no eye tracking, no proctoring theatre. Those generate false accusations and legal exposure.

### Accessibility and reach

These are requirements, not nice-to-haves, given the market:

- **Low-bandwidth mode**: 360p at 600 kbps, auto-offered when the connection estimate is under 1.5 Mbps.
- **Audio-only fallback**: if the camera is unavailable or the candidate chooses it, record audio only. Reviewers see an audio player. A candidate on a weak connection still gets assessed.
- **Extended time accommodation**: a per-invite flag that multiplies think and answer time by 1.5.
- Captions field reserved on every answer for a later transcription pass.
- Full keyboard navigation and visible focus rings on both sides.
- All copy in plain English at a reading level a non-native speaker can follow.

## 4. Deliberately not building

| Not building | Why |
|---|---|
| Live two-way interviews | Different problem, needs WebRTC infrastructure, and scheduling already exists in `interviewService` |
| AI scoring of candidates | Legally risky in hiring, and a bad first impression of the product. Transcription is the useful half and it comes later. |
| Proctoring / face tracking | High false-positive rate, poor optics, weak signal |
| Video editing tools | Not the job |
| Native mobile apps | Mobile web with `getUserMedia` covers it |

## 5. Competitive positioning

What makes this hold up against Willo, Jobma and Spark Hire, which is the comparison a buyer will make:

1. **It is inside the ATS.** No separate login, no CSV sync, scores land on the same candidate record that holds the CV, pre-screening answers and offer.
2. **Compare grid.** Question-first review instead of candidate-first.
3. **Blind review.** Directly supports the bias reporting the requirements document asks for.
4. **Low-bandwidth and audio-only.** Competitors assume broadband. This market does not have it.
5. **Cost.** Zero egress on R2 means video review does not scale the bill. Competitors charge per role or per candidate.

## 6. Pricing-relevant limits (for later, design for them now)

Store enough to enforce these, even if nothing enforces them yet: answers per kit, invites per month per organisation, retention days per plan. Add `retentionDays` to the kit and an `expiresAt` on stored objects so an R2 lifecycle rule can do the deleting.
