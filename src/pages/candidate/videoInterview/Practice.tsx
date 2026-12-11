// Video interviews (Wave 3): the practice question, 05-ui-spec section 1.3.
// The same slot as the real runner, with a practice recorder: no token, so
// nothing is ever uploaded, scored or kept.
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import type { RecorderEnv, SessionQuestion } from '../../../lib/videoRecorder';
import { QuestionSlot } from './QuestionSlot';

const PRACTICE_QUESTION: SessionQuestion = {
  id: 'practice',
  order: 0,
  text: 'What did you enjoy most about your last job or course?',
  thinkSeconds: 15,
  maxSeconds: 30,
  attemptsAllowed: 99,
};

interface Props {
  allowAudioOnly: boolean;
  audioOnly: boolean;
  lowBandwidth: boolean;
  env: RecorderEnv;
  onUseAudioOnly(): void;
  onFinish(): void;
}

export function Practice({ allowAudioOnly, audioOnly, lowBandwidth, env, onUseAudioOnly, onFinish }: Props) {
  const [done, setDone] = useState(false);
  return (
    <div data-testid="vi-screen-practice" className="flex flex-col gap-4">
      <div className="rounded-lg border border-border bg-muted p-4">
        <h1 className="text-lg font-semibold text-autumn-charcoal">Practice question</h1>
        <p className="mt-1 text-sm text-muted-foreground">This one is not recorded or scored.</p>
      </div>
      <div className="flex flex-col gap-3">
        <QuestionSlot
          question={PRACTICE_QUESTION}
          number={1}
          total={1}
          practice
          allowAudioOnly={allowAudioOnly}
          audioOnly={audioOnly}
          lowBandwidth={lowBandwidth}
          env={env}
          background={false}
          canReopen={false}
          onSubmitted={() => setDone(true)}
          onUseAudioOnly={onUseAudioOnly}
        />
      </div>
      {done ? (
        <Button type="button" data-testid="vi-start-interview" onClick={onFinish} className="h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark">
          Start the interview
        </Button>
      ) : (
        <Button type="button" variant="ghost" data-testid="vi-skip-practice" onClick={onFinish} className="h-12 w-full text-base text-muted-foreground">
          Skip practice
        </Button>
      )}
    </div>
  );
}
