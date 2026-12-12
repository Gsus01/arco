export type InputChannelMode = "monoCh1" | "monoCh2" | "stereoMix";

export interface AudioDeviceInfo {
  id: string;
  name: string;
  channels: number;
  sampleRate: number;
  isDefault: boolean;
}

export interface AudioDeviceList {
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
}

export interface AudioConfig {
  inputDeviceId: string | null;
  outputDeviceId: string | null;
  inputChannelMode: InputChannelMode;
  rawInputMode: boolean;
}

export interface Take {
  id: string;
  name: string;
  fileName: string;
  durationSecs: number;
  peaks: number[];
  createdAt: number;
  videoFileName?: string | null;
  videoStartOffsetMs?: number;
  videoSyncOffsetMs?: number;
  videoWidth?: number | null;
  videoHeight?: number | null;
  videoMirrored?: boolean;
  peakDb?: number | null;
  clippedSamples?: number;
}

export interface EqSettings {
  enabled: boolean;
  lowDb: number;
  midDb: number;
  highDb: number;
  lowCutHz?: number;
  bellHz?: number;
  bellDb?: number;
  bellQ?: number;
  deharshHz?: number;
  deharsh?: number;
}

export interface CompressorSettings {
  enabled: boolean;
  amount: number;
  makeupDb: number;
  inputDb?: number;
  attackMs?: number;
  releaseMs?: number;
}

export interface ReverbSettings {
  enabled: boolean;
  mix: number;
  roomSize: number;
  damping: number;
  preDelayMs?: number;
}

export interface NoiseProfileMeta {
  noiseFloorDb: number;
  spectrumBands: number[];
  capturedAt: number;
}

export interface DenoiseSettings {
  enabled: boolean;
  strength: number;
  highPassEnabled: boolean;
  noiseProfile?: number[] | null;
  profileMeta?: NoiseProfileMeta | null;
  declipEnabled?: boolean;
  declipStrength?: number;
}

export interface TrackFxConfig {
  bypass: boolean;
  useCustom: boolean;
  reverb: ReverbSettings;
  eq: EqSettings;
  compressor: CompressorSettings;
  denoise: DenoiseSettings;
}

export interface Track {
  id: string;
  name: string;
  gain: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  offsetMs: number;
  fx: TrackFxConfig;
  takes: Take[];
  activeTakeId: string | null;
}

export interface Project {
  version: number;
  name: string;
  bpm: number;
  beatsPerBar: number;
  beatUnit: number;
  sampleRate: number;
  latencyCompensationMs: number;
  countInBars: number;
  preDelaySecs: number;
  metronomeEnabled: boolean;
  metronomeVolume: number;
  fxBypass: boolean;
  reverb: ReverbSettings;
  denoise: DenoiseSettings;
  masterEq: EqSettings;
  masterCompressor: CompressorSettings;
  tracks: Track[];
}

export interface WorkspaceState {
  projectDir: string;
  project: Project;
  audioConfig: AudioConfig;
}

export type TransportMode =
  | "stopped"
  | "playing"
  | "preDelay"
  | "countingIn"
  | "recording"
  | "metronomePreview";

export interface TelemetrySnapshot {
  mode: TransportMode;
  playheadSamples: number;
  playheadSecs: number;
  bar: number;
  beat: number;
  beatFraction: number;
  preDelayRemainingMs: number;
  inputActive: boolean;
  rawActive: boolean;
  inputPeak: number;
  inputRms: number;
  inputClip: boolean;
  inputClipCount: number;
  outputPeakL: number;
  outputPeakR: number;
  trackGrDb: number;
  guardGrDb: number;
  masterGrDb: number;
  recordingTrackId: string | null;
  recordingDurationSecs: number;
  recordingPeaks: number[];
  totalDurationSecs: number;
}

export interface CalibrationResult {
  latencyMs: number;
  latencySamples: number;
  confidence: number;
  measuredPulses: number;
  message: string;
}

export interface ExportSummary {
  outputPath: string;
  durationSecs: number;
  peakDb: number;
  tracksIncluded: number;
}

export interface ExportProgressEvent {
  progress: number;
  stage: string;
}

export interface ProjectSaveError {
  projectDir: string;
  message: string;
}

export interface FxProcessingEvent {
  busy: boolean;
}

/** Entry of the in-app project library (`list_library_projects`). */
export interface ProjectEntry {
  name: string;
  directory: string;
  modifiedAt: number;
  trackCount: number;
  takeCount: number;
}

export type VideoAspectRatio = "9:16" | "16:9" | "1:1" | "4:5";

export type VideoLayoutPreset =
  | "auto"
  | "single"
  | "verticalStack"
  | "horizontalSplit"
  | "featuredTop"
  | "grid";

export interface VideoCollageSettings {
  aspectRatio: VideoAspectRatio;
  layout: VideoLayoutPreset;
  trackOrder: string[];
  borderWidth: number;
  borderColor: string;
  showLabels: boolean;
  normalizeAudio: boolean;
  fps: number;
}

export type IndividualAudioMode = "trackAudio" | "silent";

export interface IndividualVideoExportSettings {
  audioMode: IndividualAudioMode;
  includeMasterWav: boolean;
  normalizeAudio: boolean;
  fps: number;
}

export interface VideoExportSummary {
  outputPath: string;
  outputFiles: string[];
  durationSecs: number;
  tracksIncluded: number;
  width: number;
  height: number;
}

export interface CameraDeviceInfo {
  id: string;
  label: string;
  facing?: "user" | "environment";
}
