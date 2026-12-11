// Video interviews (Wave 3): every screen that is not part of the happy path.
// Each is standalone, plain and ends with something the candidate can do.
import type { ReactNode } from 'react';
import { CloudOff, Link2Off, CalendarX, Ban, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Skeleton } from '../../../components/ui/skeleton';
import type { RecorderError } from '../../../lib/videoRecorder';

function StatusCard({ testId, icon, title, children }: { testId: string; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section data-testid={testId} className="rounded-lg border border-border bg-card p-6 text-center sm:p-8">
      <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted">{icon}</div>
      <h1 className="mt-4 break-words text-xl font-semibold text-autumn-charcoal">{title}</h1>
      <div className="mt-2 space-y-2 break-words text-sm text-muted-foreground">{children}</div>
    </section>
  );
}

export function LoadingScreen() {
  return (
    <section data-testid="vi-screen-loading" aria-busy="true" aria-label="Loading your interview" className="rounded-lg border border-border bg-card p-6">
      <Skeleton className="h-6 w-3/4" />
      <Skeleton className="mt-3 h-4 w-1/2" />
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
      <Skeleton className="mt-6 h-12 w-full" />
    </section>
  );
}

export function InvalidLinkScreen() {
  return (
    <StatusCard testId="vi-screen-invalid" icon={<Link2Off aria-hidden="true" className="size-6 text-autumn-orange" />} title="This link isn't working">
      <p>If we emailed you a newer link, please use that one.</p>
      <p>Otherwise contact the recruiter who invited you.</p>
    </StatusCard>
  );
}

export function ExpiredScreen({ message, action }: { message?: string; action?: string }) {
  return (
    <StatusCard testId="vi-screen-expired" icon={<CalendarX aria-hidden="true" className="size-6 text-autumn-orange" />} title="This interview is closed">
      <p>{message ?? 'We are sorry. The deadline for this interview has passed.'}</p>
      <p>{action ?? 'Please contact the recruiter who invited you. They may be able to help.'}</p>
    </StatusCard>
  );
}

export function CancelledScreen() {
  return (
    <StatusCard testId="vi-screen-cancelled" icon={<Ban aria-hidden="true" className="size-6 text-muted-foreground" />} title="This interview was cancelled">
      <p>You do not need to do anything here.</p>
      <p>If you think this is a mistake, please contact the recruiter who invited you.</p>
    </StatusCard>
  );
}

export function ErrorScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <StatusCard testId="vi-screen-error" icon={<CloudOff aria-hidden="true" className="size-6 text-autumn-orange" />} title="We could not load your interview">
      <p>This is usually a weak connection. Nothing you did caused it.</p>
      <Button
        type="button"
        data-testid="vi-retry-load"
        onClick={onRetry}
        className="mt-4 h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark"
      >
        <RefreshCw aria-hidden="true" />
        Try again
      </Button>
    </StatusCard>
  );
}

/** D-N1: the link was rotated. The heading is the exact sentence; no retry, nothing in this tab recovers. */
export function ReplacedScreen({ error }: { error: RecorderError }) {
  return (
    <StatusCard testId="vi-screen-replaced" icon={<Link2Off aria-hidden="true" className="size-6 text-autumn-orange" />} title="This link was replaced. Check your email for the new one.">
      <p>{error.action}</p>
    </StatusCard>
  );
}
