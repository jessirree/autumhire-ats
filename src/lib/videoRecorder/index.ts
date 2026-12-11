// Video interviews (Wave 2): the recorder's public surface. Screens import
// from here, never from the individual modules.
export { useRecorder, type UseRecorderOptions, type UseRecorderResult } from './useRecorder';
export {
  RecorderController,
  browserEnv,
  transition,
  guardsUnload,
  TIMESLICE_MS,
  type RecorderState,
  type RecorderStatus,
  type RecorderEvent,
  type RecorderSnapshot,
  type RecorderResult,
  type RecorderProgress,
  type RecorderOptions,
  type RecorderApi,
  type RecorderEnv,
  type SessionQuestion,
  type UploadPhase,
} from './recorder';
export {
  negotiate,
  isRecordingSupported,
  extensionForMime,
  VIDEO_CANDIDATES,
  AUDIO_CANDIDATES,
  type NegotiatedCodec,
  type RecordingExtension,
} from './codec';
export {
  estimateConnection,
  profileFor,
  BITRATES,
  STANDARD,
  LOW_BANDWIDTH,
  AUDIO_ONLY,
  type CaptureProfile,
  type ConnectionEstimate,
} from './constraints';
export { chooseMultipart, PART_SIZE_BYTES, type UploadDriver } from './uploadDriver';
export {
  recorderError,
  isLinkReplaced,
  linkReplacedError,
  toRecorderErrorForLink,
  type RecorderError,
  type RecorderErrorCode,
  type RecorderRecovery,
} from './errors';
