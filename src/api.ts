import type { UnlistenFn } from "@tauri-apps/api/event";
import { createMockBackend, isMockBackendEnabled } from "./mockBackend";
import { tauriBackend } from "./platform/tauriBackend";
import type {
  AudioConfig,
  AudioDeviceList,
  CalibrationResult,
  CompressorSettings,
  EqSettings,
  ExportProgressEvent,
  ExportSummary,
  FxProcessingEvent,
  IndividualVideoExportSettings,
  Project,
  ProjectEntry,
  ProjectSaveError,
  ReverbSettings,
  TelemetrySnapshot,
  VideoCollageSettings,
  VideoExportSummary,
  WorkspaceState,
} from "./types";

export { platformCapabilities, type PlatformCapabilities } from "./platform/capabilities";

export interface DenoisePatch {
  enabled?: boolean;
  strength?: number;
  highPassEnabled?: boolean;
  declipEnabled?: boolean;
  declipStrength?: number;
}

export interface ProjectSettingsPatch {
  name?: string;
  bpm?: number;
  beatsPerBar?: number;
  beatUnit?: number;
  latencyCompensationMs?: number;
  countInBars?: number;
  preDelaySecs?: number;
  metronomeEnabled?: boolean;
  metronomeVolume?: number;
  fxBypass?: boolean;
  reverb?: ReverbSettings;
  denoise?: DenoisePatch;
  masterEq?: EqSettings;
  masterCompressor?: CompressorSettings;
}

export interface TrackFxPatch {
  bypass?: boolean;
  reverb?: ReverbSettings;
  eq?: EqSettings;
  compressor?: CompressorSettings;
  denoise?: DenoisePatch;
  resetAll?: boolean;
}

export interface TrackPatch {
  name?: string;
  gain?: number;
  pan?: number;
  muted?: boolean;
  solo?: boolean;
  offsetMs?: number;
  activeTakeId?: string | null;
  fx?: TrackFxPatch;
}

export interface FinishVideoCaptureParams {
  captureId: string;
  trackId: string;
  takeId: string;
  videoStartOffsetMs: number;
  width: number | null;
  height: number | null;
  mirrored: boolean;
}

export interface ArcoApi {
  getWorkspaceState: () => Promise<WorkspaceState>;
  retryProjectSave: () => Promise<void>;
  setSelectedTrack: (trackId: string | null) => Promise<void>;
  listDevices: () => Promise<AudioDeviceList>;
  setAudioConfig: (config: AudioConfig) => Promise<AudioConfig>;

  createProject: (directory: string, name: string) => Promise<WorkspaceState>;
  openProject: (directory: string) => Promise<WorkspaceState>;
  // In-app project library (sub-folders of the app projects root; no folder picker needed).
  listLibraryProjects: () => Promise<ProjectEntry[]>;
  createLibraryProject: (name: string) => Promise<WorkspaceState>;
  renameLibraryProject: (directory: string, name: string) => Promise<ProjectEntry[]>;
  deleteLibraryProject: (directory: string) => Promise<ProjectEntry[]>;
  updateProjectSettings: (patch: ProjectSettingsPatch) => Promise<Project>;
  captureNoiseProfile: (trackId?: string | null) => Promise<Project>;
  cancelNoiseCapture: () => Promise<void>;
  clearNoiseProfile: (trackId?: string | null) => Promise<Project>;

  addTrack: (name?: string) => Promise<Project>;
  deleteTrack: (trackId: string) => Promise<Project>;
  updateTrack: (trackId: string, patch: TrackPatch) => Promise<Project>;
  deleteTake: (trackId: string, takeId: string) => Promise<Project>;

  play: () => Promise<void>;
  stop: () => Promise<void>;
  seek: (seconds: number) => Promise<void>;
  startRecord: (trackId: string) => Promise<void>;
  stopRecord: (save: boolean) => Promise<Project>;
  metronomePreviewStart: () => Promise<void>;
  metronomePreviewStop: () => Promise<void>;
  resetInputClip: () => Promise<void>;

  runLatencyCalibration: () => Promise<CalibrationResult>;
  /** `outputPath: null` lets the backend pick an app-cache path (mobile, no save dialog). */
  exportProjectWav: (outputPath: string | null, normalize: boolean) => Promise<ExportSummary>;
  exportVideoCollage: (
    outputPath: string | null,
    settings: VideoCollageSettings
  ) => Promise<VideoExportSummary>;
  exportVideoIndividual: (
    outputDir: string | null,
    settings: IndividualVideoExportSettings
  ) => Promise<VideoExportSummary>;
  revealInExplorer: (path: string) => Promise<void>;
  getTakeVideoUrl: (fileName: string) => string | null;
  getTakeAudioUrl: (fileName: string) => string | null;

  // Streaming video capture storage (linked 1:1 to takes in `takes/`).
  beginVideoCapture: (extension: "mp4" | "webm") => Promise<string>;
  appendVideoChunk: (captureId: string, chunk: Uint8Array) => Promise<void>;
  finishVideoCapture: (params: FinishVideoCaptureParams) => Promise<Project>;
  discardVideoCapture: (captureId: string) => Promise<void>;
  setTakeVideoSyncOffset: (
    trackId: string,
    takeId: string,
    offsetMs: number,
    applyToAll?: boolean
  ) => Promise<Project>;

  // Mobile platform services (Android); resolve trivially elsewhere.
  requestMicrophonePermission: () => Promise<boolean>;
  requestCameraPermission: () => Promise<boolean>;
  shareFile: (path: string) => Promise<void>;
  saveToDownloads: (path: string, subDir?: string | null) => Promise<string>;

  pickProjectDirectory: (title: string) => Promise<string | null>;
  pickExportWavPath: (defaultName: string) => Promise<string | null>;
  pickExportVideoPath: (defaultName: string) => Promise<string | null>;
  pickExportDirectory: (title: string) => Promise<string | null>;

  onTelemetry: (cb: (snap: TelemetrySnapshot) => void) => Promise<UnlistenFn>;
  onExportProgress: (cb: (ev: ExportProgressEvent) => void) => Promise<UnlistenFn>;
  onFxProcessing: (cb: (ev: FxProcessingEvent) => void) => Promise<UnlistenFn>;
  onSaveError: (cb: (error: ProjectSaveError) => void) => Promise<UnlistenFn>;
}

export const api: ArcoApi = isMockBackendEnabled()
  ? createMockBackend()
  : tauriBackend;
