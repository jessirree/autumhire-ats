# Autumhire ATS

Applicant Tracking System — React + TypeScript + Vite frontend, Firebase (Auth, Firestore, Storage) backend.

## Run locally

```
npm install
npm run dev
```

Requires `.env.local` with the `VITE_FIREBASE_*` keys.

## Accounts & roles — read this first

Every user has a `role` on their document in the Firestore `Users` collection. **The role decides which dashboard you land on after signing in:**

| role in Firestore | Lands on            | Interface                                        |
| ----------------- | ------------------- | ------------------------------------------------ |
| `admin`           | /admin/dashboard    | System administration (users, jobs, reports)     |
| `recruiter`       | /recruiter/dashboard| Requisitions, adverts, screening, offers         |
| `hiring-manager`  | /hiring/dashboard   | Approvals, shortlisting, interviews              |
| `candidate`       | /candidate/dashboard| Application tracker + open vacancies             |

- Signing up through the app **always creates a candidate account.**
- Staff accounts are created/promoted by an admin in **Admin → User Management**.
- **First admin (one-time):** open Firebase Console → Firestore → `Users` → your user document → set `role` to `admin`, then sign out and back in.
- If you sign in and see the candidate page when you expected the admin dashboard, your account's role is `candidate` — fix it as above.

## Deploy Firebase config

```
firebase deploy --only firestore:rules,firestore:indexes
```

(Add `,storage` once Firebase Storage is enabled — see Feature flags below.)

## Feature flags

`src/lib/featureFlags.ts` → `STORAGE_ENABLED = false` while Firebase Storage
is not yet provisioned (requires the Blaze plan). While off, document uploads
are skipped gracefully: candidates can apply without attachments, and the
profile-CV / RSS features show a friendly notice. **Flip to `true` when
Storage is set up — that is the only change needed.**

## Video interviews

Async (one-way) video interviews: a candidate records answers at
`/vi/<token>` (public, no sign-in; the emailed token is the only key) and
staff review them under *Video interviews* in the sidebar. Spec:
`docs/video-interviews/` (02 data model, 03 API contract, with their dated
deltas). The whole module is behind `VIDEO_INTERVIEWS_ENABLED` in
`src/config/features.ts`. Video bytes never pass through Firestore or the
functions: the browser uploads straight to Cloudflare R2 with presigned URLs,
and playback uses a 15-minute signed GET.

**Buckets (Cloudflare R2, both private, no public domain):**
`autumhire-v1` for production and `autumhire-v1-dev` for development and the
emulator. Account id `447923646e85aa6101e742721845f82b` (not a secret).

**Bucket CORS** (bucket › Settings › CORS policy, on both buckets; add every
domain the app is served from):

```json
[{
  "AllowedOrigins": ["https://YOUR-PRODUCTION-DOMAIN", "http://localhost:5173", "http://localhost:4173"],
  "AllowedMethods": ["PUT", "POST", "GET", "HEAD"],
  "AllowedHeaders": ["content-type", "x-amz-*"],
  "ExposeHeaders": ["ETag"],
  "MaxAgeSeconds": 3600
}]
```

`ExposeHeaders: ["ETag"]` is required: without it multipart uploads cannot
read the part ETags. `:4173` is the preview server the Playwright suite uses.

**Secrets.** Two R2 secrets, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`
(an R2 API token with Object Read & Write on the two buckets only). Set them
in Secret Manager; the CLI prompts for the value, so nothing lands in shell
history or a file:

```
firebase functions:secrets:set R2_ACCESS_KEY_ID
firebase functions:secrets:set R2_SECRET_ACCESS_KEY
```

For the emulator only, the same two names go in `functions/.secret.local`
(gitignored, never committed, never pasted anywhere) as
`R2_ACCESS_KEY_ID=` and `R2_SECRET_ACCESS_KEY=` lines. The video tests that
use the real dev bucket run only when that file exists.
The functions that email (invite, remind, resend, the sweeper) also use the
existing `SMTP_PASSWORD` secret.

**Secret Manager access for the functions.** The functions run as the
project's default compute service account,
`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`. Before deploying
them, grant it **Secret Manager Secret Accessor** on `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY` (Google Cloud console › Security › Secret Manager ›
the secret › Permissions › Grant access), as was done for `SMTP_PASSWORD`.
With gcloud: `gcloud secrets add-iam-policy-binding R2_ACCESS_KEY_ID --member=serviceAccount:<PROJECT_NUMBER>-compute@developer.gserviceaccount.com --role=roles/secretmanager.secretAccessor`
(and the same for `R2_SECRET_ACCESS_KEY`).

**Plain config** (not secrets) goes in `functions/.env.<project-id>` for
deploys and `functions/.env.local` for the emulator; the key names are in
`functions/.env.example`: `R2_ACCOUNT_ID`, `R2_BUCKET`, `VI_COMPANY_NAME`,
`VI_ALLOWED_ORIGINS` (exact origins, comma-separated, never `*`), and the
existing `APP_BASE_URL`, which builds the emailed `/vi/<token>` links. On the
frontend, `VITE_VI_API_BASE` in `.env` is optional (see `.env.example`).

**Hosting.** `vercel.json` sends `Referrer-Policy: no-referrer` on
`/vi/(.*)`, so the token in the URL never leaks in a Referer header, and its
SPA rewrite serves `/vi/*` from `index.html`. `vite preview` does not read
`vercel.json`; check the header on the deployed site
(`curl -sI https://YOUR-PRODUCTION-DOMAIN/vi/x`).

**Deploy, in this order** (each is its own step; `pnpm build` ships none of
them):

1. `firebase deploy --only firestore:rules,firestore:indexes`
2. Grant the Secret Manager access above, then deploy every video function by
   name (never the whole codebase):
   ```
   firebase deploy --only functions:createVideoInterviewInvites,functions:viSession,functions:viStartAnswer,functions:viFinalizeAnswer,functions:viSkipQuestion,functions:viPlaybackUrl,functions:viSubmitScore,functions:viCancelInvite,functions:viSendReminder,functions:viResendMyLink,functions:viSweepExpired
   ```
3. The frontend (Vercel deploys on push to the deployed branch).

---

## Status: what's done ✅

### End-to-end recruitment pipeline (all on Firestore, no mock data)

- **Positions & requisitions** — pre-loaded positions; requisitions with auto reference numbers (`REQ-YYYY-####`), single/multi-level approvals, internal/external flag, and **mandatory job grade** (Job Evaluation requirement) shown to approvers.
- **Job adverts** — full advert builder (details, application-form config, screening questions, hiring team, settings); auto reference numbers (`JOB-YYYY-####`); statuses Pending / Active / Closed / **Re-advertised** / Cancelled; auto-close at deadline; confidential & internal-only postings; duplicate-from-existing; optional recruitment-cost field; validation blocks incomplete adverts.
- **Public careers page** — only live, external, non-confidential adverts are visible (enforced by security rules); closed jobs show "no longer available"; candidates subscribe to **job alerts** (notified when a job goes live).
- **Applications** — candidate accounts with persisted profiles; bio-data capture (gender, nationality, DOB, location); prevention of duplicate applications; blocked on closed jobs; accuracy declaration + consent; per-job **pre-screening questions with auto-scoring** (points + expected answers); internal/ex-employee flags; source tracking.
- **Screening & long-listing** — score-ranked screening view with knockout analysis; bulk status updates; candidate CRM with search/filter and cross-job history; CSV export.
- **Shortlisting** — hiring-manager review with rationale prompts and panel comments (collaboration notes).
- **Interviews** — scheduling with panel, questions, mode/location; per-panelist scores and comments; completion with result + report notes; candidate notified; **printable/exportable evaluation report** (per-panelist scores, average, consensus & recommendation) opened in a print-optimised window.
- **Reference checks** — auto-generated referee emails (mailto draft) from application data; responses recorded.
- **Offers** — creation with optional HM approval step; send to candidate; **candidate accepts/declines from their own dashboard**; recruiter finalizes the hire; regret notifications to remaining candidates; onboarding handoff CSV export of hired candidates.
- **Notifications** — every event (application received, status changes, interview invites, offers, regrets, job alerts) is written to a `Notifications` collection, shown in an in-app bell (staff + candidates). The same collection is the outbox for the future email sender.
- **Reports** — computed from live data: gender/age/nationality distributions, source of application, funnel per department, time-to-fill, offer accept rate, internal-hire ratio, cost-per-hire & vacancy costs; date/department filters; CSV export.
- **Admin** — user management with roles; **template management** (email/interview/job-ad templates with placeholders); **workflow configuration** (named stage pipelines used by the job builder); **pre-screening question library** (shared bank, one-click add into any job); **audit trail viewer** (every action logged with who/when/what).
- **Sharing** — LinkedIn / X / WhatsApp / copy-link share for live adverts; RSS feed generator (behind the storage flag).
- **Security** — role-based Firestore rules for every collection; candidates can never edit applications after submission; audit log is append-only; candidate offer-response rule is tightly scoped.

### Workflow & data-management UX

- **Modern dialogs** — every native browser `alert/confirm/prompt` across all dashboards has been replaced with **sonner toasts** and **accessible, promise-based confirm / input modals** (focus-trapped, keyboard-navigable, `await`-able). Mounted once at the app root.
- **Share candidate profile** — one-click **email draft** (`mailto:`, prefilled subject + concise summary of bio-data, screening scores and panelist history) plus **Copy full summary** to clipboard for the complete profile (works around mailto length limits).
- **Bulk archiving** — bulk-select checkboxes on the recruiter Job Adverts, recruiter Applications and admin Jobs tables to **archive** filled/cancelled adverts and historical candidate files out of active views (and **unarchive** them back). Never hard-deletes — sets an `archived` flag; bulk writes are chunked into batches of ≤500. A **Show archived** toggle switches each table between active and archived views. No new composite indexes required (archived filtering is client-side, consistent with the existing readers).
- **Static content** — removed the leftover Plan Selection / Payment template pages and their routes; Terms of Service, About Us and Contact pages carry real, presentable copy.

### Verified

- `tsc --noEmit`: **0 errors** · `vite build`: passing (2,474 modules).

## Status: what's left ⏳

### Blocked on decisions/infrastructure (paused deliberately)

- **Firebase Storage** (needs Blaze plan / card, or the cPanel alternative): CV & cover-letter uploads, profile CV, job-description attachments, RSS feed file. Code is done — flip `STORAGE_ENABLED` when ready.
- **Email sending**: notifications are queued in Firestore; connect the Trigger Email extension (Blaze + SendGrid/Resend) **or** a cPanel PHP mailer on autumhire.com. Small `notify()` change once decided.
- **Automated Firestore backups** (console task, needs Blaze).

### Remaining work (not blocked)

- Deploy a demo (Firebase Hosting free tier, or cPanel subdomain).
- Full end-to-end test pass of the pipeline with real accounts.

### Descoped

- **CSV / Excel import of positions & candidates** — removed from scope: the client attaches candidates to specific jobs (not a standalone talent bank), runs only a handful of trial accounts, and has no bulk-import use case.

## Structure

- `src/services/` — all Firestore/Storage access (jobs, applications, interviews, offers, requisitions, notifications, templates, workflows, question bank, job alerts, feed, audit, profiles)
- `src/pages/{admin,recruiter,hiring-manager,candidate}/` — role-specific pages
- `src/lib/featureFlags.ts` — temporary infrastructure switches
- `firestore.rules`, `storage.rules`, `firestore.indexes.json` — security rules & indexes (roles enforced server-side)

## Data credits

- **Place names** for the location type-ahead (job location, job board filter) come from [GeoNames](https://www.geonames.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). `src/data/locations.json` is generated by `node scripts/build-locations.cjs` from GeoNames' `countryInfo.txt` and `cities15000` (every place over 15,000 people); re-run it to refresh the list.
