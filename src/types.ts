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
}

export interface EqSettings {
  enabled: boolean;
  lowDb: number;
  midDb: number;
  highDb: number;
}

export interface CompressorSettings {
  enabled: boolean;
  amount: number;
  makeupDb: number;
}

export interface ReverbSettings {
  enabled: boolean;
  mix: number;
  roomSize: number;
  damping: number;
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
  inputPeak: number;
  inputRms: number;
  inputClip: boolean;
  outputPeakL: number;
  outputPeakR: number;
  trackGrDb: number;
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
