pub mod export;
pub mod library;
pub mod model;
pub mod storage;

pub use export::{
    export_mixdown, export_mixdown_with_progress, export_single_track_wav, render_mixdown_buffers,
};
pub use library::{ProjectEntry, file_slug, library_project_dir, list_projects, new_project_dir};
pub use model::{
    ExportSummary, PROJECT_SAMPLE_RATE, Project, Take, Track, WAVEFORM_BUCKETS, clamp_compressor,
    clamp_eq, clamp_reverb, default_project, effective_denoise, now_unix_secs, pan_gains,
    project_master_fx, track_to_mix_track,
};
pub use storage::{
    compute_peaks, default_projects_root, ensure_project_dir, load_project, project_json_path,
    read_wav_mono, save_project, takes_dir, write_wav_f32_mono, write_wav_i24_stereo,
};
