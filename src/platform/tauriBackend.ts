import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ArcoApi } from "../api";
import type {
  AudioConfig,
  AudioDeviceList,
  CalibrationResult,
  ExportProgressEvent,
  ExportSummary,
  FxProcessingEvent,
  Project,
  ProjectEntry,
  TelemetrySnapshot,
  WorkspaceState,
} from "../types";
import { pickExportWavPath, pickProjectDirectory } from "./dialogs";

export const tauriBackend: ArcoApi = {
  getWorkspaceState: () => invoke<WorkspaceState>("get_workspace_state"),
  setSelectedTrack: (trackId) => invoke<void>("set_selected_track", { trackId }),
  listDevices: () => invoke<AudioDeviceList>("list_devices"),
  setAudioConfig: (config) => invoke<AudioConfig>("set_audio_config", { config }),

  createProject: (directory, name) =>
    invoke<WorkspaceState>("create_project", { directory, name }),
  openProject: (directory) => invoke<WorkspaceState>("open_project", { directory }),
  listLibraryProjects: () => invoke<ProjectEntry[]>("list_library_projects"),
  createLibraryProject: (name) =>
    invoke<WorkspaceState>("create_library_project", { name }),
  renameLibraryProject: (directory, name) =>
    invoke<ProjectEntry[]>("rename_library_project", { directory, name }),
  deleteLibraryProject: (directory) =>
    invoke<ProjectEntry[]>("delete_library_project", { directory }),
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

  requestMicrophonePermission: () => invoke<boolean>("request_microphone_permission"),
  shareFile: (path) => invoke<void>("share_file", { path }),
  saveToDownloads: (path) => invoke<string>("save_to_downloads", { path }),

  pickProjectDirectory,
  pickExportWavPath,

  onTelemetry: (cb) =>
    listen<TelemetrySnapshot>("arco:telemetry", (ev) => cb(ev.payload)),
  onExportProgress: (cb) =>
    listen<ExportProgressEvent>("arco:export-progress", (ev) => cb(ev.payload)),
  onFxProcessing: (cb) =>
    listen<FxProcessingEvent>("arco:fx-processing", (ev) => cb(ev.payload)),
};
