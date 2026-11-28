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

export interface Track {
  id: string;
  name: string;
  gain: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  offsetMs: number;
  takes: Take[];
  activeTakeId: string | null;
}

export interface ReverbSettings {
  enabled: boolean;
  mix: number;
  roomSize: number;
  damping: number;
}

export interface DenoiseSettings {
  enabled: boolean;
  strength: number;
  highPassEnabled: boolean;
  noiseProfile?: number[] | null;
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
  reverb: ReverbSettings;
  denoise: DenoiseSettings;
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
