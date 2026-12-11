// Video interviews (Wave 3): the state dot and its label, colours per
// 05-ui-spec section 0. Under prefers-reduced-motion the dot is static.
import type { RecorderStatus } from '../../../lib/videoRecorder';
import { cn } from '../../../lib/utils';

interface Look {
  label: string;
  dot: string;
  text: string;
}

const SLOW = 'motion-safe:animate-pulse motion-reduce:animate-none';
const FAST = 'motion-safe:animate-pulse motion-safe:[animation-duration:0.6s] motion-reduce:animate-none';

export function lookFor(status: RecorderStatus, secondsLeft: number): Look {
  switch (status) {
    case 'idle':
    case 'requesting-permission':
    case 'ready':
      return { label: 'Ready', dot: 'bg-muted-foreground', text: 'text-muted-foreground' };
    case 'countdown':
      return { label: 'Get ready', dot: 'bg-muted-foreground', text: 'text-muted-foreground' };
    case 'recording':
      if (secondsLeft <= 5) return { label: 'Recording', dot: cn('bg-autumn-red', FAST), text: 'text-autumn-red' };
      if (secondsLeft <= 15) return { label: 'Recording', dot: cn('bg-autumn-orange', SLOW), text: 'text-autumn-orange' };
      return { label: 'Recording', dot: cn('bg-autumn-red', SLOW), text: 'text-autumn-red' };
    case 'stopping':
      return { label: 'Saving', dot: 'bg-autumn-blue', text: 'text-autumn-blue' };
    case 'review':
      return { label: 'Review', dot: 'bg-muted-foreground', text: 'text-muted-foreground' };
    case 'uploading':
      return { label: 'Uploading', dot: cn('bg-autumn-blue', SLOW), text: 'text-autumn-blue' };
    case 'submitted':
      return { label: 'Sent', dot: 'bg-autumn-green', text: 'text-autumn-green' };
    case 'error':
      return { label: 'Needs attention', dot: 'bg-autumn-red', text: 'text-autumn-red' };
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

export function RecordingIndicator({ status, secondsLeft }: { status: RecorderStatus; secondsLeft: number }) {
  const look = lookFor(status, secondsLeft);
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm font-medium', look.text)} data-testid="vi-indicator">
      <span aria-hidden="true" className={cn('size-2.5 rounded-full', look.dot)} />
      {look.label}
    </span>
  );
}
