# Post-merge clickthrough

Run against the **deployed site**, not localhost. About 40 minutes.

Covers what changed in this merge and the judgement calls the Playwright suite
cannot make. It deliberately does not duplicate the 24 requirements the suite
already verifies.

Send back: item number, what you expected, what happened, console error if any.

---

## 0. Which build am I looking at

| # | Do this | Expect |
|---|---|---|
| 0.1 | Open the live site, DevTools console, type `window.__BUILD__` | The merged commit SHA and a build timestamp from today. **If this is stale, stop. Nothing below means anything** |
| 0.2 | Hard reload, check the Network tab for failed requests | No 4xx or 5xx on any JS chunk. The gating changed the chunk structure, so a missing chunk is the most likely breakage from this merge |

## 1. The matching revert left no holes

The biggest risk after removing a feature is not that something broke, it is that
something looks half-removed. You are checking for visual debris, which no test
catches.

| # | Do this | Expect |
|---|---|---|
| 1.1 | Sign in as a candidate, open My Profile | No capability or compatibility section. No empty card, no orphaned heading, no gap where it was. The page reads as though it was never there |
| 1.2 | Save the profile, reload | Saves cleanly, values persist, no console error |
| 1.3 | Sign in as admin, check the sidebar | No Skills entry. Nothing misaligned where it was removed |
| 1.4 | Admin → Reports | Loads. No Best-Match Report section, no empty panel, no loading spinner that never resolves |
| 1.5 | Admin → post a job, walk all steps | No required-skills picker, no minimum education, no minimum years of experience. No empty fieldset or stray label |
| 1.6 | Recruiter → Applications, filtered to a job | A **Screening Score** column with real numbers. No Match Score column, no blank column, no column of dashes |
| 1.7 | Sort that column both ways | Sorts correctly, empty values last in both directions |
| 1.8 | Sign out entirely, open a public job advert | The job description reads as prose. No requirement chips, no skills list, no empty section above or below the description |
| 1.9 | Candidate → About Us | No mention of AI-powered candidate matching |

## 2. The two new default screening questions

| # | Do this | Expect |
|---|---|---|
| 2.1 | Post a new job, reach the screening-questions step | "Highest level of education completed" and "Total years of relevant work experience" are already there |
| 2.2 | Try to edit either question's wording | Not editable. A "Standard question" badge or equivalent explains why |
| 2.3 | Try to delete either | Not possible |
| 2.4 | Add a third question of your own | Works normally, sits alongside the two standard ones |
| 2.5 | Set scores on all three questions' answers | Accepts the scores, totals look right |
| 2.6 | Publish the job, then apply to it as a candidate | Both questions appear. Education is a dropdown, not free text. Experience only accepts a number |
| 2.7 | Try to submit with either left blank | Behaves the way you want it to. **Decide now whether these should be required**, because the answer changes whether the data is reliable |
| 2.8 | Submit, then view the application as a recruiter | Both answers show, with the score you configured |
| 2.9 | Open **an existing job** created before this merge | The two questions are **absent**. This is intended, there is no backfill. Confirm it does not look broken |

## 3. The export, read as a recruiter would

Playwright checked the cells. You are checking whether it is usable.

| # | Do this | Expect |
|---|---|---|
| 3.1 | Applications filtered to a job → export to Excel | Downloads and opens |
| 3.2 | Read the header row | Obvious which column is the candidate's score and which is the question's maximum. If you cannot tell at a glance, the client will not either |
| 3.3 | Check row order | Highest total score first |
| 3.4 | Find a candidate with an unscored question | That question is excluded from both the total and the maximum, and the row says how many questions were scored. **It must not count as zero** |
| 3.5 | Check a candidate who skipped an optional question | Same treatment, not a zero |
| 3.6 | Sense-check one candidate's total by hand | The arithmetic is right. The requirements document explicitly demands rankings be mathematically correct |

## 4. One application end to end

The single most valuable thing in this list. Nothing else proves the product works.

| # | Do this | Expect |
|---|---|---|
| 4.1 | As a new candidate, register and apply to a job with CV and cover letter | Submits |
| 4.2 | Check your inbox | A confirmation email arrives |
| 4.3 | Try to apply to the same job again | Blocked, with a readable message. Not a raw Firestore error |
| 4.4 | As recruiter, move the application through screening and shortlisting | Status changes stick through a reload |
| 4.5 | Schedule an interview | Saves |
| 4.6 | As that candidate, open the dashboard | Date, time, mode, location, duration and instructions are all visible. **No panel score or panellist name anywhere** |
| 4.7 | As two different panellists, score the interview | Both scores survive, average reflects both |
| 4.8 | Make an offer, accept it as the candidate | Status reaches Hired, hiring manager is notified |
| 4.9 | Download that candidate's CV from the detail page | Saves under the renamed pattern, not the Storage filename |
| 4.10 | Mass-download all CVs for the job | Zip downloads and opens. **Add a cover letter to one candidate first** — that path has never run against real data |

## 5. Errors and noise

| # | Do this | Expect |
|---|---|---|
| 5.1 | Keep the console open throughout | No red errors. React warnings are worth reporting but not blocking |
| 5.2 | Note anything that takes more than about three seconds | The main bundle is 2.47 MB, so first load on mobile data is the thing to watch |
| 5.3 | Open the site on your phone over mobile data | Loads in a tolerable time and the layout holds |

---

## Known and deliberate, do not report as bugs

- `JOB-TEST-9001` and six test applications are live on the public job board.
  Left there on purpose while the site is not live. **Must be removed before
  go-live.**
- Existing jobs have no education or experience question. No backfill, by design.
- Interview invitation emails are not sent. The candidate dashboard is the only
  channel, which is why item 4.6 matters.
- Sharing a candidate's CV and cover letter by email does not work. `mailto:`
  cannot carry attachments. Open requirement LL-9.
- No Excel or document import exists anywhere. Open requirement FLEX-1.
- A job's Cancelled status is unreachable from any screen. Open, part of JA-4.
- Three pre-existing typecheck errors in `rich-text-editor.tsx`,
  `PrescreeningBuilder.tsx` and `questionBankService.ts`.

## If you are short on time

Do **§0, §1.1, §1.8, §2.6, §3.4 and all of §4**. Section 0 tells you whether the
rest is meaningful, §1.1 and §1.8 are the two places the revert is visible to a
candidate, §2.6 and §3.4 are the new work, and §4 is the only thing that proves
the product does its job.
