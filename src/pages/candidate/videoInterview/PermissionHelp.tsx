// Video interviews (Wave 3): the camera or microphone is blocked. Shows only
// the steps for this candidate's platform, then "Try again".
import { ShieldAlert } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { currentPlatform, type Platform } from './platform';

const STEPS: Record<Platform, { title: string; steps: string[] }> = {
  ios: {
    title: 'On your iPhone or iPad',
    steps: [
      'Tap the "aA" icon in the address bar, then tap Website Settings.',
      'Set Camera and Microphone to Allow.',
      'If you opened this link inside another app, open it in Safari instead.',
      'Come back here and tap Try again.',
    ],
  },
  android: {
    title: 'On your Android phone',
    steps: [
      'Tap the lock icon next to the web address, then tap Permissions.',
      'Set Camera and Microphone to Allow.',
      'Still blocked? Open your phone Settings, then Apps, then your browser, then Permissions.',
      'Come back here and tap Try again.',
    ],
  },
  desktop: {
    title: 'On your computer',
    steps: [
      'Click the camera or lock icon at the left of the address bar.',
      'Set Camera and Microphone to Allow.',
      'Still blocked? Check your computer privacy settings allow your browser to use the camera and microphone.',
      'Come back here and click Try again.',
    ],
  },
};

export function PermissionHelp({ message, onTryAgain, platform }: { message: string; onTryAgain: () => void; platform?: Platform }) {
  const p = platform ?? currentPlatform();
  const help = STEPS[p];
  return (
    <section data-testid="vi-screen-permission" className="rounded-lg border border-border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-autumn-orange" />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-autumn-charcoal">We need your camera and microphone</h2>
          <p className="mt-1 break-words text-sm text-muted-foreground">{message}</p>
        </div>
      </div>
      <h3 className="mt-5 text-sm font-semibold text-autumn-charcoal">{help.title}</h3>
      <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm text-foreground">
        {help.steps.map((step) => (
          <li key={step} className="break-words">
            {step}
          </li>
        ))}
      </ol>
      <Button
        type="button"
        data-testid="vi-permission-retry"
        onClick={onTryAgain}
        className="mt-6 h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark"
      >
        Try again
      </Button>
    </section>
  );
}
