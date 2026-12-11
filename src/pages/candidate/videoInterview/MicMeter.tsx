// Video interviews (Wave 3): 12-bar microphone level meter, driven by the
// recorder's audioLevel (0..1). Bars fill with the forest green.
import { cn } from '../../../lib/utils';

const BARS = 12;

export function MicMeter({ level }: { level: number }) {
  const clamped = Math.min(1, Math.max(0, level));
  const lit = Math.round(clamped * BARS);
  return (
    <div
      data-testid="vi-mic-meter"
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className="flex h-6 w-full items-end gap-1"
    >
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          data-lit={i < lit ? 'true' : 'false'}
          className={cn('min-w-0 flex-1 rounded-sm transition-colors', i < lit ? 'bg-autumn-green' : 'bg-muted')}
          style={{ height: `${40 + (i / (BARS - 1)) * 60}%` }}
        />
      ))}
    </div>
  );
}
