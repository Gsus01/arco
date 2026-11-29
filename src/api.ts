import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createMockBackend, isMockBackendEnabled } from "./mockBackend";
import type {
  AudioConfig,
  AudioDeviceList,
  CalibrationResult,
  CompressorSettings,
  EqSettings,
  ExportProgressEvent,
  ExportSummary,
  FxProcessingEvent,
  Project,
  ReverbSettings,
  TelemetrySnapshot,
  WorkspaceState,
} from "./types";

export interface DenoisePatch {
  enabled?: boolean;
  strength?: number;
  highPassEnabled?: boolean;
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

export interface ArcoApi {
  getWorkspaceState: () => Promise<WorkspaceState>;
  setSelectedTrack: (trackId: string | null) => Promise<void>;
  listDevices: () => Promise<AudioDeviceList>;
  setAudioConfig: (config: AudioConfig) => Promise<AudioConfig>;

  createProject: (directory: string, name: string) => Promise<WorkspaceState>;
  openProject: (directory: string) => Promise<WorkspaceState>;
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
  exportProjectWav: (outputPath: string, normalize: boolean) => Promise<ExportSummary>;
  revealInExplorer: (path: string) => Promise<void>;

  pickProjectDirectory: (title: string) => Promise<string | null>;
  pickExportWavPath: (defaultName: string) => Promise<string | null>;

  onTelemetry: (cb: (snap: TelemetrySnapshot) => void) => Promise<UnlistenFn>;
  onExportProgress: (cb: (ev: ExportProgressEvent) => void) => Promise<UnlistenFn>;
  onFxProcessing: (cb: (ev: FxProcessingEvent) => void) => Promise<UnlistenFn>;
}

const tauriApi: ArcoApi = {
  getWorkspaceState: () => invoke<WorkspaceState>("get_workspace_state"),
  setSelectedTrack: (trackId) => invoke<void>("set_selected_track", { trackId }),
  listDevices: () => invoke<AudioDeviceList>("list_devices"),
  setAudioConfig: (config) => invoke<AudioConfig>("set_audio_config", { config }),

  createProject: (directory, name) =>
    invoke<WorkspaceState>("create_project", { directory, name }),
  openProject: (directory) => invoke<WorkspaceState>("open_project", { directory }),
  updateProjectSettings: (patch) =>
    invoke<Project>("update_project_settings", { patch }),
  captureNoiseProfile: (trackId) =>
    invoke<Project>("capture_noise_profile", { trackId: trackId ?? null }),
  cancelNoiseCapture: () => invoke<void>("cancel_noise_capture"),
  clearNoiseProfile: (trackId) =>
    invoke<Project>("clear_noise_profile", { trackId: trackId ?? null }),

  addTrack: (name) => invoke<Project>("add_track", { name: name ?? null }),
  deleteTrack: (trackId) => invoke<Project>("delete_track", { trackId }),
  updateTrack: (trackId, patch) => invoke<Project>("update_track", { trackId, patch }),
  deleteTake: (trackId, takeId) => invoke<Project>("delete_take", { trackId, takeId }),

  play: () => invoke<void>("transport_play"),
  stop: () => invoke<void>("transport_stop"),
  seek: (seconds) => invoke<void>("transport_seek", { seconds }),
  startRecord: (trackId) => invoke<void>("transport_start_record", { trackId }),
  stopRecord: (saveTake) => invoke<Project>("transport_stop_record", { save: saveTake }),
  metronomePreviewStart: () => invoke<void>("metronome_preview_start"),
  metronomePreviewStop: () => invoke<void>("metronome_preview_stop"),
  resetInputClip: () => invoke<void>("reset_input_clip"),

  runLatencyCalibration: () =>
    invoke<CalibrationResult>("run_latency_calibration"),
  exportProjectWav: (outputPath, normalize) =>
    invoke<ExportSummary>("export_project_wav", { outputPath, normalize }),
  revealInExplorer: (path) => invoke<void>("reveal_in_explorer", { path }),

  pickProjectDirectory: async (title) => {
    const chosen = await open({ directory: true, multiple: false, title });
    return typeof chosen === "string" ? chosen : null;
  },
  pickExportWavPath: async (defaultName) => {
    const dest = await save({
      title: "Exportar mezcla estéreo",
      defaultPath: defaultName,
      filters: [{ name: "WAV", extensions: ["wav"] }],
    });
    return typeof dest === "string" ? dest : null;
  },

  onTelemetry: (cb) =>
    listen<TelemetrySnapshot>("arco:telemetry", (ev) => cb(ev.payload)),
  onExportProgress: (cb) =>
    listen<ExportProgressEvent>("arco:export-progress", (ev) => cb(ev.payload)),
  onFxProcessing: (cb) =>
    listen<FxProcessingEvent>("arco:fx-processing", (ev) => cb(ev.payload)),
};

export const api: ArcoApi = isMockBackendEnabled()
  ? createMockBackend()
  : tauriApi;
