import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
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
  reverbSend?: number;
  eq?: EqSettings;
  compressor?: CompressorSettings;
  denoiseOverride?: DenoisePatch | null;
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

export const api = {
  getWorkspaceState: () => invoke<WorkspaceState>("get_workspace_state"),
  setSelectedTrack: (trackId: string | null) =>
    invoke<void>("set_selected_track", { trackId }),
  listDevices: () => invoke<AudioDeviceList>("list_devices"),
  setAudioConfig: (config: AudioConfig) =>
    invoke<AudioConfig>("set_audio_config", { config }),

  createProject: (directory: string, name: string) =>
    invoke<WorkspaceState>("create_project", { directory, name }),
  openProject: (directory: string) =>
    invoke<WorkspaceState>("open_project", { directory }),
  updateProjectSettings: (patch: ProjectSettingsPatch) =>
    invoke<Project>("update_project_settings", { patch }),
  captureNoiseProfile: (trackId?: string | null) =>
    invoke<Project>("capture_noise_profile", { trackId: trackId ?? null }),
  cancelNoiseCapture: () => invoke<void>("cancel_noise_capture"),
  clearNoiseProfile: (trackId?: string | null) =>
    invoke<Project>("clear_noise_profile", { trackId: trackId ?? null }),

  addTrack: (name?: string) => invoke<Project>("add_track", { name: name ?? null }),
  deleteTrack: (trackId: string) => invoke<Project>("delete_track", { trackId }),
  updateTrack: (trackId: string, patch: TrackPatch) =>
    invoke<Project>("update_track", { trackId, patch }),
  deleteTake: (trackId: string, takeId: string) =>
    invoke<Project>("delete_take", { trackId, takeId }),

  play: () => invoke<void>("transport_play"),
  stop: () => invoke<void>("transport_stop"),
  seek: (seconds: number) => invoke<void>("transport_seek", { seconds }),
  startRecord: (trackId: string) =>
    invoke<void>("transport_start_record", { trackId }),
  stopRecord: (save: boolean) =>
    invoke<Project>("transport_stop_record", { save }),
  metronomePreviewStart: () => invoke<void>("metronome_preview_start"),
  metronomePreviewStop: () => invoke<void>("metronome_preview_stop"),
  resetInputClip: () => invoke<void>("reset_input_clip"),

  runLatencyCalibration: () =>
    invoke<CalibrationResult>("run_latency_calibration"),
  exportProjectWav: (outputPath: string, normalize: boolean) =>
    invoke<ExportSummary>("export_project_wav", { outputPath, normalize }),
  revealInExplorer: (path: string) =>
    invoke<void>("reveal_in_explorer", { path }),

  onTelemetry: (cb: (snap: TelemetrySnapshot) => void): Promise<UnlistenFn> =>
    listen<TelemetrySnapshot>("arco:telemetry", (ev) => cb(ev.payload)),
  onExportProgress: (
    cb: (ev: ExportProgressEvent) => void
  ): Promise<UnlistenFn> =>
    listen<ExportProgressEvent>("arco:export-progress", (ev) => cb(ev.payload)),
  onFxProcessing: (
    cb: (ev: FxProcessingEvent) => void
  ): Promise<UnlistenFn> =>
    listen<FxProcessingEvent>("arco:fx-processing", (ev) => cb(ev.payload)),
};
