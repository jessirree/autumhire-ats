// Video interviews (Wave 3): this browser cannot record. Names the browsers
// that can, and offers audio only when the recorder says it would work.
import { MonitorX } from 'lucide-react';
import { Button } from '../../../components/ui/button';

export function Unsupported({ canUseAudioOnly, onTryAudioOnly }: { canUseAudioOnly: boolean; onTryAudioOnly?: () => void }) {
  return (
    <section data-testid="vi-screen-unsupported" className="rounded-lg border border-border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <MonitorX aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-autumn-orange" />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-autumn-charcoal">This browser cannot record your interview</h2>
          <p className="mt-1 text-sm text-muted-foreground">Please open this same link in one of these browsers:</p>
        </div>
      </div>
      <ul className="mt-3 list-disc space-y-1 pl-9 text-sm text-foreground">
        <li>Chrome</li>
        <li>Safari 14.3 or newer</li>
        <li>Firefox</li>
        <li>Edge</li>
      </ul>
      <p className="mt-3 text-sm text-muted-foreground">
        If you opened the link inside an email or chat app, use the menu to open it in your browser.
      </p>
      {canUseAudioOnly && onTryAudioOnly ? (
        <Button
          type="button"
          variant="outline"
          data-testid="vi-try-audio-only"
          onClick={onTryAudioOnly}
          className="mt-5 h-12 w-full border-border bg-card text-base hover:bg-muted"
        >
          Try audio only
        </Button>
      ) : null}
    </section>
  );
}
