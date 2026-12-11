// Video interviews (Wave 3): what this is, what you need, the deadline, start.
// 05-ui-spec section 1.1.
import { Clock, Hourglass, ListChecks, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../../components/ui/button';
import { aboutMinutes } from '../../../lib/videoInterviewPolicy';
import type { ViSessionResponse } from '../../../services/videoInterviewService';
import { closesPhrase, deadlineDate, plural, rangeLabel } from './copy';

function Chip({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <li className="flex min-w-0 items-center gap-3 rounded-lg bg-muted p-3">
      <span aria-hidden="true" className="text-autumn-primary">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-lg font-semibold leading-tight text-autumn-charcoal">{value}</span>
        <span className="block break-words text-xs text-muted-foreground">{label}</span>
      </span>
    </li>
  );
}

export function Landing({ session, answeredCount, onBegin }: { session: ViSessionResponse; answeredCount: number; onBegin: () => void }) {
  const qs = session.questions;
  const retakes = qs.map((q) => Math.max(0, q.attemptsAllowed - 1));
  const retakeValue = rangeLabel(retakes);
  const retakesVary = new Set(retakes).size > 1;
  const anyRetakes = retakes.some((r) => r > 0);
  const minutes = aboutMinutes(qs);
  const phrase = closesPhrase(session.expiresAt);
  const date = deadlineDate(session.expiresAt);
  const resuming = answeredCount > 0 && answeredCount < qs.length;

  return (
    <section data-testid="vi-screen-landing" className="mx-auto w-full max-w-lg rounded-lg border border-border bg-card p-5 sm:p-6">
      <p className="text-sm text-muted-foreground">Hello {session.candidateFirstName || 'there'},</p>
      <h1 className="mt-1 break-words text-2xl font-semibold text-autumn-charcoal">Video interview for {session.jobTitle}</h1>
      <p className="mt-1 break-words text-sm text-muted-foreground">{session.companyName}</p>

      {resuming ? (
        <p data-testid="vi-resume-note" className="mt-4 rounded-md bg-autumn-green/10 p-3 text-sm text-foreground">
          You have answered {answeredCount} of {qs.length}. You can carry on where you left off.
        </p>
      ) : null}

      <ul className="mt-5 grid grid-cols-2 gap-3">
        <Chip icon={<ListChecks className="size-5" />} value={String(qs.length)} label={plural(qs.length, 'question', 'questions')} />
        <Chip
          icon={<Hourglass className="size-5" />}
          value={rangeLabel(qs.map((q) => q.thinkSeconds))}
          label="seconds to think"
        />
        <Chip
          icon={<Clock className="size-5" />}
          value={rangeLabel(qs.map((q) => q.maxSeconds))}
          label="seconds to answer"
        />
        <Chip
          icon={<RotateCcw className="size-5" />}
          value={retakeValue}
          label={retakeValue === '1' && !retakesVary ? 'retake allowed' : 'retakes allowed'}
        />
      </ul>

      <p className="mt-4 text-sm text-foreground" data-testid="vi-deadline">
        <span className="font-medium">This interview {phrase}</span>
        {date ? <span className="text-muted-foreground"> ({date})</span> : null}.
      </p>

      <h2 className="mt-5 text-sm font-semibold text-autumn-charcoal">How this works</h2>
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-foreground">
        <li>First we check your camera and microphone.</li>
        <li>For each question you get a moment to think, then you record your answer.</li>
        {anyRetakes ? <li>If you are not happy with an answer, you can record it again.</li> : null}
        <li>Your answers send as you go. Keep this page open until you see "You are done".</li>
      </ol>

      <h2 className="mt-5 text-sm font-semibold text-autumn-charcoal">You will need</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-foreground">
        <li>
          {session.allowAudioOnly
            ? 'A working microphone. A camera is best, but you can answer with audio only.'
            : 'A working camera and microphone.'}
        </li>
        <li>About {minutes} {plural(minutes, 'minute', 'minutes')}.</li>
        <li>A quiet spot.</li>
      </ul>

      <Button
        type="button"
        data-testid="vi-begin"
        onClick={onBegin}
        className="mt-6 h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark"
      >
        Start device check
      </Button>
    </section>
  );
}
