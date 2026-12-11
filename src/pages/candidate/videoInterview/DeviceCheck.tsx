// Video interviews (Wave 3): the device check, 05-ui-spec section 1.2.
// Gates progress: the candidate confirms a played-back test recording before
// Continue is enabled. The test is a practice recorder (no token), so nothing
// is ever uploaded.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Mic, Video, Wifi } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import { Label } from '../../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { Switch } from '../../../components/ui/switch';
import { estimateConnection, useRecorder, type ConnectionEstimate, type RecorderEnv, type SessionQuestion } from '../../../lib/videoRecorder';
import { cn } from '../../../lib/utils';
import { formatClock } from './copy';
import { MicMeter } from './MicMeter';
import { RecorderErrorView } from './RecorderErrorView';
import { RecordingIndicator } from './RecordingIndicator';

// A synthetic question: no text, no think time, a 10-second cap, unlimited retakes.
const DEVICE_TEST_QUESTION: SessionQuestion = {
  id: 'device-test',
  order: 0,
  text: '',
  thinkSeconds: 0,
  maxSeconds: 10,
  attemptsAllowed: 99,
};

const DEFAULT_DEVICE = '__default';
const PRIMARY = 'h-12 w-full bg-autumn-primary text-base text-white hover:bg-autumn-dark';
const SECONDARY = 'h-12 w-full border-border bg-card text-base hover:bg-muted';

interface DeviceOption {
  id: string;
  label: string;
}

interface Props {
  allowAudioOnly: boolean;
  audioOnly: boolean;
  onAudioOnlyChange(value: boolean): void;
  lowBandwidth: boolean;
  onLowBandwidthChange(value: boolean): void;
  env: RecorderEnv;
  cameraId: string | null;
  micId: string | null;
  onCameraChange(id: string | null): void;
  onMicChange(id: string | null): void;
  onContinue(): void;
}

function listDevices(devices: MediaDeviceInfo[], kind: MediaDeviceKind, fallback: string): DeviceOption[] {
  return devices
    .filter((d) => d.kind === kind && d.deviceId !== '')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
}

export function DeviceCheck(props: Props) {
  const { allowAudioOnly, audioOnly, lowBandwidth, env, cameraId, micId } = props;
  const rec = useRecorder({
    question: DEVICE_TEST_QUESTION,
    audioOnly,
    lowBandwidth,
    onSubmitted: () => undefined,
    practice: true,
    allowAudioOnly,
    env,
  });
  const status = rec.state.status;

  // Connection readout, with the low-bandwidth switch pre-set from it (until the candidate touches the switch).
  const [estimate, setEstimate] = useState<ConnectionEstimate | null>(null);
  const touchedLow = useRef(false);
  const { onLowBandwidthChange } = props;
  useEffect(() => {
    let alive = true;
    void estimateConnection().then((e) => {
      if (!alive) return;
      setEstimate(e);
      if (!touchedLow.current) onLowBandwidthChange(e.lowBandwidth);
    });
    return () => {
      alive = false;
    };
  }, [onLowBandwidthChange]);

  // Devices: labels need permission, so list them once the stream is live.
  const [cameras, setCameras] = useState<DeviceOption[]>([]);
  const [mics, setMics] = useState<DeviceOption[]>([]);
  const live = status === 'ready' || status === 'countdown' || status === 'recording' || status === 'review';
  useEffect(() => {
    if (!live || typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    const media = navigator.mediaDevices;
    let alive = true;
    const refresh = () => {
      media
        .enumerateDevices()
        .then((devices) => {
          if (!alive) return;
          setCameras(listDevices(devices, 'videoinput', 'Camera'));
          setMics(listDevices(devices, 'audioinput', 'Microphone'));
        })
        .catch(() => {
          // Pickers are optional: with no list the default devices are used.
        });
    };
    refresh();
    media.addEventListener?.('devicechange', refresh);
    return () => {
      alive = false;
      media.removeEventListener?.('devicechange', refresh);
    };
  }, [live]);

  // The checkbox only counts while a test clip exists.
  const hasClip = rec.state.status === 'review';
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    if (!hasClip) setConfirmed(false);
  }, [hasClip]);

  const busy = status === 'countdown' || status === 'recording' || status === 'stopping';
  const changeMode = (apply: () => void) => {
    // A clip made with the old settings no longer proves anything.
    if (rec.state.status === 'review') rec.retake();
    apply();
  };

  if (rec.error) {
    return (
      <div data-testid="vi-screen-device-check" className="mx-auto w-full max-w-lg">
        <RecorderErrorView
          error={rec.error}
          attemptsLeft={rec.attemptsLeft}
          actions={{
            retryDevices: rec.retryDevices,
            retryUpload: rec.retryDevices,
            retake: rec.retryDevices,
            useAudioOnly: allowAudioOnly ? () => props.onAudioOnlyChange(true) : undefined,
          }}
        />
      </div>
    );
  }

  const limited = estimate !== null && estimate.lowBandwidth;

  return (
    <section data-testid="vi-screen-device-check" className="mx-auto w-full max-w-3xl">
      <h1 className="text-2xl font-semibold text-autumn-charcoal">Check your {audioOnly ? 'microphone' : 'camera and microphone'}</h1>
      <p className="mt-1 text-sm text-muted-foreground">Record a short test, then watch it back. It is not sent to anyone.</p>

      <div className="mt-4 grid gap-4 md:grid-cols-2 md:items-start">
        <div className="min-w-0">
          <div className="relative aspect-[3/4] max-h-[60vh] w-full overflow-hidden rounded-lg bg-autumn-charcoal md:aspect-video md:max-h-none">
            {rec.state.status === 'review' ? (
              audioOnly ? (
                <div className="flex size-full items-center justify-center p-4">
                  <audio key={rec.state.playbackUrl} src={rec.state.playbackUrl} controls className="w-full" data-testid="vi-test-playback" />
                </div>
              ) : (
                // Playback is never mirrored.
                <video
                  key={rec.state.playbackUrl}
                  src={rec.state.playbackUrl}
                  controls
                  playsInline
                  className="size-full object-contain"
                  data-testid="vi-test-playback"
                />
              )
            ) : audioOnly ? (
              <div className="flex size-full flex-col items-center justify-center gap-2 text-white">
                <Mic aria-hidden="true" className="size-10" />
                <p className="text-sm">Audio only. Say a few words to see the level move.</p>
              </div>
            ) : (
              <video ref={rec.previewRef} muted playsInline autoPlay className="size-full -scale-x-100 object-cover" aria-label="Your camera preview" />
            )}
            <div className="absolute left-2 top-2 rounded-full bg-card/90 px-2.5 py-1">
              <RecordingIndicator status={status} secondsLeft={rec.secondsLeft} />
            </div>
            {rec.previewNeedsTap && !hasClip && !audioOnly ? (
              <button
                type="button"
                onClick={rec.resumePreview}
                className="absolute inset-0 flex items-center justify-center rounded-lg bg-autumn-charcoal/80 p-4 text-center text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-white"
              >
                Tap here to show your camera
              </button>
            ) : null}
          </div>
          <div className="mt-3">
            <p className="mb-1 text-xs text-muted-foreground">Microphone level. Say a few words.</p>
            <MicMeter level={rec.audioLevel} />
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="flex items-center gap-2 text-sm font-medium text-foreground" data-testid="vi-connection">
              <Wifi aria-hidden="true" className={cn('size-4 shrink-0', limited ? 'text-autumn-orange' : 'text-autumn-green')} />
              {estimate === null ? 'Checking your connection...' : `Your connection looks ${limited ? 'limited' : 'good'}`}
            </p>
            <div className="mt-3 flex items-center justify-between gap-3">
              <Label htmlFor="vi-low-bandwidth" className="min-w-0 text-sm">
                Low-bandwidth mode
                <span className="block text-xs font-normal text-muted-foreground">Smaller video. Better on a slow or mobile connection.</span>
              </Label>
              <Switch
                id="vi-low-bandwidth"
                data-testid="vi-low-bandwidth"
                checked={lowBandwidth}
                disabled={busy}
                onCheckedChange={(value) => {
                  touchedLow.current = true;
                  changeMode(() => props.onLowBandwidthChange(value));
                }}
              />
            </div>
            {allowAudioOnly ? (
              <div className="mt-3 flex items-center justify-between gap-3">
                <Label htmlFor="vi-audio-only" className="min-w-0 text-sm">
                  Audio only
                  <span className="block text-xs font-normal text-muted-foreground">Answer without video.</span>
                </Label>
                <Switch
                  id="vi-audio-only"
                  data-testid="vi-audio-only"
                  checked={audioOnly}
                  disabled={busy}
                  onCheckedChange={(value) => changeMode(() => props.onAudioOnlyChange(value))}
                />
              </div>
            ) : null}
          </div>

          {(!audioOnly && cameras.length > 1) || mics.length > 1 ? (
            <div className="space-y-3 rounded-lg border border-border bg-card p-4">
              {!audioOnly && cameras.length > 1 ? (
                <DevicePicker
                  id="vi-camera"
                  label="Camera"
                  icon={<Video aria-hidden="true" className="size-4" />}
                  options={cameras}
                  value={cameraId}
                  disabled={busy}
                  onChange={props.onCameraChange}
                />
              ) : null}
              {mics.length > 1 ? (
                <DevicePicker
                  id="vi-microphone"
                  label="Microphone"
                  icon={<Mic aria-hidden="true" className="size-4" />}
                  options={mics}
                  value={micId}
                  disabled={busy}
                  onChange={props.onMicChange}
                />
              ) : null}
            </div>
          ) : null}

          <div className="rounded-lg border border-border bg-card p-4">
            {testControls()}
            <p className="sr-only" aria-live="polite" role="status">
              {status === 'recording' ? 'Test recording started.' : hasClip ? 'Test recording ready to watch.' : ''}
            </p>
          </div>

          <div className="flex items-start gap-3 rounded-lg border border-border bg-card p-4">
            <Checkbox
              id="vi-confirm-av"
              data-testid="vi-confirm-av"
              checked={confirmed && hasClip}
              disabled={!hasClip}
              onCheckedChange={(value) => setConfirmed(value === true)}
              className="mt-0.5"
            />
            <Label htmlFor="vi-confirm-av" className="min-w-0 text-sm leading-snug">
              It looks and sounds right
              {hasClip ? null : <span className="block text-xs font-normal text-muted-foreground">Record the test first, then watch it back.</span>}
            </Label>
          </div>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 mt-4 bg-background/95 px-4 py-3 backdrop-blur md:static md:mx-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
        <Button type="button" data-testid="vi-continue" disabled={!(confirmed && hasClip)} onClick={props.onContinue} className={PRIMARY}>
          Continue
        </Button>
      </div>
    </section>
  );

  function testControls() {
    switch (rec.state.status) {
      case 'idle':
      case 'requesting-permission':
        return (
          <>
            <Button type="button" data-testid="vi-test-record" disabled className={PRIMARY}>
              Record a 10-second test
            </Button>
            <p className="mt-2 text-center text-sm text-muted-foreground">Please choose Allow if your browser asks.</p>
          </>
        );
      case 'ready':
        return (
          <Button type="button" data-testid="vi-test-record" onClick={rec.start} className={PRIMARY}>
            Record a 10-second test
          </Button>
        );
      case 'countdown':
        // thinkSeconds is 0, so this is a blink; keep the control honest.
        return (
          <Button type="button" disabled className={PRIMARY}>
            Starting...
          </Button>
        );
      case 'recording':
        return (
          <>
            <p data-testid="vi-timer" className="mb-2 text-center font-mono text-2xl font-semibold tabular-nums text-autumn-charcoal">
              {formatClock(rec.secondsLeft)}
            </p>
            <Button type="button" data-testid="vi-test-stop" onClick={rec.stopEarly} className="h-12 w-full bg-autumn-red text-base text-white hover:bg-autumn-red/90">
              Stop
            </Button>
          </>
        );
      case 'stopping':
        return (
          <Button type="button" disabled className={PRIMARY}>
            Saving your test...
          </Button>
        );
      case 'review':
        return (
          <Button type="button" variant="outline" data-testid="vi-test-retake" onClick={rec.retake} className={SECONDARY}>
            Record again
          </Button>
        );
      case 'uploading':
      case 'submitted':
        // A practice recorder never uploads; these are only here so the switch is exhaustive.
        return null;
      case 'error':
        // Handled before this renders.
        return null;
      default: {
        const unreachable: never = rec.state;
        return unreachable;
      }
    }
  }
}

function DevicePicker(props: {
  id: string;
  label: string;
  icon: ReactNode;
  options: DeviceOption[];
  value: string | null;
  disabled: boolean;
  onChange(id: string | null): void;
}) {
  return (
    <div>
      <Label htmlFor={props.id} className="mb-1.5 flex items-center gap-2 text-sm">
        {props.icon}
        {props.label}
      </Label>
      <Select
        value={props.value ?? DEFAULT_DEVICE}
        disabled={props.disabled}
        onValueChange={(v) => props.onChange(v === DEFAULT_DEVICE ? null : v)}
      >
        <SelectTrigger id={props.id} data-testid={`${props.id}-select`} className="h-11 w-full min-w-0">
          <SelectValue placeholder={`Default ${props.label.toLowerCase()}`} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_DEVICE}>Default</SelectItem>
          {props.options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
