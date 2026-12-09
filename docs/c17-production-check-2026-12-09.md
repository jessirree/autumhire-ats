# C17 production check, 2026-12-09

C17: some shortlisted candidates were missing from the interview scheduling
list. Wave I batch I2 found one code cause that fits: `getAllApplications` and
`getApplicationsForJob` used `orderBy('appliedAt')`, which silently drops any
Application without `appliedAt` (fixed in 6f75007). The other suspect was a
status stored outside the `ApplicationStatus` union or in odd casing, which
the status filters would not match. Nothing in the app creates either shape,
so whether production had them was unproven. This check answers that.

## How it was run

`node scripts/check-applications-shape.cjs serviceAccountKey.json`, against
project `autumhire2-4a087`, 2026-12-09, after the I3 rules, frontend and
interview migration went live. Read-only: the script makes no writes. Output,
verbatim (it lists document ids and status values only; none were found):

```
Project: autumhire2-4a087
Read-only: nothing is written.

Applications scanned:                                19
No appliedAt:                                        0
  of which shortlisted (any casing):                 0
Status outside the ApplicationStatus union:          0
  of which a valid status in odd casing/whitespace:  0

Count per stored status value:
    "interview"          8
    "shortlisted"        5
    "applied"            3
    "longlisted"         1
    "rejected"           1
    "offer"              1
```

## What it shows

- All 19 production Applications have `appliedAt`, and every status is one of
  the `ApplicationStatus` values, in canonical casing. Production has neither
  shape the I2 fix and the scheduler's status handling guard against.
- So neither suspect explains C17 in production today. The I2 changes stand
  (they are correct whatever the data), but they did not fix a live
  occurrence of these shapes.

## What it does not show

- Whether production had such documents when the client saw C17. The check
  reads current data only; a document since edited or deleted would not show.
- Any cause outside the Application documents. The pre-I2 scheduler was
  replaced in I2 (schedule from a job, 07ab08b), so a cause in the old
  scheduler's own candidate list would also be gone, but it is not proven.

## Next

Ask the client to retry scheduling on the deployed I2/I3 scheduler: pick the
job, and check every shortlisted candidate is listed. If one is missing, note
the job and candidate so the case can be traced from that document.
