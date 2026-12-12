import type {
  AudioConfig,
  AudioDeviceList,
  CalibrationResult,
  CompressorSettings,
  DenoiseSettings,
  EqSettings,
  ExportProgressEvent,
  ExportSummary,
  FxProcessingEvent,
  IndividualVideoExportSettings,
  Project,
  ProjectEntry,
  ReverbSettings,
  Take,
  TelemetrySnapshot,
  Track,
  TrackFxConfig,
  TransportMode,
  VideoCollageSettings,
  VideoExportSummary,
  WorkspaceState,
} from "./types";
import type {
  ArcoApi,
  FinishVideoCaptureParams,
  ProjectSettingsPatch,
  TrackPatch,
} from "./api";
import { getCanvasSize } from "./utils/videoLayout";

export type MockScenario =
  | "empty"
  | "multitrack"
  | "recording"
  | "fx-open"
  | "fx-floating";

const SAMPLE_RATE = 48_000;
const VALID_SCENARIOS = new Set<MockScenario>([
  "empty",
  "multitrack",
  "recording",
  "fx-open",
  "fx-floating",
]);

function readSearchParams(search?: string): URLSearchParams {
  const raw =
    search ?? (typeof window !== "undefined" ? window.location.search : "");
  return new URLSearchParams(raw);
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isMockBackendEnabled(search?: string): boolean {
  if (import.meta.env.VITE_MOCK_BACKEND === "1") return true;
  const params = readSearchParams(search);
  if (params.get("mock") === "1" || params.has("scenario")) return true;
  if (params.get("mock") === "0" && isTauriRuntime()) return false;
  return !isTauriRuntime();
}

export function parseMockScenario(search?: string): MockScenario {
  const raw = readSearchParams(search).get("scenario");
  if (raw && VALID_SCENARIOS.has(raw as MockScenario)) {
    return raw as MockScenario;
  }
  return "multitrack";
}

export function getInitialScenarioFxUi(search?: string): {
  target: "global" | null;
  mode: "docked" | "floating" | null;
} {
  if (!isMockBackendEnabled(search)) return { target: null, mode: null };
  const scenario = parseMockScenario(search);
  if (scenario === "fx-open") return { target: "global", mode: "docked" };
  if (scenario === "fx-floating") return { target: "global", mode: "floating" };
  return { target: null, mode: null };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Mirrors Rust `project::file_slug`. */
function fileSlug(name: string): string {
  const slug = name.trim().replace(/[^\p{L}\p{N}_-]/gu, "_").slice(0, 48);
  return slug.replace(/_/g, "") ? slug : "Proyecto";
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function defaultReverb(): ReverbSettings {
  return { enabled: false, mix: 0.22, roomSize: 0.58, damping: 0.55 };
}

function defaultDenoise(): DenoiseSettings {
  return {
    enabled: false,
    strength: 0.55,
    highPassEnabled: false,
    noiseProfile: null,
    profileMeta: null,
    declipEnabled: false,
    declipStrength: 0.65,
  };
}

function defaultEq(): EqSettings {
  return { enabled: false, lowDb: 0, midDb: 0, highDb: 0, deharsh: 0 };
}

function defaultCompressor(): CompressorSettings {
  return { enabled: false, amount: 0.35, makeupDb: 0 };
}

function clampReverb(reverb: ReverbSettings): ReverbSettings {
  return {
    enabled: reverb.enabled,
    mix: clamp(reverb.mix, 0, 0.7),
    roomSize: clamp(reverb.roomSize, 0.15, 0.92),
    damping: clamp(reverb.damping, 0, 0.9),
    preDelayMs: clamp(reverb.preDelayMs ?? 0, 0, 60),
  };
}

function clampEq(eq: EqSettings): EqSettings {
  return {
    enabled: eq.enabled,
    lowDb: clamp(eq.lowDb, -6, 6),
    midDb: clamp(eq.midDb, -6, 6),
    highDb: clamp(eq.highDb, -6, 6),
    lowCutHz: clamp(eq.lowCutHz ?? 0, 0, 200),
    bellHz: clamp(eq.bellHz ?? 600, 120, 8000),
    bellDb: clamp(eq.bellDb ?? 0, -12, 6),
    bellQ: clamp(eq.bellQ ?? 2, 0.5, 8),
    deharsh: clamp(eq.deharsh ?? 0, 0, 1),
    deharshHz: clamp(eq.deharshHz ?? 3600, 1800, 8000),
  };
}

function clampCompressor(comp: CompressorSettings): CompressorSettings {
  return {
    enabled: comp.enabled,
    amount: clamp(comp.amount, 0, 1),
    makeupDb: clamp(comp.makeupDb, -3, 6),
    inputDb: clamp(comp.inputDb ?? 0, -12, 24),
    attackMs: clamp(comp.attackMs ?? 18, 3, 80),
    releaseMs: clamp(comp.releaseMs ?? 140, 45, 500),
  };
}

function defaultTrackFx(): TrackFxConfig {
  return {
    bypass: false,
    useCustom: false,
    reverb: defaultReverb(),
    eq: defaultEq(),
    compressor: defaultCompressor(),
    denoise: defaultDenoise(),
  };
}

/** Deterministic musical bowed-string envelope peaks in [0.03, 0.96]. */
export function generateMusicalPeaks(seed: number, buckets = 300): number[] {
  const peaks: number[] = [];
  for (let i = 0; i < buckets; i++) {
    const t = i / Math.max(1, buckets - 1);
    // Phrased swells with brief breaths between phrases
    const phrase = Math.sin(t * Math.PI * (4 + (seed % 3)) + seed * 0.7);
    const breath = Math.max(0.08, 0.55 + 0.45 * phrase);
    const note = 0.55 + 0.45 * Math.abs(Math.sin(t * 29 + seed * 1.9));
    const bowTexture = 0.85 + 0.15 * Math.sin(i * 0.9 + seed * 3.1);
    const fadeEnds = Math.min(1, t * 18) * Math.min(1, (1 - t) * 14);
    const val = clamp(breath * note * bowTexture * fadeEnds * 0.92, 0.03, 0.96);
    peaks.push(Math.round(val * 1000) / 1000);
  }
  return peaks;
}

function generateNoiseSpectrum(seed: number): number[] {
  return Array.from({ length: 48 }, (_, i) => {
    const norm = i / 47;
    const rolloff = 0.62 * Math.exp(-norm * 2.1) + 0.14;
    const ripple = 0.08 * Math.sin(i * 0.7 + seed);
    return Math.round(clamp(rolloff + ripple, 0.06, 0.88) * 1000) / 1000;
  });
}

function defaultDevices(): AudioDeviceList {
  return {
    inputs: [
      {
        id: "mock-in-scarlett",
        name: "Focusrite Scarlett 2i2 (Mock)",
        channels: 2,
        sampleRate: SAMPLE_RATE,
        isDefault: true,
      },
      {
        id: "mock-in-builtin",
        name: "Micrófono integrado (Mock)",
        channels: 1,
        sampleRate: SAMPLE_RATE,
        isDefault: false,
      },
    ],
    outputs: [
      {
        id: "mock-out-scarlett",
        name: "Focusrite Scarlett 2i2 (Mock)",
        channels: 2,
        sampleRate: SAMPLE_RATE,
        isDefault: true,
      },
      {
        id: "mock-out-phones",
        name: "Auriculares de estudio (Mock)",
        channels: 2,
        sampleRate: SAMPLE_RATE,
        isDefault: false,
      },
    ],
  };
}

function makeEmptyProject(name: string): Project {
  const pans = [-0.25, 0.25, -0.45, 0.45];
  return {
    version: 1,
    name,
    bpm: 100,
    beatsPerBar: 4,
    beatUnit: 4,
    sampleRate: SAMPLE_RATE,
    latencyCompensationMs: 25,
    countInBars: 1,
    preDelaySecs: 2,
    metronomeEnabled: true,
    metronomeVolume: 0.7,
    fxBypass: false,
    reverb: defaultReverb(),
    denoise: defaultDenoise(),
    masterEq: defaultEq(),
    masterCompressor: defaultCompressor(),
    tracks: pans.map((pan, idx) => ({
      id: `track-${idx + 1}`,
      name: `Violín ${idx + 1}`,
      gain: 0.85,
      pan,
      muted: false,
      solo: false,
      offsetMs: 0,
      fx: defaultTrackFx(),
      takes: [],
      activeTakeId: null,
    })),
  };
}

function makeMultitrackProject(name = "Cuarteto en Re menor"): Project {
  const now = Math.floor(Date.now() / 1000);
  const baseDenoise: DenoiseSettings = {
    enabled: true,
    strength: 0.55,
    highPassEnabled: false,
    noiseProfile: null,
    profileMeta: {
      noiseFloorDb: -54.2,
      spectrumBands: generateNoiseSpectrum(1),
      capturedAt: now - 180,
    },
  };

  const track1Takes: Take[] = [
    {
      id: "take-1-1",
      name: "Toma 1",
      fileName: "take-1-1.wav",
      durationSecs: 19.2,
      peaks: generateMusicalPeaks(11, 260),
      createdAt: now - 900,
      videoFileName: null,
      videoStartOffsetMs: 0,
      videoWidth: null,
      videoHeight: null,
      videoMirrored: false,
    },
    {
      id: "take-1-2",
      name: "Toma 2",
      fileName: "take-1-2.wav",
      durationSecs: 21.6,
      peakDb: -2.0,
      peaks: generateMusicalPeaks(17, 280),
      createdAt: now - 420,
      videoFileName: "take-1-2.mp4",
      videoStartOffsetMs: 140,
      videoWidth: 1280,
      videoHeight: 720,
      videoMirrored: true,
    },
  ];

  const track2Takes: Take[] = [
    {
      id: "take-2-1",
      name: "Toma 1",
      fileName: "take-2-1.wav",
      durationSecs: 21.4,
      peaks: generateMusicalPeaks(23, 280),
      createdAt: now - 360,
      videoFileName: "take-2-1.mp4",
      videoStartOffsetMs: 125,
      videoWidth: 1280,
      videoHeight: 720,
      videoMirrored: false,
    },
  ];

  const track3Takes: Take[] = [
    {
      id: "take-3-1",
      name: "Toma 1",
      fileName: "take-3-1.wav",
      durationSecs: 20.8,
      peaks: generateMusicalPeaks(31, 270),
      createdAt: now - 300,
      videoFileName: "take-3-1.mp4",
      videoStartOffsetMs: 110,
      videoWidth: 1280,
      videoHeight: 720,
      videoMirrored: false,
    },
  ];

  const track4Takes: Take[] = [
    {
      id: "take-4-1",
      name: "Toma 1",
      fileName: "take-4-1.wav",
      durationSecs: 21.6,
      peaks: generateMusicalPeaks(43, 280),
      createdAt: now - 240,
      videoFileName: "take-4-1.mp4",
      videoStartOffsetMs: 130,
      videoWidth: 1280,
      videoHeight: 720,
      videoMirrored: false,
    },
  ];

  return {
    version: 1,
    name,
    bpm: 96,
    beatsPerBar: 4,
    beatUnit: 4,
    sampleRate: SAMPLE_RATE,
    latencyCompensationMs: 18.4,
    countInBars: 0,
    preDelaySecs: 0,
    metronomeEnabled: true,
    metronomeVolume: 0.65,
    fxBypass: false,
    reverb: { enabled: true, mix: 0.24, roomSize: 0.58, damping: 0.55 },
    denoise: baseDenoise,
    masterEq: { enabled: true, lowDb: 1.5, midDb: -1.5, highDb: 1.0, deharsh: 0 },
    masterCompressor: defaultCompressor(),
    tracks: [
      {
        id: "track-1",
        name: "Violín I",
        gain: 0.9,
        pan: -0.25,
        muted: false,
        solo: false,
        offsetMs: 0,
        fx: defaultTrackFx(),
        takes: track1Takes,
        activeTakeId: "take-1-2",
      },
      {
        id: "track-2",
        name: "Violín II",
        gain: 0.85,
        pan: 0.25,
        muted: false,
        solo: false,
        offsetMs: 0,
        fx: {
          bypass: false,
          useCustom: true,
          reverb: { enabled: true, mix: 0.16, roomSize: 0.38, damping: 0.65 },
          eq: { enabled: true, lowDb: 1.0, midDb: -2.5, highDb: -1.0, deharsh: 0.35 },
          compressor: defaultCompressor(),
          denoise: defaultDenoise(),
        },
        takes: track2Takes,
        activeTakeId: "take-2-1",
      },
      {
        id: "track-3",
        name: "Viola",
        gain: 0.82,
        pan: -0.45,
        muted: false,
        solo: false,
        offsetMs: -4,
        fx: defaultTrackFx(),
        takes: track3Takes,
        activeTakeId: "take-3-1",
      },
      {
        id: "track-4",
        name: "Violonchelo",
        gain: 0.88,
        pan: 0.4,
        muted: false,
        solo: false,
        offsetMs: 0,
        fx: { ...defaultTrackFx(), bypass: true },
        takes: track4Takes,
        activeTakeId: "take-4-1",
      },
    ],
  };
}

function maxProjectDuration(project: Project): number {
  return project.tracks.reduce((max, tr) => {
    const active = tr.takes.find((t) => t.id === tr.activeTakeId);
    return Math.max(max, active?.durationSecs ?? 0);
  }, 0);
}

function computeMusicalPos(
  secs: number,
  bpm: number,
  beatsPerBar: number
): { bar: number; beat: number; beatFraction: number } {
  const secPerBeat = 60 / Math.max(20, bpm);
  const bpb = Math.max(1, beatsPerBar);
  const totalBeats = secs / secPerBeat;
  if (totalBeats < 0) {
    const absBeats = Math.abs(totalBeats);
    const barsBefore = Math.ceil(absBeats / bpb);
    const withinBar = (bpb - (absBeats % bpb)) % bpb;
    return {
      bar: -barsBefore,
      beat: Math.floor(withinBar) + 1,
      beatFraction: withinBar - Math.floor(withinBar),
    };
  }
  const bar = Math.floor(totalBeats / bpb) + 1;
  const beatPos = totalBeats % bpb;
  return {
    bar,
    beat: Math.floor(beatPos) + 1,
    beatFraction: beatPos - Math.floor(beatPos),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface MockBackendHandle extends ArcoApi {
  dispose: () => void;
}

export function createMockBackend(
  scenario: MockScenario = parseMockScenario()
): MockBackendHandle {
  const isEmpty = scenario === "empty";
  let projectDir = isEmpty
    ? "/Users/demo/ArcoProjects/NuevoArreglo"
    : "/Users/demo/ArcoProjects/CuartetoReMenor";
  let project: Project = isEmpty
    ? makeEmptyProject("Nuevo proyecto")
    : makeMultitrackProject();
  let audioConfig: AudioConfig = {
    inputDeviceId: "mock-in-scarlett",
    outputDeviceId: "mock-out-scarlett",
    inputChannelMode: "monoCh1",
    rawInputMode: true,
  };
  let selectedTrackId: string | null = project.tracks[0]?.id ?? null;

  let mode: TransportMode = "stopped";
  let playheadSecs = 0;
  let preDelayRemainingMs = 0;
  let countInRemainingSecs = 0;
  let previewSecs = 0;
  let inputClip = false;
  let inputClipCount = 0;
  let recordingTrackId: string | null = null;
  let recordingDurationSecs = 0;
  let recordingPeaks: number[] = [];
  let tickCount = 0;
  let idCounter = 100;
  let measuringNoise = false;
  let captureCancelled = false;

  // In-app library: every project except the open one, keyed by directory.
  const LIBRARY_ROOT = "/Users/demo/ArcoProjects";
  const libraryProjects = new Map<string, Project>([
    [`${LIBRARY_ROOT}/DuoBach`, makeMultitrackProject("Dúo Bach")],
    [`${LIBRARY_ROOT}/EscalasDiarias`, makeEmptyProject("Escalas diarias")],
  ]);
  const libraryModifiedAt = new Map<string, number>([
    [`${LIBRARY_ROOT}/DuoBach`, 1_764_000_000],
    [`${LIBRARY_ROOT}/EscalasDiarias`, 1_763_000_000],
  ]);

  if (scenario === "recording" && project.tracks[0]) {
    mode = "recording";
    recordingTrackId = project.tracks[0].id;
    recordingDurationSecs = 4.2;
    playheadSecs = 4.2;
    recordingPeaks = generateMusicalPeaks(77, 84);
  }

  const telemetryListeners = new Set<(snap: TelemetrySnapshot) => void>();
  const exportListeners = new Set<(ev: ExportProgressEvent) => void>();
  const fxListeners = new Set<(ev: FxProcessingEvent) => void>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  let telemetryInterval: ReturnType<typeof setInterval> | null = null;

  const scheduleTimeout = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      fn();
    }, ms);
    activeTimers.add(id);
    return id;
  };

  const buildTelemetry = (): TelemetrySnapshot => {
    const totalDurationSecs = maxProjectDuration(project);
    const activeTime =
      mode === "metronomePreview"
        ? previewSecs
        : mode === "countingIn"
        ? -countInRemainingSecs
        : playheadSecs;
    const pos = computeMusicalPos(activeTime, project.bpm, project.beatsPerBar);

    const activeMotion =
      mode === "playing" || mode === "recording" || mode === "metronomePreview";
    const phase = tickCount * 0.35;
    const inputPeak =
      mode === "recording"
        ? clamp(0.32 + 0.38 * Math.abs(Math.sin(phase * 1.4)), 0.08, 0.88)
        : clamp(0.06 + 0.05 * Math.abs(Math.sin(phase * 0.7)), 0.02, 0.18);
    const outputBase =
      mode === "playing" || mode === "recording"
        ? clamp(0.28 + 0.36 * Math.abs(Math.sin(phase * 1.1)), 0, 0.85)
        : 0;

    const selectedTrack = project.tracks.find((t) => t.id === selectedTrackId);
    const trackCompOn = Boolean(
      selectedTrack &&
        !selectedTrack.fx.bypass &&
        selectedTrack.fx.useCustom &&
        selectedTrack.fx.compressor.enabled
    );
    const masterCompOn = !project.fxBypass && project.masterCompressor.enabled;

    return {
      mode,
      playheadSamples: Math.round(playheadSecs * SAMPLE_RATE),
      playheadSecs,
      bar: pos.bar,
      beat: pos.beat,
      beatFraction: pos.beatFraction,
      preDelayRemainingMs: Math.max(0, Math.round(preDelayRemainingMs)),
      inputActive: true,
      rawActive: audioConfig.rawInputMode,
      inputPeak,
      inputRms: inputPeak * 0.62,
      inputClip,
      inputClipCount,
      outputPeakL: outputBase,
      outputPeakR: outputBase * (activeMotion ? 0.94 : 0),
      trackGrDb:
        activeMotion && trackCompOn ? Math.round(outputBase * 4.5 * 10) / 10 : 0,
      guardGrDb: 0,
      masterGrDb:
        activeMotion && masterCompOn ? Math.round(outputBase * 3.8 * 10) / 10 : 0,
      recordingTrackId,
      recordingDurationSecs,
      recordingPeaks: [...recordingPeaks],
      totalDurationSecs,
    };
  };

  const emitTelemetry = () => {
    if (telemetryListeners.size === 0) return;
    const snap = buildTelemetry();
    for (const cb of telemetryListeners) cb(snap);
  };

  let fxProcessingGeneration = 0;
  const emitFxBusyBriefly = () => {
    const generation = ++fxProcessingGeneration;
    for (const cb of fxListeners) cb({ busy: true });
    scheduleTimeout(() => {
      if (generation !== fxProcessingGeneration) return;
      for (const cb of fxListeners) cb({ busy: false });
    }, 90);
  };

  const ensureTelemetryTimer = () => {
    if (telemetryInterval !== null || telemetryListeners.size === 0) return;
    const dtMs = 50;
    const dtSecs = dtMs / 1000;
    telemetryInterval = setInterval(() => {
      tickCount += 1;
      if (mode === "playing") {
        playheadSecs += dtSecs;
        const maxDur = Math.max(maxProjectDuration(project), 16);
        if (playheadSecs >= maxDur) {
          playheadSecs = 0;
          mode = "stopped";
        }
        emitTelemetry();
      } else if (mode === "preDelay") {
        preDelayRemainingMs = Math.max(0, preDelayRemainingMs - dtMs);
        if (preDelayRemainingMs <= 0) {
          if (countInRemainingSecs > 0) {
            mode = "countingIn";
          } else {
            mode = "recording";
          }
        }
        emitTelemetry();
      } else if (mode === "countingIn") {
        countInRemainingSecs = Math.max(0, countInRemainingSecs - dtSecs);
        if (countInRemainingSecs <= 0) {
          mode = "recording";
          playheadSecs = 0;
        }
        emitTelemetry();
      } else if (mode === "recording") {
        playheadSecs += dtSecs;
        recordingDurationSecs += dtSecs;
        const liveAmp = clamp(
          0.2 + 0.55 * Math.abs(Math.sin(tickCount * 0.42)),
          0.08,
          0.88
        );
        recordingPeaks.push(Math.round(liveAmp * 1000) / 1000);
        if (recordingPeaks.length > 360) {
          recordingPeaks = recordingPeaks.slice(-360);
        }
        emitTelemetry();
      } else if (mode === "metronomePreview") {
        previewSecs += dtSecs;
        emitTelemetry();
      } else if (tickCount % 6 === 0) {
        emitTelemetry();
      }
    }, dtMs);
  };

  const maybeStopTelemetryTimer = () => {
    if (telemetryListeners.size === 0 && telemetryInterval !== null) {
      clearInterval(telemetryInterval);
      telemetryInterval = null;
    }
  };

  const listLibrary = (): ProjectEntry[] => {
    const all = new Map(libraryProjects);
    all.set(projectDir, project);
    return [...all]
      .map(([directory, p]) => ({
        name: p.name,
        directory,
        modifiedAt:
          directory === projectDir
            ? Math.floor(Date.now() / 1000)
            : libraryModifiedAt.get(directory) ?? 0,
        trackCount: p.tracks.length,
        takeCount: p.tracks.reduce((n, t) => n + t.takes.length, 0),
      }))
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  };

  /** Parks the open project in the library and makes `next` the workspace. */
  const switchProject = (directory: string, next: Project): WorkspaceState => {
    mode = "stopped";
    playheadSecs = 0;
    recordingTrackId = null;
    recordingDurationSecs = 0;
    recordingPeaks = [];
    libraryProjects.set(projectDir, project);
    libraryModifiedAt.set(projectDir, Math.floor(Date.now() / 1000));
    libraryProjects.delete(directory);
    projectDir = directory;
    project = next;
    selectedTrackId = project.tracks[0]?.id ?? null;
    emitTelemetry();
    return workspace();
  };

  const workspace = (): WorkspaceState => ({
    projectDir,
    project: clone(project),
    audioConfig: clone(audioConfig),
  });

  const forkGlobalFxIfNeeded = (track: Track) => {
    if (!track.fx.useCustom) {
      track.fx.reverb = clone(project.reverb);
      track.fx.eq = clone(project.masterEq);
      track.fx.compressor = clone(project.masterCompressor);
      track.fx.denoise = clone(project.denoise);
      track.fx.useCustom = true;
    }
  };

  return {
    getWorkspaceState: async () => workspace(),
    // The preview keeps edits in memory and has no filesystem failure mode.
    retryProjectSave: async () => {},
    onSaveError: async () => () => {},

    setSelectedTrack: async (trackId) => {
      selectedTrackId = trackId;
    },

    listDevices: async () => clone(defaultDevices()),

    setAudioConfig: async (config) => {
      audioConfig = clone(config);
      return clone(audioConfig);
    },

    createProject: async (directory, name) => {
      if (directory === projectDir || libraryProjects.has(directory)) {
        throw new Error("Ya hay un proyecto en esa carpeta. Ábrelo o elige otra carpeta.");
      }
      return switchProject(directory, makeEmptyProject(name.trim() || "Nuevo proyecto"));
    },

    openProject: async (directory) => {
      if (directory === projectDir) return workspace();
      const folderName =
        directory.split(/[\\/]/).filter(Boolean).pop() ?? "Proyecto abierto";
      return switchProject(
        directory,
        libraryProjects.get(directory) ?? makeMultitrackProject(folderName)
      );
    },

    listLibraryProjects: async () => listLibrary(),

    createLibraryProject: async (name) => {
      const clean = name.trim() || "Nuevo proyecto";
      const base = `${LIBRARY_ROOT}/${fileSlug(clean)}`;
      let directory = base;
      for (let n = 2; directory === projectDir || libraryProjects.has(directory); n++) {
        directory = `${base}_${n}`;
      }
      return switchProject(directory, makeEmptyProject(clean));
    },

    renameLibraryProject: async (directory, name) => {
      const target = directory === projectDir ? project : libraryProjects.get(directory);
      if (!target) throw new Error("El proyecto no pertenece a la biblioteca de Arco.");
      target.name = name.trim() || "Nuevo proyecto";
      return listLibrary();
    },

    deleteLibraryProject: async (directory) => {
      if (directory === projectDir) {
        throw new Error(
          "No se puede borrar el proyecto abierto. Abre otro proyecto primero."
        );
      }
      if (!libraryProjects.delete(directory)) {
        throw new Error("El proyecto no pertenece a la biblioteca de Arco.");
      }
      return listLibrary();
    },

    requestMicrophonePermission: async () => true,
    requestCameraPermission: async () => true,

    shareFile: async () => {
      // The browser preview has no share sheet; treat it as delivered.
    },

    saveToDownloads: async (path: string, subDir?: string | null) => {
      const name = path.split(/[\\/]/).pop() ?? "mezcla.wav";
      const cleanSub = subDir?.trim();
      return cleanSub ? `Descargas/Arco/${cleanSub}/${name}` : `Descargas/Arco/${name}`;
    },

    updateProjectSettings: async (patch: ProjectSettingsPatch) => {
      if (patch.name !== undefined) project.name = patch.name;
      if (patch.bpm !== undefined) project.bpm = clamp(patch.bpm, 20, 300);
      if (patch.beatsPerBar !== undefined) {
        project.beatsPerBar = clamp(Math.round(patch.beatsPerBar), 1, 12);
      }
      if (patch.beatUnit !== undefined) project.beatUnit = patch.beatUnit;
      if (patch.latencyCompensationMs !== undefined) {
        project.latencyCompensationMs = clamp(patch.latencyCompensationMs, 0, 300);
      }
      if (patch.countInBars !== undefined) {
        project.countInBars = clamp(Math.round(patch.countInBars), 0, 4);
      }
      if (patch.preDelaySecs !== undefined) {
        project.preDelaySecs = clamp(Math.round(patch.preDelaySecs), 0, 10);
      }
      if (patch.metronomeEnabled !== undefined) {
        project.metronomeEnabled = patch.metronomeEnabled;
      }
      if (patch.metronomeVolume !== undefined) {
        project.metronomeVolume = clamp(patch.metronomeVolume, 0, 1.5);
      }
      if (patch.fxBypass !== undefined) project.fxBypass = patch.fxBypass;
      if (patch.reverb !== undefined) {
        project.reverb = clampReverb(patch.reverb);
      }
      if (patch.masterEq !== undefined) {
        project.masterEq = clampEq(patch.masterEq);
      }
      if (patch.masterCompressor !== undefined) {
        project.masterCompressor = clampCompressor(patch.masterCompressor);
      }
      if (patch.denoise !== undefined) {
        if (patch.denoise.enabled !== undefined) {
          project.denoise.enabled = patch.denoise.enabled;
        }
        if (patch.denoise.strength !== undefined) {
          project.denoise.strength = clamp(patch.denoise.strength, 0, 1);
        }
        if (patch.denoise.highPassEnabled !== undefined) {
          project.denoise.highPassEnabled = patch.denoise.highPassEnabled;
        }
        if (patch.denoise.declipEnabled !== undefined) {
          project.denoise.declipEnabled = patch.denoise.declipEnabled;
        }
        if (patch.denoise.declipStrength !== undefined) {
          project.denoise.declipStrength = clamp(patch.denoise.declipStrength, 0, 1);
        }
      }
      if (patch.denoise !== undefined || patch.fxBypass !== undefined) {
        emitFxBusyBriefly();
      }
      return clone(project);
    },

    captureNoiseProfile: async (trackId?: string | null) => {
      if (recordingTrackId || measuringNoise) throw new Error("El micrófono está ocupado.");
      const startDir = projectDir;
      mode = "stopped";
      measuringNoise = true;
      captureCancelled = false;
      for (let step = 0; step < 8; step++) {
        await delay(45);
        if (captureCancelled || startDir !== projectDir) {
          measuringNoise = false;
          throw new Error("Captura cancelada.");
        }
      }
      measuringNoise = false;
      const meta = {
        noiseFloorDb: -53.6,
        spectrumBands: generateNoiseSpectrum(idCounter++),
        capturedAt: Math.floor(Date.now() / 1000),
      };
      if (trackId) {
        const track = project.tracks.find((t) => t.id === trackId);
        if (track) {
          forkGlobalFxIfNeeded(track);
          track.fx.denoise.profileMeta = meta;
          track.fx.denoise.enabled = true;
          track.fx.bypass = false;
        }
      } else {
        project.denoise.profileMeta = meta;
        project.denoise.enabled = true;
      }
      emitFxBusyBriefly();
      return clone(project);
    },

    cancelNoiseCapture: async () => {
      captureCancelled = true;
    },

    clearNoiseProfile: async (trackId?: string | null) => {
      if (trackId) {
        const track = project.tracks.find((t) => t.id === trackId);
        if (track) {
          forkGlobalFxIfNeeded(track);
          track.fx.denoise.noiseProfile = null;
          track.fx.denoise.profileMeta = null;
        }
      } else {
        project.denoise.noiseProfile = null;
        project.denoise.profileMeta = null;
      }
      emitFxBusyBriefly();
      return clone(project);
    },

    addTrack: async (name?: string) => {
      const nextNum = project.tracks.length + 1;
      const track: Track = {
        id: `track-mock-${++idCounter}`,
        name: name?.trim() || `Violín ${nextNum}`,
        gain: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        offsetMs: 0,
        fx: defaultTrackFx(),
        takes: [],
        activeTakeId: null,
      };
      project.tracks.push(track);
      return clone(project);
    },

    deleteTrack: async (trackId: string) => {
      project.tracks = project.tracks.filter((t) => t.id !== trackId);
      emitTelemetry();
      return clone(project);
    },

    updateTrack: async (trackId: string, patch: TrackPatch) => {
      const track = project.tracks.find((t) => t.id === trackId);
      if (!track) throw new Error("Pista no encontrada");

      if (patch.name !== undefined) track.name = patch.name;
      if (patch.gain !== undefined) track.gain = clamp(patch.gain, 0, 2);
      if (patch.pan !== undefined) track.pan = clamp(patch.pan, -1, 1);
      if (patch.muted !== undefined) track.muted = patch.muted;
      if (patch.solo !== undefined) track.solo = patch.solo;
      if (patch.offsetMs !== undefined) {
        track.offsetMs = clamp(patch.offsetMs, -200, 200);
      }
      if (patch.activeTakeId !== undefined) {
        track.activeTakeId = patch.activeTakeId;
      }
      if (patch.fx) {
        if (patch.fx.resetAll) {
          track.fx = defaultTrackFx();
        } else {
          const editingModules =
            patch.fx.reverb !== undefined ||
            patch.fx.eq !== undefined ||
            patch.fx.compressor !== undefined ||
            patch.fx.denoise !== undefined;
          if (editingModules) forkGlobalFxIfNeeded(track);

          if (patch.fx.bypass !== undefined) track.fx.bypass = patch.fx.bypass;
          if (patch.fx.reverb !== undefined) {
            track.fx.reverb = clampReverb(patch.fx.reverb);
          }
          if (patch.fx.eq !== undefined) {
            track.fx.eq = clampEq(patch.fx.eq);
          }
          if (patch.fx.compressor !== undefined) {
            track.fx.compressor = clampCompressor(patch.fx.compressor);
          }
          if (patch.fx.denoise !== undefined) {
            if (patch.fx.denoise.enabled !== undefined) {
              track.fx.denoise.enabled = patch.fx.denoise.enabled;
            }
            if (patch.fx.denoise.strength !== undefined) {
              track.fx.denoise.strength = clamp(patch.fx.denoise.strength, 0, 1);
            }
            if (patch.fx.denoise.highPassEnabled !== undefined) {
              track.fx.denoise.highPassEnabled = patch.fx.denoise.highPassEnabled;
            }
            if (patch.fx.denoise.declipEnabled !== undefined) {
              track.fx.denoise.declipEnabled = patch.fx.denoise.declipEnabled;
            }
            if (patch.fx.denoise.declipStrength !== undefined) {
              track.fx.denoise.declipStrength = clamp(patch.fx.denoise.declipStrength, 0, 1);
            }
            emitFxBusyBriefly();
          }
        }
      }
      return clone(project);
    },

    deleteTake: async (trackId: string, takeId: string) => {
      const track = project.tracks.find((t) => t.id === trackId);
      if (!track) throw new Error("Pista no encontrada");
      track.takes = track.takes.filter((t) => t.id !== takeId);
      if (track.activeTakeId === takeId) {
        track.activeTakeId = track.takes[track.takes.length - 1]?.id ?? null;
      }
      emitTelemetry();
      return clone(project);
    },

    play: async () => {
      if (measuringNoise || recordingTrackId) return;
      mode = "playing";
      emitTelemetry();
    },

    stop: async () => {
      mode = "stopped";
      emitTelemetry();
    },

    seek: async (seconds: number) => {
      playheadSecs = Math.max(0, seconds);
      emitTelemetry();
    },

    startRecord: async (trackId: string) => {
      if (measuringNoise || recordingTrackId) throw new Error("El micrófono está ocupado.");
      const track = project.tracks.find((t) => t.id === trackId);
      if (!track) throw new Error("Pista no encontrada");
      recordingTrackId = trackId;
      recordingDurationSecs = 0;
      recordingPeaks = [];
      playheadSecs = 0;
      inputClip = false;
      inputClipCount = 0;
      const secPerBeat = 60 / Math.max(20, project.bpm);
      preDelayRemainingMs = project.preDelaySecs * 1000;
      countInRemainingSecs =
        project.countInBars * project.beatsPerBar * secPerBeat;

      if (preDelayRemainingMs > 0) {
        mode = "preDelay";
      } else if (countInRemainingSecs > 0) {
        mode = "countingIn";
      } else {
        mode = "recording";
      }
      emitTelemetry();
    },

    stopRecord: async (save: boolean) => {
      const wasRecording = mode === "recording";
      const targetId = recordingTrackId;
      const dur = Math.max(0.4, recordingDurationSecs);
      const capturedPeaks =
        recordingPeaks.length >= 16
          ? [...recordingPeaks]
          : generateMusicalPeaks(idCounter++, 120);

      mode = "stopped";
      recordingTrackId = null;
      recordingDurationSecs = 0;
      recordingPeaks = [];
      preDelayRemainingMs = 0;
      countInRemainingSecs = 0;
      playheadSecs = 0;

      if (save && wasRecording && targetId) {
        const track = project.tracks.find((t) => t.id === targetId);
        if (track) {
          const takeNum = track.takes.length + 1;
          const takeId = `take-mock-${++idCounter}`;
          track.takes.push({
            id: takeId,
            name: `Toma ${takeNum}`,
            fileName: `${takeId}.wav`,
            durationSecs: Math.round(dur * 10) / 10,
            peaks: capturedPeaks,
            createdAt: Math.floor(Date.now() / 1000),
          });
          track.activeTakeId = takeId;
          const denoiseEnabled = track.fx.useCustom
            ? track.fx.denoise.enabled || Boolean(track.fx.denoise.declipEnabled)
            : !project.fxBypass &&
              (project.denoise.enabled || Boolean(project.denoise.declipEnabled));
          if (!track.fx.bypass && denoiseEnabled) emitFxBusyBriefly();
        }
      }
      emitTelemetry();
      return clone(project);
    },

    metronomePreviewStart: async () => {
      previewSecs = 0;
      mode = "metronomePreview";
      emitTelemetry();
    },

    metronomePreviewStop: async () => {
      if (mode === "metronomePreview") {
        mode = "stopped";
        emitTelemetry();
      }
    },

    resetInputClip: async () => {
      inputClip = false;
      inputClipCount = 0;
      emitTelemetry();
    },

    runLatencyCalibration: async (): Promise<CalibrationResult> => {
      await delay(180);
      return {
        latencyMs: 18.4,
        latencySamples: Math.round((18.4 / 1000) * SAMPLE_RATE),
        confidence: 0.96,
        measuredPulses: 4,
        message: "Calibración simulada completada",
      };
    },

    exportProjectWav: async (
      outputPath: string | null,
      normalize: boolean
    ): Promise<ExportSummary> => {
      const anySolo = project.tracks.some((t) => t.solo);
      const audibleTracks = project.tracks.filter((t) => {
        const audible = anySolo ? t.solo : !t.muted;
        return audible && Boolean(t.activeTakeId);
      });
      if (audibleTracks.length === 0) {
        throw new Error("No hay pistas activas con tomas para exportar.");
      }

      const stages: ExportProgressEvent[] = [
        { progress: 0.18, stage: "Leyendo tomas activas..." },
        { progress: 0.45, stage: "Procesando cadena de FX..." },
        { progress: 0.78, stage: "Mezclando pistas estéreo..." },
        { progress: 0.95, stage: "Escribiendo WAV 24-bit..." },
      ];
      for (const ev of stages) {
        for (const cb of exportListeners) cb(ev);
        await delay(55);
      }

      const durationSecs = audibleTracks.reduce((max, tr) => {
        const take = tr.takes.find((tk) => tk.id === tr.activeTakeId);
        return Math.max(max, take?.durationSecs ?? 0);
      }, 0);

      return {
        outputPath:
          outputPath ??
          `/data/user/0/dev.arco.recorder/cache/exports/${fileSlug(project.name)}.wav`,
        durationSecs,
        peakDb: normalize ? -1.0 : -3.4,
        tracksIncluded: audibleTracks.length,
      };
    },

    exportVideoCollage: async (
      outputPath: string | null,
      settings: VideoCollageSettings
    ): Promise<VideoExportSummary> => {
      const anySolo = project.tracks.some((t) => t.solo);
      const activeVideos = project.tracks.filter((t) => {
        const audible = anySolo ? t.solo : !t.muted;
        if (!audible || !t.activeTakeId) return false;
        const take = t.takes.find((tk) => tk.id === t.activeTakeId);
        return Boolean(take?.videoFileName);
      });
      if (activeVideos.length === 0) {
        throw new Error("No hay pistas activas con vídeo para montar.");
      }

      const stages: ExportProgressEvent[] = [
        { progress: 0.2, stage: "Mezclando audio maestro (MixChain)..." },
        { progress: 0.55, stage: "Componiendo cuadrícula de vídeo..." },
        { progress: 0.88, stage: "Codificando MP4 (H.264 + AAC)..." },
      ];
      for (const ev of stages) {
        for (const cb of exportListeners) cb(ev);
        await delay(55);
      }

      const durationSecs = activeVideos.reduce((max, tr) => {
        const take = tr.takes.find((tk) => tk.id === tr.activeTakeId);
        return Math.max(max, take?.durationSecs ?? 0);
      }, 0);
      const canvas = getCanvasSize(settings.aspectRatio);
      const out =
        outputPath ??
        `/data/user/0/dev.arco.recorder/cache/exports/${fileSlug(project.name)}_video.mp4`;
      return {
        outputPath: out,
        outputFiles: [out],
        durationSecs,
        tracksIncluded: activeVideos.length,
        width: canvas.width,
        height: canvas.height,
      };
    },

    exportVideoIndividual: async (
      outputDir: string | null,
      settings: IndividualVideoExportSettings
    ): Promise<VideoExportSummary> => {
      const anySolo = project.tracks.some((t) => t.solo);
      const activeVideos = project.tracks.filter((t) => {
        const audible = anySolo ? t.solo : !t.muted;
        if (!audible || !t.activeTakeId) return false;
        const take = t.takes.find((tk) => tk.id === t.activeTakeId);
        return Boolean(take?.videoFileName);
      });
      if (activeVideos.length === 0) {
        throw new Error("No hay pistas activas con vídeo para exportar.");
      }

      const destDir =
        outputDir ??
        `/data/user/0/dev.arco.recorder/cache/exports/${fileSlug(project.name)}`;
      const files: string[] = [];
      let maxDuration = 0;

      for (let i = 0; i < activeVideos.length; i++) {
        const tr = activeVideos[i];
        const take = tr.takes.find((tk) => tk.id === tr.activeTakeId);
        maxDuration = Math.max(maxDuration, take?.durationSecs ?? 0);
        const pct = (i + 1) / (activeVideos.length + (settings.includeMasterWav ? 1 : 0));
        for (const cb of exportListeners) {
          cb({
            progress: pct * 0.92,
            stage: `Exportando pista ${tr.name} (${i + 1}/${activeVideos.length})...`,
          });
        }
        await delay(45);
        files.push(`${destDir}/${String(i + 1).padStart(2, "0")}_${fileSlug(tr.name)}.mp4`);
      }

      if (settings.includeMasterWav) {
        for (const cb of exportListeners) {
          cb({ progress: 0.96, stage: "Guardando WAV estéreo master..." });
        }
        await delay(40);
        files.push(`${destDir}/${fileSlug(project.name)}_master.wav`);
      }

      return {
        outputPath: destDir,
        outputFiles: files,
        durationSecs: maxDuration,
        tracksIncluded: activeVideos.length,
        width: 1280,
        height: 720,
      };
    },

    getTakeVideoUrl: () => null,
    getTakeAudioUrl: () => null,

    beginVideoCapture: async (extension: "mp4" | "webm") =>
      `mock-vid-${++idCounter}.${extension}`,

    appendVideoChunk: async () => {
      // No-op in memory mock backend
    },

    finishVideoCapture: async (params: FinishVideoCaptureParams) => {
      const track = project.tracks.find((t) => t.id === params.trackId);
      const take = track?.takes.find((tk) => tk.id === params.takeId);
      if (take) {
        const ext = params.captureId.endsWith(".webm") ? "webm" : "mp4";
        take.videoFileName = `take_video_${take.id.slice(0, 8)}.${ext}`;
        take.videoStartOffsetMs = params.videoStartOffsetMs;
        take.videoWidth = params.width ?? 1280;
        take.videoHeight = params.height ?? 720;
        take.videoMirrored = params.mirrored;
      }
      return clone(project);
    },

    discardVideoCapture: async () => {
      // No-op in memory mock backend
    },

    setTakeVideoSyncOffset: async (trackId, takeId, offsetMs, applyToAll = false) => {
      const safe = Number.isFinite(offsetMs)
        ? Math.max(-2000, Math.min(2000, offsetMs))
        : 0;
      if (applyToAll) {
        for (const tr of project.tracks) {
          for (const tk of tr.takes) {
            if (tk.videoFileName) tk.videoSyncOffsetMs = safe;
          }
        }
      } else {
        const take = project.tracks
          .find((t) => t.id === trackId)
          ?.takes.find((tk) => tk.id === takeId);
        if (take) take.videoSyncOffsetMs = safe;
      }
      return clone(project);
    },

    revealInExplorer: async () => {
      // No-op in browser preview mode
    },

    pickProjectDirectory: async (title: string) => {
      const slug = title.toLowerCase().includes("nuevo")
        ? `NuevoProyecto_${++idCounter}`
        : "Cuarteto_Demo";
      return `/Users/demo/ArcoProjects/${slug}`;
    },

    pickExportWavPath: async (defaultName: string) =>
      `/Users/demo/ArcoProjects/Exports/${defaultName}`,

    pickExportVideoPath: async (defaultName: string) =>
      `/Users/demo/ArcoProjects/Exports/${defaultName}`,

    pickExportDirectory: async () => "/Users/demo/ArcoProjects/Exports/Pistas",

    onTelemetry: async (cb) => {
      telemetryListeners.add(cb);
      ensureTelemetryTimer();
      queueMicrotask(() => {
        if (telemetryListeners.has(cb)) cb(buildTelemetry());
      });
      return () => {
        telemetryListeners.delete(cb);
        maybeStopTelemetryTimer();
      };
    },

    onExportProgress: async (cb) => {
      exportListeners.add(cb);
      return () => {
        exportListeners.delete(cb);
      };
    },

    onFxProcessing: async (cb) => {
      fxListeners.add(cb);
      return () => {
        fxListeners.delete(cb);
      };
    },

    dispose: () => {
      if (telemetryInterval !== null) {
        clearInterval(telemetryInterval);
        telemetryInterval = null;
      }
      for (const id of activeTimers) clearTimeout(id);
      activeTimers.clear();
      telemetryListeners.clear();
      exportListeners.clear();
      fxListeners.clear();
    },
  };
}
