import { convertFileSrc, invoke } from "@tauri-apps/api/core";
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
  ProjectSaveError,
  TelemetrySnapshot,
  VideoExportSummary,
  WorkspaceState,
} from "../types";
import {
  pickExportDirectory,
  pickExportVideoPath,
  pickExportWavPath,
  pickProjectDirectory,
} from "./dialogs";

export const tauriBackend: ArcoApi = {
  getWorkspaceState: () => invoke<WorkspaceState>("get_workspace_state"),
  retryProjectSave: () => invoke<void>("retry_project_save"),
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
  exportVideoCollage: (outputPath, settings) =>
    invoke<VideoExportSummary>("export_video_collage", { outputPath, settings }),
  exportVideoIndividual: (outputDir, settings) =>
    invoke<VideoExportSummary>("export_video_individual", { outputDir, settings }),
  revealInExplorer: (path) => invoke<void>("reveal_in_explorer", { path }),
  getTakeVideoUrl: (fileName) => convertFileSrc(fileName, "arco-media"),
  getTakeAudioUrl: (fileName) => convertFileSrc(fileName, "arco-media"),

  beginVideoCapture: (extension) =>
    invoke<string>("begin_video_capture", { extension }),
  appendVideoChunk: (captureId, chunk) =>
    invoke<void>("append_video_chunk", chunk, {
      headers: { "x-capture-id": captureId },
    }),
  finishVideoCapture: (params) =>
    invoke<Project>("finish_video_capture", {
      captureId: params.captureId,
      trackId: params.trackId,
      takeId: params.takeId,
      videoStartOffsetMs: params.videoStartOffsetMs,
      width: params.width,
      height: params.height,
      mirrored: params.mirrored,
    }),
  discardVideoCapture: (captureId) =>
    invoke<void>("discard_video_capture", { captureId }),
  setTakeVideoSyncOffset: (trackId, takeId, offsetMs, applyToAll = false) =>
    invoke<Project>("set_take_video_sync_offset", {
      trackId,
      takeId,
      offsetMs,
      applyToAll,
    }),

  requestMicrophonePermission: () => invoke<boolean>("request_microphone_permission"),
  requestCameraPermission: () => invoke<boolean>("request_camera_permission"),
  shareFile: (path) => invoke<void>("share_file", { path }),
  saveToDownloads: (path, subDir) =>
    invoke<string>("save_to_downloads", { path, subDir: subDir ?? null }),

  pickProjectDirectory,
  pickExportWavPath,
  pickExportVideoPath,
  pickExportDirectory,

  onTelemetry: (cb) =>
    listen<TelemetrySnapshot>("arco:telemetry", (ev) => cb(ev.payload)),
  onExportProgress: (cb) =>
    listen<ExportProgressEvent>("arco:export-progress", (ev) => cb(ev.payload)),
  onFxProcessing: (cb) =>
    listen<FxProcessingEvent>("arco:fx-processing", (ev) => cb(ev.payload)),
  onSaveError: (cb) =>
    listen<ProjectSaveError>("arco:save-error", (ev) => cb(ev.payload)),
};
