# Video Interviews — UI Spec

Two audiences, two visual registers, one theme.

## 0. Theme rules (both sides)

Use only the tokens listed in `CLAUDE.md`. **Zero raw hex in new code.** `vi-verifier` greps for `#[0-9a-fA-F]{3,6}` in new files and any hit is a finding.

Standard recipes already used across the app:

- Surface: `bg-card rounded-lg border border-border p-6`
- Primary action: `bg-autumn-primary text-white hover:bg-autumn-dark rounded-md px-4 py-2 font-medium transition-colors`
- Secondary action: `border border-border bg-card hover:bg-muted rounded-md px-4 py-2`
- Muted body text: `text-muted-foreground`
- Page heading: `text-2xl font-semibold text-autumn-charcoal`
- Focus ring: `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`

Reuse `src/components/ui/*` (button, card, dialog, progress, badge, tabs, select, slider, textarea, tooltip, alert-dialog, sonner) and `src/components/ats/StatusBadge.tsx`. Do not build new primitives.

Recording state colours, mapped to existing palette variables:
- ready / idle → `--muted-foreground`
- recording → `--fiery-red` with a slow pulse
- last 15 seconds → `--pumpkin-orange`
- last 5 seconds → `--fiery-red`, faster pulse
- uploading → `--sky-blue`
- submitted → `--forest-green`

Respect `prefers-reduced-motion`: replace pulses with a static dot.

---

## 1. Candidate flow — `/vi/:token`

Public route, rendered **outside** `ProtectedRoute` and **outside** `DashboardLayout`. It has its own minimal chrome: logo, job title, question counter, nothing else. No sidebar, no nav, no logout. The candidate should not be able to wander into the app.

Mobile-first. Design at 360px, then let it breathe. A recruiter will test on a laptop; most candidates will be on a phone.

### 1.1 Landing

Centred card, max-width `max-w-lg`. Contains:

- "Video interview for **{jobTitle}**"
- Four stat chips: number of questions, seconds to think, seconds to answer, retakes allowed
- Deadline, with relative phrasing ("closes in 3 days")
- A short "how this works" list, four lines maximum
- "You will need: a working camera and microphone, about {n} minutes, a quiet spot"
- Primary button: "Start device check"

If `status === 'submitted'`, replace the whole card with the completion screen. If expired, a plain apology card with the recruiter's contact route.

### 1.2 Device check

- Live mirrored preview (`transform: scaleX(-1)` on the video element only, never on the recorded stream)
- Microphone level meter: 12 bars, filling with `--forest-green`, driven by `audioLevel`
- Camera and microphone selectors (`enumerateDevices`) when more than one exists
- Connection readout: "Your connection looks {good|limited}" with a low-bandwidth toggle, pre-set from the estimate
- Audio-only toggle when `allowAudioOnly`
- A 10-second test recording with immediate playback, and a "sounds and looks right" confirmation checkbox
- Continue is disabled until the checkbox is ticked

Permission denial replaces this panel with the platform-specific unblock instructions from the error taxonomy. Detect iOS vs Android vs desktop and show only the relevant steps.

### 1.3 Practice question (when `practiceEnabled`)

Identical to the real runner, labelled clearly as practice, discarded on completion. Never uploaded. One line above it: "This one is not recorded or scored."

### 1.4 Question runner

Layout, stacked on mobile, side-by-side from `md`:

- **Top bar**: "Question {n} of {total}", a thin `Progress` bar, and the recording indicator
- **Question panel**: the text at `text-lg leading-relaxed`, guidance below in `text-muted-foreground text-sm`
- **Video panel**: the preview, `aspect-video` on desktop, `aspect-[3/4]` on mobile portrait, `rounded-lg overflow-hidden bg-autumn-charcoal`
- **Timer**: large monospace digits, colour per the state map. During the think phase it reads "Recording starts in 0:28" with a "Start now" button. During recording it counts down the answer cap.
- **Controls**: one primary action at a time. Think phase → "Start now". Recording → "Stop". Review → "Use this answer" primary and "Record again ({k} left)" secondary.

Upload runs in the background. Show it as a slim inline bar with "Uploading your answer" and never block advancing to the next question's think phase on it. Do block final submission until every upload resolves.

Never show a question's text before its think timer starts. That is the integrity guarantee; the client must not have the next question's text in the DOM either — fetch is fine since `viSession` returns all of them, but render only the current one.

### 1.5 Completion

- Green check, "You are done"
- A list of the questions with duration answered
- "We have emailed you a confirmation. {Company} will be in touch."
- No link into the app unless the candidate has an account, in which case one button to their dashboard

---

## 2. Staff flow

All under `DashboardLayout`, matching the density and rhythm of `ApplicationsPage.tsx` and `InterviewsPage.tsx`.

### 2.1 Kit builder — `/admin/video-kits`

Model the interaction on `PrescreeningBuilder.tsx`, which already does drag-ordered question editing with `react-dnd`. Reuse that pattern rather than inventing one.

- Left: list of kits with search, duplicate, archive
- Right: the editor. Kit title, description, optional job link, practice toggle, audio-only toggle, retention days
- Question rows, drag-reorderable: text, guidance, rubric (badged "reviewers only"), think seconds, max seconds, retakes
- A live "candidate will spend about {n} minutes" readout
- Save writes through `videoInterviewService`, calls `logAudit`, toasts on success

### 2.2 Invite

A dialog launched from `ApplicationsPage` and `ShortlistingPage` with candidates multi-selected.

- Kit select, deadline select (3 / 7 / 14 days or custom), extended-time checkbox with a one-line explanation, optional message
- Preview of the email
- On send, show the `created` / `skipped` split plainly; skipped rows list the reason

### 2.3 Tracker — `/recruiter/video-interviews`

A table in the house style: candidate, job, kit, status badge, invited, deadline with a relative countdown, progress ("3 of 5"), actions (review, remind, cancel). Filters for job, status and kit. Bulk remind.

Status badge colours extend `StatusBadge.tsx`: invited → muted, opened → sky blue, in-progress → golden yellow, submitted → forest green, expired → charcoal, cancelled → muted.

### 2.4 Review player — `/recruiter/video-interviews/:id`

The throughput surface. Get this right.

Two columns from `lg`, stacked below.

**Left, the player:**
- `<video controls playsInline>` with the signed URL, `rounded-lg`, `bg-autumn-charcoal`
- Below it: question tabs or a vertical list, each showing duration and a checkmark once scored
- Playback speed control (1x, 1.25x, 1.5x, 2x). Recruiters watch at 1.5x. This single control is worth more reviewer time than any other feature here.
- Integrity badges, small and neutral: attempt 2 of 3, 1 tab switch, audio only, low bandwidth. Tooltip explains each. Never phrase them as accusations.

**Right, the scorecard:**
- The rubric for the current question, in a `bg-muted` panel
- 1 to 5 score as five buttons, not a slider, because it is faster and unambiguous
- Comments textarea
- Auto-advance toggle, on by default: scoring a question plays the next one
- Sticky footer: overall recommendation (recommended / on hold / not recommended), overall notes, "Submit scorecard"

**Keyboard shortcuts**, listed in a `?` tooltip: space play/pause, J and L seek 5s, K play/pause, 1 to 5 score, N next question, B toggle blind mode.

**Blind review mode**, a toggle in the header: replaces the candidate's name with "Candidate #{shortId}", hides the photo, and hides age, gender and nationality wherever they appear on this page. Persist the choice in component state for the session. Show a small banner while it is on so the reviewer knows what they are seeing.

Scores from other panelists are hidden until this reviewer submits theirs. After submission, show all of them side by side with the average. This is the "collaboration without affecting results" requirement.

### 2.5 Compare grid — `/recruiter/video-interviews/compare?job={jobId}&question={questionId}`

- Question selector at the top
- Grid of candidate cards, `grid-cols-1 md:grid-cols-2 xl:grid-cols-3`, each with a poster frame, name (or blind label), duration and current score
- Click plays inline; playing one pauses the others
- A "play all in sequence" control that walks the grid
- Sort by current score, by submission time, or random (random reduces order bias, and saying so in a tooltip is a good look)

### 2.6 Candidate dashboard entry

On `CandidateDashboard.tsx`, add a card when the signed-in candidate has a pending video interview: job title, deadline countdown, "Start video interview" linking to `/vi/{token}` — the dashboard cannot know the raw token, so it links to a `viResolveLink` callable that returns the link for the signed-in owner, or simply instructs them to use the emailed link. Prefer the callable; falling back to "check your email" is acceptable if time is short.

---

## 3. Empty, loading and error states

Every list gets all three. Follow the existing pattern in `ApplicationsPage.tsx`.

- Loading: skeletons from `components/ui/skeleton.tsx`, never a bare spinner on a table
- Empty: an icon, one sentence, and the primary action that fills it
- Error: one sentence, a retry button, and no stack traces

## 4. Copy tone

Plain, warm, short. The candidate is nervous and possibly on a metered connection. "Take a moment to think, then answer" beats "Preparation phase initiated". Never use the word "proctoring". Never imply the candidate is being watched for cheating.
