// Video interviews (Wave 3): the done screen, 05-ui-spec section 1.5.
// No link into the app: this flow has no sign-in, so it cannot know whether
// the candidate has an account.
import { CheckCircle2 } from 'lucide-react';
import type { SessionQuestion } from '../../../lib/videoRecorder';
import { formatClock } from './copy';

interface Props {
  companyName: string;
  questions: readonly SessionQuestion[];
  /** Answers recorded in this visit, in seconds. Earlier ones are just "Answered". */
  durations: Readonly<Record<string, number>>;
  skipped?: readonly string[];
}

export function Completion({ companyName, questions, durations, skipped = [] }: Props) {
  // With a question not recorded the server has NOT submitted the interview
  // (it submits only when every question has an answer, 03 viFinalizeAnswer
  // step 6) and sends no confirmation email. Say so plainly rather than
  // claim "done". What a partial interview should become is a decision for
  // Maina (Waves 3+4 report).
  const partial = skipped.length > 0;
  return (
    <section data-testid="vi-screen-complete" className="rounded-lg border border-border bg-card p-6 sm:p-8">
      <div className="text-center">
        <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-autumn-green/10">
          <CheckCircle2 aria-hidden="true" className="size-8 text-autumn-green" />
        </div>
        <h1 className="mt-4 text-2xl font-semibold text-autumn-charcoal">{partial ? 'Thank you' : 'You are done'}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {partial
            ? 'The answers you recorded have been sent. We could not record every question.'
            : 'Thank you. Your answers have been sent.'}
        </p>
      </div>
      {questions.length > 0 ? (
      <ul className="mt-6 divide-y divide-border rounded-md border border-border">
        {questions.map((q, i) => {
          const seconds = durations[q.id];
          const wasSkipped = skipped.includes(q.id);
          return (
            <li key={q.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
              <span className="min-w-0 break-words text-foreground">Question {i + 1}</span>
              <span className="shrink-0 text-muted-foreground">
                {wasSkipped ? 'Not recorded' : seconds !== undefined ? `Answered, ${formatClock(seconds)}` : 'Answered'}
              </span>
            </li>
          );
        })}
      </ul>
      ) : null}
      <p className="mt-6 text-center text-sm text-foreground" data-testid={partial ? 'vi-complete-partial' : undefined}>
        {partial
          ? `${companyName || 'The team'} can see which questions were not recorded and will be in touch about what happens next.`
          : `We have emailed you a confirmation. ${companyName || 'The team'} will be in touch.`}
      </p>
      <p className="mt-2 text-center text-sm text-muted-foreground">You can close this page now.</p>
    </section>
  );
}
