import type { MutableRefObject } from 'react';
import { AlertTriangle, Loader2, RefreshCw, VideoOff } from 'lucide-react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/ui/tooltip';
import type { VideoAnswer } from '../../../services/videoInterviewService';
import { RESTART_TIP, answerRestarts, restartLabel } from '../../../lib/videoReview';

export const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

const RATE_KEY = 'vi.playbackRate';

/** The reviewer's last chosen speed (localStorage), shared by the review player and the compare grid. */
export function readStoredRate(): PlaybackRate {
  try {
    const n = Number(window.localStorage.getItem(RATE_KEY));
    return PLAYBACK_RATES.find((r) => r === n) ?? 1;
  } catch {
    return 1;
  }
}

export function storeRate(rate: PlaybackRate): void {
  try {
    window.localStorage.setItem(RATE_KEY, String(rate));
  } catch {
    // Not persisted this time; the page state still holds it.
  }
}

export type MediaState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; url: string; audioOnly: boolean }
  | { kind: 'missing' }
  | { kind: 'not-answered' }
  | { kind: 'changed' }
  | { kind: 'error' };

interface VideoPlayerProps {
  mediaRef: MutableRefObject<HTMLMediaElement | null>;
  media: MediaState;
  rate: PlaybackRate;
  onRateChange: (rate: PlaybackRate) => void;
  onMediaError: () => void;
  onLoaded: () => void;
  onEnded?: () => void;
  onRetry: () => void;
}

/** The signed-URL player and the speed control. The speed is owned by the page so it survives a question change. */
export function VideoPlayer({ mediaRef, media, rate, onRateChange, onMediaError, onLoaded, onEnded, onRetry }: VideoPlayerProps) {
  const common = {
    controls: true,
    preload: 'metadata' as const,
    onError: onMediaError,
    onLoadedMetadata: onLoaded,
    onEnded,
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-autumn-charcoal overflow-hidden aspect-video flex items-center justify-center" data-testid="vi-player">
        {media.kind === 'ready' && !media.audioOnly && (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video
            key={media.url}
            ref={(el) => {
              mediaRef.current = el;
            }}
            src={media.url}
            playsInline
            className="w-full h-full"
            {...common}
          />
        )}
        {media.kind === 'ready' && media.audioOnly && (
          <div className="w-full px-6 text-center space-y-3">
            <p className="text-sm text-white/80">Audio only recording</p>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio
              key={media.url}
              ref={(el) => {
                mediaRef.current = el;
              }}
              src={media.url}
              className="w-full"
              {...common}
            />
          </div>
        )}
        {media.kind === 'loading' && <Loader2 className="size-8 text-white/80 animate-spin" aria-label="Loading recording" />}
        {media.kind === 'idle' && <span className="text-sm text-white/70">Choose a question</span>}
        {media.kind === 'not-answered' && (
          <div className="text-center text-white/80 space-y-2 px-6" data-testid="vi-media-not-answered">
            <VideoOff className="size-8 mx-auto" />
            <p className="text-sm">Not answered. The candidate used every attempt on this question and moved on.</p>
          </div>
        )}
        {media.kind === 'missing' && (
          <div className="text-center text-white/80 space-y-2 px-6" data-testid="vi-media-missing">
            <VideoOff className="size-8 mx-auto" />
            <p className="text-sm">There is no recording for this question.</p>
          </div>
        )}
        {media.kind === 'changed' && (
          <div className="text-center text-white/80 space-y-2 px-6" data-testid="vi-media-changed">
            <AlertTriangle className="size-8 mx-auto" />
            <p className="text-sm">This recording changed after it was submitted, so it can't be played. This has been logged.</p>
          </div>
        )}
        {media.kind === 'error' && (
          <div className="text-center text-white/80 space-y-3 px-6" data-testid="vi-media-error">
            <AlertTriangle className="size-8 mx-auto" />
            <p className="text-sm">The recording could not be loaded.</p>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              <RefreshCw className="size-4 mr-1" />
              Retry
            </Button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2" role="group" aria-label="Playback speed">
        <span className="text-sm text-muted-foreground mr-1">Speed</span>
        {PLAYBACK_RATES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={rate === r}
            data-testid={`vi-rate-${r}`}
            onClick={() => onRateChange(r)}
            className={`rounded-md border px-2.5 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              rate === r
                ? 'bg-autumn-primary text-white border-autumn-primary'
                : 'bg-card text-autumn-charcoal border-border hover:bg-muted'
            }`}
          >
            {r}x
          </button>
        ))}
      </div>
    </div>
  );
}

interface IntegrityBadgesProps {
  answer: VideoAnswer | undefined;
  attemptsAllowed: number;
}

/** Facts about how the answer was recorded. Neutral wording: never an accusation. */
export function IntegrityBadges({ answer, attemptsAllowed }: IntegrityBadgesProps) {
  if (!answer) return null;
  const items: { key: string; label: string; tip: string }[] = [
    {
      key: 'attempt',
      label: `Attempt ${answer.attempt} of ${attemptsAllowed}`,
      tip: 'The candidate recorded this answer more than once when the attempt number is above 1. This is the one they kept.',
    },
  ];
  if (answer.blurEvents > 0) {
    items.push({
      key: 'blur',
      label: `${answer.blurEvents} tab ${answer.blurEvents === 1 ? 'switch' : 'switches'} during recording`,
      tip: 'The browser tab lost focus while recording. This can happen for ordinary reasons, such as a notification or a phone call.',
    });
  }
  if (answer.audioOnly) {
    items.push({
      key: 'audio',
      label: 'Audio only',
      tip: 'The candidate chose to record without video.',
    });
  }
  if (answer.lowBandwidth) {
    items.push({
      key: 'bw',
      label: 'Low bandwidth',
      tip: 'The candidate recorded in low bandwidth mode, so picture quality may be lower.',
    });
  }
  if (answer.uploadRetries > 0) {
    items.push({
      key: 'retry',
      label: `Upload retried ${answer.uploadRetries} ${answer.uploadRetries === 1 ? 'time' : 'times'}`,
      tip: 'The upload was interrupted and sent again. The recording is the same one.',
    });
  }
  const restarted = restartLabel(answerRestarts(answer));
  if (restarted) items.push({ key: 'restart', label: restarted, tip: RESTART_TIP });
  return (
    <div className="flex flex-wrap gap-2" data-testid="vi-integrity">
      {items.map((i) => (
        <Tooltip key={i.key}>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="cursor-help font-normal text-muted-foreground" tabIndex={0}>
              {i.label}
            </Badge>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">{i.tip}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}
