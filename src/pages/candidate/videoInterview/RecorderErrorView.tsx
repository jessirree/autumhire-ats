// Video interviews (Wave 3): one place that turns a RecorderError into copy
// and ONE next action, switching on error.recovery (04-recorder-spec section 6).
// The message and action come from the recorder's taxonomy (plain language);
// raw exception text never reaches here.
import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import type { RecorderError } from '../../../lib/videoRecorder';
import { PermissionHelp } from './PermissionHelp';
import { Unsupported } from './Unsupported';

export interface ErrorActions {
  retryDevices(): void;
  retryUpload(): void;
  retake(): void;
  /** Switch the interview to audio only (the page owns the flag). Absent when the kit does not allow it. */
  useAudioOnly?: () => void;
  /** Move on from a question that can no longer be recorded. Absent for practice and the device check. */
  skipQuestion?: () => void;
}

const PRIMARY = 'h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark';
const SECONDARY = 'h-12 w-full border-border bg-card text-base hover:bg-muted';

function Card({ error, children }: { error: RecorderError; children?: ReactNode }) {
  return (
    <section data-testid="vi-error" data-error-code={error.code} role="alert" className="rounded-lg border border-border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-autumn-orange" />
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold text-autumn-charcoal">{error.message}</h2>
          <p className="mt-1 break-words text-sm text-muted-foreground">{error.action}</p>
        </div>
      </div>
      {children ? <div className="mt-5 flex flex-col gap-3">{children}</div> : null}
    </section>
  );
}

export function RecorderErrorView({ error, attemptsLeft, actions }: { error: RecorderError; attemptsLeft: number; actions: ErrorActions }) {
  switch (error.recovery) {
    case 'switch-browser':
      return <Unsupported canUseAudioOnly={error.canUseAudioOnly} onTryAudioOnly={actions.useAudioOnly} />;
    case 'unblock-permission':
      return <PermissionHelp message={error.message} onTryAgain={actions.retryDevices} />;
    case 'audio-only':
      return (
        <Card error={error}>
          {actions.useAudioOnly ? (
            <Button type="button" data-testid="vi-use-audio-only" onClick={actions.useAudioOnly} className={PRIMARY}>
              Use audio only
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={actions.retryDevices} className={actions.useAudioOnly ? SECONDARY : PRIMARY}>
            Try again
          </Button>
        </Card>
      );
    case 'retry-devices':
      return (
        <Card error={error}>
          <Button type="button" data-testid="vi-retry-devices" onClick={actions.retryDevices} className={PRIMARY}>
            Try again
          </Button>
        </Card>
      );
    case 'next-question':
      return (
        <Card error={error}>
          {actions.skipQuestion ? (
            <Button type="button" data-testid="vi-next-question" onClick={actions.skipQuestion} className={PRIMARY}>
              Continue
            </Button>
          ) : null}
        </Card>
      );
    case 'retry-upload':
      return (
        <Card error={error}>
          <Button type="button" data-testid="vi-retry-upload" onClick={actions.retryUpload} className={PRIMARY}>
            Try the upload again
          </Button>
        </Card>
      );
    case 'retake':
      // retake() does nothing with no attempts left, so offer the way on instead.
      return (
        <Card error={error}>
          {attemptsLeft > 0 || !actions.skipQuestion ? (
            <Button type="button" data-testid="vi-retake" onClick={actions.retake} className={PRIMARY}>
              Record this answer again
            </Button>
          ) : (
            <Button type="button" data-testid="vi-next-question" onClick={actions.skipQuestion} className={PRIMARY}>
              Continue
            </Button>
          )}
        </Card>
      );
    case 'rerecord-low-bandwidth':
      return (
        <Card
          error={{
            ...error,
            message: 'Your answer was too large for your connection.',
            action: 'Recording again in low-bandwidth mode makes the file smaller. This does not use up another attempt.',
          }}
        >
          <Button type="button" data-testid="vi-rerecord-low-bandwidth" onClick={actions.retake} className={PRIMARY}>
            Record again in low-bandwidth mode
          </Button>
        </Card>
      );
    case 'contact-recruiter':
      // 'expired' is the whole interview (the page takes over). Otherwise only
      // this question is over: let the candidate go on to the next one.
      return (
        <Card error={error}>
          {error.code !== 'expired' && actions.skipQuestion ? (
            <Button type="button" data-testid="vi-next-question" onClick={actions.skipQuestion} className={PRIMARY}>
              Continue
            </Button>
          ) : null}
        </Card>
      );
    case 'use-new-link':
      // The page shows the full-screen "replaced" screen; this is only the frame before it lands.
      return <Card error={error} />;
    default: {
      const unreachable: never = error.recovery;
      return unreachable;
    }
  }
}
