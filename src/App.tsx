import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  ChevronDown,
  Circle,
  Download,
  FolderOpen,
  FolderPlus,
  Headphones,
  Keyboard,
  Mic,
  Play,
  Plus,
  RefreshCw,
  SkipBack,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { api } from "./api";
import { CalibrationModal } from "./components/CalibrationModal";
import { ExportModal } from "./components/ExportModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TimelineRuler } from "./components/TimelineRuler";
import { TrackRow } from "./components/TrackRow";
import type {
  AudioConfig,
  AudioDeviceList,
  InputChannelMode,
  Project,
  TelemetrySnapshot,
} from "./types";

const TRACK_COLORS = [
  "#c98a4b",
  "#5ea383",
  "#5b8ec9",
  "#b86b86",
  "#b5a24a",
  "#8b78c7",
];

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  mode: "stopped",
  playheadSamples: 0,
  playheadSecs: 0,
  bar: 1,
  beat: 1,
  beatFraction: 0,
  preDelayRemainingMs: 0,
  inputPeak: 0,
  inputRms: 0,
  inputClip: false,
  recordingTrackId: null,
  recordingDurationSecs: 0,
  recordingPeaks: [],
  totalDurationSecs: 0,
};

const REVERB_PRESETS = [
  { id: "studio", label: "Estudio", mix: 0.16, roomSize: 0.38, damping: 0.65 },
  { id: "chamber", label: "Cámara", mix: 0.24, roomSize: 0.58, damping: 0.55 },
  { id: "hall", label: "Auditorio", mix: 0.34, roomSize: 0.78, damping: 0.44 },
];

function formatTime(secs: number): string {
  const neg = secs < 0;
  const abs = Math.abs(secs);
  const mins = Math.floor(abs / 60);
  const rem = abs - mins * 60;
  return `${neg ? "-" : ""}${String(mins).padStart(2, "0")}:${rem
    .toFixed(1)
    .padStart(4, "0")}`;
}

function MetronomeIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5.5 20.5 9.2 4.8A1.8 1.8 0 0 1 11 3.4h2a1.8 1.8 0 0 1 1.8 1.4l3.7 15.7a1 1 0 0 1-1 1.2H6.5a1 1 0 0 1-1-1.2Z" />
      <path d="M12 16.5 17.5 6.5" />
      <circle cx="15.3" cy="10.5" r="1.4" fill="currentColor" stroke="none" />
      <path d="M8.2 16.5h7.6" />
    </svg>
  );
}

type OpenPopover = "metronome" | "audio" | "fx" | null;

interface SavingTakeState {
  trackId: string;
  durationSecs: number;
  peaks: number[];
}

export default function App() {
  const [projectDir, setProjectDir] = useState<string>("");
  const [project, setProject] = useState<Project | null>(null);
  const [audioConfig, setAudioConfig] = useState<AudioConfig>({
    inputDeviceId: null,
    outputDeviceId: null,
    inputChannelMode: "monoCh1",
    rawInputMode: true,
  });
  const [devices, setDevices] = useState<AudioDeviceList>({
    inputs: [],
    outputs: [],
  });
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [capturingNoise, setCapturingNoise] = useState(false);
  const [processingDenoise, setProcessingDenoise] = useState(false);
  const [savingTake, setSavingTake] = useState<SavingTakeState | null>(null);
  const [showCalibration, setShowCalibration] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const metroAnchorRef = useRef<HTMLDivElement | null>(null);
  const audioAnchorRef = useRef<HTMLDivElement | null>(null);
  const fxAnchorRef = useRef<HTMLDivElement | null>(null);
  const denoiseTimerRef = useRef<number | null>(null);
  const denoiseReqIdRef = useRef<number>(0);
  const tapTimesRef = useRef<number[]>([]);
  const lastLiveRecRef = useRef<SavingTakeState | null>(null);

  const flashStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    window.setTimeout(() => {
      setStatusMessage((cur) => (cur === msg ? null : cur));
    }, 3800);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
    } catch (e) {
      flashStatus(`Error listando dispositivos: ${e}`);
    }
  }, [flashStatus]);

  // Stop metronome audition automatically when closing the metronome popover
  const closePopovers = useCallback(() => {
    setOpenPopover((cur) => {
      if (cur === "metronome") {
        void api.metronomePreviewStop();
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!openPopover) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        openPopover === "metronome" &&
        metroAnchorRef.current &&
        !metroAnchorRef.current.contains(target)
      ) {
        closePopovers();
      }
      if (
        openPopover === "audio" &&
        audioAnchorRef.current &&
        !audioAnchorRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
      if (
        openPopover === "fx" &&
        fxAnchorRef.current &&
        !fxAnchorRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [openPopover, closePopovers]);

  useEffect(() => {
    (async () => {
      try {
        const [ws, list] = await Promise.all([
          api.getWorkspaceState(),
          api.listDevices(),
        ]);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setAudioConfig(ws.audioConfig);
        setDevices(list);
        if (ws.project.tracks.length > 0) {
          setSelectedTrackId(ws.project.tracks[0].id);
        }
      } catch (e) {
        flashStatus(`Error inicializando: ${e}`);
      }
    })();

    let unlisten: (() => void) | null = null;
    api.onTelemetry((snap) => {
      if (snap.mode === "recording" && snap.recordingTrackId) {
        lastLiveRecRef.current = {
          trackId: snap.recordingTrackId,
          durationSecs: snap.recordingDurationSecs,
          peaks: snap.recordingPeaks,
        };
      }
      setTelemetry(snap);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [flashStatus]);

  const isRecordingSession =
    telemetry.mode === "preDelay" ||
    telemetry.mode === "countingIn" ||
    telemetry.mode === "recording";
  const isPlaying = telemetry.mode === "playing";
  const isMetronomePreviewing = telemetry.mode === "metronomePreview";

  const visibleDuration = useMemo(() => {
    const maxTake =
      project?.tracks.reduce((acc, tr) => {
        const active = tr.takes.find((t) => t.id === tr.activeTakeId);
        return Math.max(acc, active?.durationSecs ?? 0);
      }, 0) ?? 0;
    const raw = Math.max(
      telemetry.totalDurationSecs,
      maxTake,
      telemetry.recordingDurationSecs,
      savingTake?.durationSecs ?? 0,
      16
    );
    return raw > 16 ? raw * 1.12 : 16;
  }, [
    project,
    telemetry.totalDurationSecs,
    telemetry.recordingDurationSecs,
    savingTake,
  ]);

  const handleUpdateProject = useCallback(
    async (patch: Parameters<typeof api.updateProjectSettings>[0]) => {
      const isDenoise = Boolean(patch.denoise);
      let reqId = 0;
      if (isDenoise) {
        reqId = ++denoiseReqIdRef.current;
        setProcessingDenoise(true);
      }
      try {
        const updated = await api.updateProjectSettings(patch);
        if (!isDenoise || reqId === denoiseReqIdRef.current) {
          setProject(updated);
        }
      } catch (e) {
        flashStatus(`Error guardando ajustes: ${e}`);
      } finally {
        if (isDenoise && reqId === denoiseReqIdRef.current) {
          setProcessingDenoise(false);
        }
      }
    },
    [flashStatus]
  );

  const handleDenoiseStrengthChange = useCallback(
    (strength: number) => {
      setProject((prev) =>
        prev
          ? {
              ...prev,
              denoise: { ...prev.denoise, enabled: true, strength },
            }
          : prev
      );
      if (denoiseTimerRef.current !== null) {
        window.clearTimeout(denoiseTimerRef.current);
      }
      denoiseTimerRef.current = window.setTimeout(() => {
        denoiseTimerRef.current = null;
        void handleUpdateProject({
          denoise: { enabled: true, strength },
        });
      }, 140);
    },
    [handleUpdateProject]
  );

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length > 0 && now - taps[taps.length - 1] > 2000) {
      taps.length = 0;
    }
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) {
        sum += taps[i] - taps[i - 1];
      }
      const avgMs = sum / (taps.length - 1);
      const bpm = Math.round(Math.max(30, Math.min(240, 60000 / avgMs)));
      void handleUpdateProject({ bpm });
    }
  }, [handleUpdateProject]);

  const handleCaptureNoiseProfile = useCallback(async () => {
    if (isRecordingSession || capturingNoise) return;
    setCapturingNoise(true);
    flashStatus("Analizando ruido de fondo (2 s de silencio)...");
    try {
      const updated = await api.captureNoiseProfile();
      setProject(updated);
      flashStatus("Perfil de ruido guardado.");
    } catch (e) {
      flashStatus(`Error capturando ruido: ${e}`);
    } finally {
      setCapturingNoise(false);
    }
  }, [isRecordingSession, capturingNoise, flashStatus]);

  const handleAddTrack = useCallback(async () => {
    if (isRecordingSession) return;
    try {
      const updated = await api.addTrack();
      setProject(updated);
      const last = updated.tracks[updated.tracks.length - 1];
      if (last) setSelectedTrackId(last.id);
    } catch (e) {
      flashStatus(`Error añadiendo pista: ${e}`);
    }
  }, [isRecordingSession, flashStatus]);

  const handleStartOrStopRecord = useCallback(
    async (trackId?: string) => {
      if (savingTake) return;

      if (isRecordingSession) {
        const snapshot = lastLiveRecRef.current;
        if (snapshot && telemetry.mode === "recording") {
          setSavingTake(snapshot);
        }
        try {
          const updated = await api.stopRecord(true);
          setProject(updated);
          if (snapshot) {
            flashStatus("Toma guardada.");
          }
        } catch (e) {
          flashStatus(`Error guardando toma: ${e}`);
        } finally {
          setSavingTake(null);
          lastLiveRecRef.current = null;
        }
        return;
      }

      const target =
        trackId ?? selectedTrackId ?? project?.tracks[0]?.id ?? null;
      if (!target) {
        flashStatus("Añade una pista primero para grabar.");
        return;
      }
      setSelectedTrackId(target);
      closePopovers();
      lastLiveRecRef.current = null;
      try {
        await api.startRecord(target);
      } catch (e) {
        flashStatus(`No se pudo iniciar la grabación: ${e}`);
      }
    },
    [
      savingTake,
      isRecordingSession,
      telemetry.mode,
      selectedTrackId,
      project,
      closePopovers,
      flashStatus,
    ]
  );

  const handleDiscardRecord = useCallback(async () => {
    if (!isRecordingSession) return;
    lastLiveRecRef.current = null;
    try {
      const updated = await api.stopRecord(false);
      setProject(updated);
      flashStatus("Toma descartada.");
    } catch (e) {
      flashStatus(`Error descartando toma: ${e}`);
    }
  }, [isRecordingSession, flashStatus]);

  const handleTogglePlay = useCallback(async () => {
    if (isRecordingSession) {
      await handleStartOrStopRecord();
      return;
    }
    if (isPlaying || isMetronomePreviewing) {
      await api.stop();
    } else {
      await api.play();
    }
  }, [isRecordingSession, isPlaying, isMetronomePreviewing, handleStartOrStopRecord]);

  const handleStepBars = useCallback(
    async (deltaBars: number) => {
      if (!project || isRecordingSession) return;
      const secPerBar =
        (60 / Math.max(20, project.bpm)) * Math.max(1, project.beatsPerBar);
      const next = Math.max(0, telemetry.playheadSecs + deltaBars * secPerBar);
      await api.seek(next);
    },
    [project, isRecordingSession, telemetry.playheadSecs]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (showCalibration || showExport) return;

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (isRecordingSession) {
          void handleDiscardRecord();
        } else if (showShortcuts) {
          setShowShortcuts(false);
        } else if (openPopover) {
          closePopovers();
        }
        return;
      }
      if (showShortcuts) return;

      if (e.code === "Space") {
        e.preventDefault();
        void handleTogglePlay();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        void handleStartOrStopRecord();
      } else if (e.key === "Enter" || e.key === "0" || e.key === "Home") {
        if (!isRecordingSession) {
          e.preventDefault();
          void api.seek(0);
        }
      } else if (e.key === "ArrowLeft" || e.key === ",") {
        e.preventDefault();
        void handleStepBars(e.shiftKey ? -4 : -1);
      } else if (e.key === "ArrowRight" || e.key === ".") {
        e.preventDefault();
        void handleStepBars(e.shiftKey ? 4 : 1);
      } else if (e.key === "ArrowUp" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx = idx <= 0 ? 0 : idx - 1;
        setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (e.key === "ArrowDown" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx =
          idx < 0 ? 0 : Math.min(project.tracks.length - 1, idx + 1);
        setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (/^[1-9]$/.test(e.key) && project) {
        const idx = Number(e.key) - 1;
        if (idx < project.tracks.length) {
          e.preventDefault();
          setSelectedTrackId(project.tracks[idx].id);
        }
      } else if ((e.key === "k" || e.key === "K") && project) {
        e.preventDefault();
        void handleUpdateProject({
          metronomeEnabled: !project.metronomeEnabled,
        });
      } else if ((e.key === "m" || e.key === "M") && project && selectedTrackId) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void api.updateTrack(tr.id, { muted: !tr.muted }).then(setProject);
        }
      } else if (
        (e.key === "s" || e.key === "S") &&
        !e.ctrlKey &&
        project &&
        selectedTrackId
      ) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void api.updateTrack(tr.id, { solo: !tr.solo }).then(setProject);
        }
      } else if ((e.key === "n" || e.key === "N") && !e.ctrlKey) {
        e.preventDefault();
        void handleAddTrack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    showCalibration,
    showExport,
    showShortcuts,
    openPopover,
    isRecordingSession,
    project,
    selectedTrackId,
    closePopovers,
    handleTogglePlay,
    handleStartOrStopRecord,
    handleDiscardRecord,
    handleStepBars,
    handleUpdateProject,
    handleAddTrack,
  ]);

  const handleAudioConfigChange = async (next: AudioConfig) => {
    setAudioConfig(next);
    try {
      const confirmed = await api.setAudioConfig(next);
      setAudioConfig(confirmed);
    } catch (e) {
      flashStatus(`Error aplicando dispositivo de audio: ${e}`);
    }
  };

  const handleOpenProject = async () => {
    const chosen = await open({
      directory: true,
      multiple: false,
      title: "Abrir proyecto",
    });
    if (typeof chosen === "string") {
      try {
        const ws = await api.openProject(chosen);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setSelectedTrackId(ws.project.tracks[0]?.id ?? null);
        flashStatus(`Proyecto abierto: ${ws.project.name}`);
      } catch (e) {
        flashStatus(`Error abriendo proyecto: ${e}`);
      }
    }
  };

  const handleNewProject = async () => {
    const chosen = await open({
      directory: true,
      multiple: false,
      title: "Carpeta del nuevo proyecto",
    });
    if (typeof chosen === "string") {
      const folderName =
        chosen.split(/[\\/]/).filter(Boolean).pop() ?? "Nuevo proyecto";
      try {
        const ws = await api.createProject(chosen, folderName);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setSelectedTrackId(ws.project.tracks[0]?.id ?? null);
        flashStatus(`Proyecto creado: ${ws.project.name}`);
      } catch (e) {
        flashStatus(`Error creando proyecto: ${e}`);
      }
    }
  };

  if (!project) {
    return (
      <div className="loading-screen">
        <span>Iniciando Arco...</span>
      </div>
    );
  }

  const meterPct = Math.min(
    100,
    Math.round(Math.pow(telemetry.inputPeak, 0.55) * 100)
  );
  const beatDots = Array.from({ length: project.beatsPerBar }, (_, i) => i + 1);
  const beatFlashActive =
    (isPlaying ||
      isMetronomePreviewing ||
      telemetry.mode === "countingIn" ||
      telemetry.mode === "recording") &&
    telemetry.beatFraction < 0.28;

  const activeInputName =
    devices.inputs.find((d) => d.id === audioConfig.inputDeviceId)?.name ??
    devices.inputs.find((d) => d.isDefault)?.name ??
    "Predeterminada";

  return (
    <div className="app-shell">
      {/* Unified Top Control Bar */}
      <header className="control-bar">
        <div className="cb-left">
          <div className="cb-project-group">
            <input
              className="project-title-input"
              value={project.name}
              onChange={(e) => handleUpdateProject({ name: e.target.value })}
              aria-label="Nombre del proyecto"
              title={projectDir}
            />
          </div>

          <div className="segmented-group">
            <button
              className="seg-btn"
              onClick={handleNewProject}
              disabled={isRecordingSession}
              title="Nuevo proyecto"
            >
              <FolderPlus size={14} />
            </button>
            <button
              className="seg-btn"
              onClick={handleOpenProject}
              disabled={isRecordingSession}
              title="Abrir proyecto"
            >
              <FolderOpen size={14} />
            </button>
            <button
              className="seg-btn"
              onClick={() => {
                closePopovers();
                setShowExport(true);
              }}
              disabled={isRecordingSession}
              title="Exportar mezcla WAV"
            >
              <Download size={14} />
            </button>
          </div>
        </div>

        {/* Center: Transport + Studio LCD + Metronome */}
        <div className="cb-center">
          <div className="segmented-group transport-group">
            <button
              className="seg-btn"
              onClick={() => api.seek(0)}
              disabled={isRecordingSession}
              title="Volver al inicio (Enter / 0)"
            >
              <SkipBack size={15} />
            </button>
            <button
              className="seg-btn"
              onClick={() => {
                if (isRecordingSession) {
                  void handleStartOrStopRecord();
                } else {
                  void api.stop();
                }
              }}
              title="Parar"
            >
              <Square size={13} fill="currentColor" />
            </button>
            <button
              className={`seg-btn play-seg ${isPlaying ? "active" : ""}`}
              onClick={handleTogglePlay}
              title="Reproducir / Parar (Espacio)"
            >
              <Play size={14} fill="currentColor" />
            </button>
            <button
              className={`seg-btn rec-seg ${isRecordingSession ? "active" : ""}`}
              onClick={() => handleStartOrStopRecord()}
              disabled={Boolean(savingTake)}
              title="Grabar (R)"
            >
              <Circle size={13} fill="currentColor" />
            </button>
          </div>

          <div
            className={`studio-lcd ${isRecordingSession ? "lcd-rec" : ""} ${
              isMetronomePreviewing ? "lcd-preview" : ""
            }`}
            onClick={() => {
              if (openPopover === "metronome") {
                closePopovers();
              } else {
                setOpenPopover("metronome");
              }
            }}
            title="Tempo, compás y metrónomo"
          >
            <div className="lcd-col lcd-primary">
              <div className="lcd-val-bar">
                <span>
                  {telemetry.bar < 0
                    ? `-${Math.abs(telemetry.bar)}`
                    : String(telemetry.bar).padStart(2, "0")}
                </span>
                <span className="lcd-dot">.</span>
                <span className="lcd-beat">{telemetry.beat}</span>
              </div>
              <div className="lcd-sub">{formatTime(telemetry.playheadSecs)}</div>
            </div>

            <div className="lcd-divider" />

            <div className="lcd-col lcd-meta">
              <div className="lcd-val-small">{Math.round(project.bpm)}</div>
              <div className="lcd-sub">BPM</div>
            </div>

            <div className="lcd-divider" />

            <div className="lcd-col lcd-meta">
              <div className="lcd-val-small">
                {project.beatsPerBar}/{project.beatUnit}
              </div>
              <div className="lcd-sub">COMPÁS</div>
            </div>

            <div className="lcd-beat-strip">
              {beatDots.map((b) => {
                const lit = beatFlashActive && telemetry.beat === b;
                return (
                  <span
                    key={b}
                    className={`lcd-led ${b === 1 ? "first" : ""} ${lit ? "lit" : ""}`}
                  />
                );
              })}
            </div>
          </div>

          {/* Metronome Split Control */}
          <div className="popover-anchor" ref={metroAnchorRef}>
            <div className="segmented-group">
              <button
                className={`seg-btn metro-seg ${
                  project.metronomeEnabled || isMetronomePreviewing ? "active" : ""
                }`}
                onClick={() =>
                  handleUpdateProject({
                    metronomeEnabled: !project.metronomeEnabled,
                  })
                }
                title="Metrónomo (K)"
              >
                <MetronomeIcon size={15} />
              </button>
              <button
                className={`seg-btn metro-caret ${
                  openPopover === "metronome" ? "open" : ""
                }`}
                onClick={() => {
                  if (openPopover === "metronome") {
                    closePopovers();
                  } else {
                    setOpenPopover("metronome");
                  }
                }}
                title="Ajustes de metrónomo y tempo"
              >
                <ChevronDown size={13} />
              </button>
            </div>

            {openPopover === "metronome" && (
              <div className="popover-panel metro-popover">
                <div className="popover-title-row">
                  <span>Metrónomo</span>
                  <button
                    className={`preview-click-btn ${
                      isMetronomePreviewing ? "active" : ""
                    }`}
                    disabled={isRecordingSession}
                    onClick={() => {
                      if (isMetronomePreviewing) {
                        void api.metronomePreviewStop();
                      } else {
                        void api.metronomePreviewStart();
                      }
                    }}
                    title="Escuchar el pulso actual antes de grabar"
                  >
                    {isMetronomePreviewing ? (
                      <>
                        <Square size={10} fill="currentColor" />
                        <span>Detener</span>
                      </>
                    ) : (
                      <>
                        <Play size={10} fill="currentColor" />
                        <span>Probar pulso</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="popover-section">
                  <div className="popover-row">
                    <span>Click activo</span>
                    <button
                      className={`switch-pill ${project.metronomeEnabled ? "on" : ""}`}
                      onClick={() =>
                        handleUpdateProject({
                          metronomeEnabled: !project.metronomeEnabled,
                        })
                      }
                    >
                      {project.metronomeEnabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <label className="popover-row">
                    <span>Volumen</span>
                    <div className="popover-slider-wrap">
                      <input
                        type="range"
                        className="studio-fader"
                        min={0}
                        max={1.2}
                        step={0.05}
                        value={project.metronomeVolume}
                        onChange={(e) =>
                          handleUpdateProject({
                            metronomeVolume: parseFloat(e.target.value),
                          })
                        }
                      />
                      <span className="popover-val">
                        {Math.round(project.metronomeVolume * 100)}%
                      </span>
                    </div>
                  </label>
                </div>

                <div className="popover-section">
                  <div className="popover-row">
                    <span>Tempo</span>
                    <div className="tempo-inline">
                      <button
                        type="button"
                        className="tap-btn"
                        onClick={handleTapTempo}
                        title="Pulsa al ritmo deseado para fijar el BPM"
                      >
                        Tap
                      </button>
                      <div className="num-stepper">
                        <button
                          type="button"
                          className="step-btn"
                          onClick={() =>
                            handleUpdateProject({
                              bpm: Math.max(30, Math.round(project.bpm) - 1),
                            })
                          }
                        >
                          −
                        </button>
                        <input
                          type="number"
                          className="stepper-input"
                          min={30}
                          max={240}
                          step={1}
                          value={Math.round(project.bpm)}
                          onChange={(e) =>
                            handleUpdateProject({
                              bpm: parseFloat(e.target.value) || 100,
                            })
                          }
                        />
                        <button
                          type="button"
                          className="step-btn"
                          onClick={() =>
                            handleUpdateProject({
                              bpm: Math.min(240, Math.round(project.bpm) + 1),
                            })
                          }
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>

                  <label className="popover-row">
                    <span>Compás</span>
                    <select
                      className="popover-select"
                      value={`${project.beatsPerBar}/${project.beatUnit}`}
                      onChange={(e) => {
                        const [bpb, bu] = e.target.value.split("/").map(Number);
                        handleUpdateProject({ beatsPerBar: bpb, beatUnit: bu });
                      }}
                    >
                      <option value="2/4">2/4</option>
                      <option value="3/4">3/4</option>
                      <option value="4/4">4/4</option>
                      <option value="6/8">6/8</option>
                      <option value="5/4">5/4</option>
                    </select>
                  </label>
                </div>

                <div className="popover-section">
                  <label className="popover-row">
                    <span>Espera previa</span>
                    <select
                      className="popover-select"
                      value={project.preDelaySecs}
                      onChange={(e) =>
                        handleUpdateProject({
                          preDelaySecs: Number(e.target.value),
                        })
                      }
                    >
                      <option value={0}>0 s</option>
                      <option value={2}>2 s</option>
                      <option value={3}>3 s</option>
                      <option value={5}>5 s</option>
                    </select>
                  </label>

                  <label className="popover-row">
                    <span>Cuenta atrás</span>
                    <select
                      className="popover-select"
                      value={project.countInBars}
                      onChange={(e) =>
                        handleUpdateProject({
                          countInBars: Number(e.target.value),
                        })
                      }
                    >
                      <option value={0}>Desactivada</option>
                      <option value={1}>1 compás</option>
                      <option value={2}>2 compases</option>
                    </select>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: FX + Mic VU & Audio + Shortcuts */}
        <div className="cb-right">
          <div className="popover-anchor" ref={fxAnchorRef}>
            <button
              className={`fx-trigger-btn ${
                project.reverb.enabled || project.denoise.enabled ? "fx-on" : ""
              } ${openPopover === "fx" ? "open" : ""}`}
              onClick={() => {
                if (openPopover === "fx") {
                  setOpenPopover(null);
                } else {
                  closePopovers();
                  setOpenPopover("fx");
                }
              }}
              title="Efectos"
            >
              <Sparkles size={13} />
              <span>FX</span>
              {(project.reverb.enabled || project.denoise.enabled) && (
                <span className="fx-active-dot" />
              )}
            </button>

            {openPopover === "fx" && (
              <div className="popover-panel fx-popover">
                <div className="popover-title">Efectos</div>

                <div className="popover-section">
                  <div className="popover-row">
                    <span className="fx-heading">Reverb</span>
                    <button
                      className={`switch-pill ${project.reverb.enabled ? "on" : ""}`}
                      onClick={() =>
                        handleUpdateProject({
                          reverb: {
                            ...project.reverb,
                            enabled: !project.reverb.enabled,
                          },
                        })
                      }
                    >
                      {project.reverb.enabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <div className="preset-row">
                    {REVERB_PRESETS.map((preset) => {
                      const isMatch =
                        project.reverb.enabled &&
                        Math.abs(project.reverb.roomSize - preset.roomSize) < 0.04 &&
                        Math.abs(project.reverb.mix - preset.mix) < 0.04;
                      return (
                        <button
                          key={preset.id}
                          className={`preset-chip ${isMatch ? "active" : ""}`}
                          onClick={() =>
                            handleUpdateProject({
                              reverb: {
                                enabled: true,
                                mix: preset.mix,
                                roomSize: preset.roomSize,
                                damping: preset.damping,
                              },
                            })
                          }
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  <label className="popover-row">
                    <span>Mezcla</span>
                    <div className="popover-slider-wrap">
                      <input
                        type="range"
                        className="studio-fader"
                        min={0}
                        max={0.65}
                        step={0.01}
                        value={project.reverb.mix}
                        onChange={(e) =>
                          handleUpdateProject({
                            reverb: {
                              ...project.reverb,
                              enabled: true,
                              mix: parseFloat(e.target.value),
                            },
                          })
                        }
                      />
                      <span className="popover-val">
                        {Math.round(project.reverb.mix * 100)}%
                      </span>
                    </div>
                  </label>

                  <label className="popover-row">
                    <span>Tamaño</span>
                    <div className="popover-slider-wrap">
                      <input
                        type="range"
                        className="studio-fader"
                        min={0.15}
                        max={0.92}
                        step={0.01}
                        value={project.reverb.roomSize}
                        onChange={(e) =>
                          handleUpdateProject({
                            reverb: {
                              ...project.reverb,
                              enabled: true,
                              roomSize: parseFloat(e.target.value),
                            },
                          })
                        }
                      />
                      <span className="popover-val">
                        {Math.round(project.reverb.roomSize * 100)}%
                      </span>
                    </div>
                  </label>

                  <label className="popover-row">
                    <span>Calidez</span>
                    <div className="popover-slider-wrap">
                      <input
                        type="range"
                        className="studio-fader"
                        min={0.05}
                        max={0.9}
                        step={0.01}
                        value={project.reverb.damping}
                        onChange={(e) =>
                          handleUpdateProject({
                            reverb: {
                              ...project.reverb,
                              enabled: true,
                              damping: parseFloat(e.target.value),
                            },
                          })
                        }
                      />
                      <span className="popover-val">
                        {Math.round(project.reverb.damping * 100)}%
                      </span>
                    </div>
                  </label>
                </div>

                <div className="popover-section">
                  <div className="popover-row">
                    <span className="fx-heading">
                      Reducción de ruido
                      {processingDenoise && (
                        <span className="fx-busy-tag">Aplicando...</span>
                      )}
                    </span>
                    <button
                      className={`switch-pill ${project.denoise.enabled ? "on" : ""}`}
                      onClick={() => {
                        const nextEnabled = !project.denoise.enabled;
                        setProject((prev) =>
                          prev
                            ? {
                                ...prev,
                                denoise: { ...prev.denoise, enabled: nextEnabled },
                              }
                            : prev
                        );
                        void handleUpdateProject({
                          denoise: { enabled: nextEnabled },
                        });
                      }}
                    >
                      {project.denoise.enabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <label className="popover-row">
                    <span>Intensidad</span>
                    <div className="popover-slider-wrap">
                      <input
                        type="range"
                        className="studio-fader"
                        min={0.1}
                        max={1.0}
                        step={0.05}
                        value={project.denoise.strength}
                        onChange={(e) =>
                          handleDenoiseStrengthChange(parseFloat(e.target.value))
                        }
                      />
                      <span className="popover-val">
                        {Math.round(project.denoise.strength * 100)}%
                      </span>
                    </div>
                  </label>

                  <div className="popover-row">
                    <span>Paso alto 150 Hz</span>
                    <button
                      className={`switch-pill ${
                        project.denoise.highPassEnabled ? "on" : ""
                      }`}
                      onClick={() => {
                        const nextHp = !project.denoise.highPassEnabled;
                        setProject((prev) =>
                          prev
                            ? {
                                ...prev,
                                denoise: {
                                  ...prev.denoise,
                                  highPassEnabled: nextHp,
                                },
                              }
                            : prev
                        );
                        void handleUpdateProject({
                          denoise: { highPassEnabled: nextHp },
                        });
                      }}
                    >
                      {project.denoise.highPassEnabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <div className="noise-profile-row">
                    <span className="popover-hint">
                      {project.denoise.noiseProfile &&
                      project.denoise.noiseProfile.length > 0
                        ? "Perfil de sala activo."
                        : "Perfil automático."}
                    </span>
                    {project.denoise.noiseProfile &&
                      project.denoise.noiseProfile.length > 0 && (
                        <button
                          className="link-reset-btn"
                          onClick={async () => {
                            const updated = await api.clearNoiseProfile();
                            setProject(updated);
                            flashStatus("Perfil restablecido a automático.");
                          }}
                        >
                          Restablecer
                        </button>
                      )}
                  </div>

                  <button
                    className="btn-calibrate-full"
                    disabled={isRecordingSession || capturingNoise}
                    onClick={handleCaptureNoiseProfile}
                  >
                    <Mic size={13} />
                    <span>
                      {capturingNoise
                        ? "Analizando silencio (2 s)..."
                        : "Capturar perfil de ruido (2 s)"}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="popover-anchor" ref={audioAnchorRef}>
            <div className="audio-pill">
              <div
                className="mini-vu"
                onClick={() => api.resetInputClip()}
                title={`Entrada: ${activeInputName}`}
              >
                <Mic size={12} className="mini-vu-icon" />
                <div className="mini-vu-bar">
                  <div
                    className={`mini-vu-fill ${
                      meterPct > 90 ? "hot" : meterPct > 72 ? "warm" : ""
                    }`}
                    style={{ width: `${meterPct}%` }}
                  />
                </div>
                <span
                  className={`mini-clip-dot ${telemetry.inputClip ? "lit" : ""}`}
                />
              </div>

              <button
                className={`audio-config-btn ${
                  openPopover === "audio" ? "open" : ""
                }`}
                onClick={() => {
                  if (openPopover === "audio") {
                    setOpenPopover(null);
                  } else {
                    closePopovers();
                    setOpenPopover("audio");
                  }
                }}
                title="Ajustes de audio"
              >
                <SlidersHorizontal size={13} />
                <span>Audio</span>
              </button>
            </div>

            {openPopover === "audio" && (
              <div className="popover-panel audio-popover">
                <div className="popover-title-row">
                  <span>Audio</span>
                  <button
                    className="icon-btn"
                    onClick={refreshDevices}
                    title="Actualizar dispositivos"
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>

                <div className="popover-section">
                  <label className="popover-stack">
                    <span className="popover-label">
                      <Mic size={12} /> Entrada
                    </span>
                    <select
                      className="popover-select full"
                      value={audioConfig.inputDeviceId ?? ""}
                      onChange={(e) =>
                        handleAudioConfigChange({
                          ...audioConfig,
                          inputDeviceId: e.target.value || null,
                        })
                      }
                      disabled={isRecordingSession}
                    >
                      <option value="">Predeterminada del sistema</option>
                      {devices.inputs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.channels}ch · {Math.round(d.sampleRate / 1000)}kHz)
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="popover-stack">
                    <span className="popover-label">Canal</span>
                    <select
                      className="popover-select full"
                      value={audioConfig.inputChannelMode}
                      onChange={(e) =>
                        handleAudioConfigChange({
                          ...audioConfig,
                          inputChannelMode: e.target.value as InputChannelMode,
                        })
                      }
                      disabled={isRecordingSession}
                    >
                      <option value="monoCh1">Canal 1 (Mono)</option>
                      <option value="monoCh2">Canal 2 (Mono)</option>
                      <option value="stereoMix">Estéreo (suma mono)</option>
                    </select>
                  </label>

                  <div className="popover-row">
                    <span>Captura RAW</span>
                    <button
                      className={`switch-pill ${audioConfig.rawInputMode ? "on" : ""}`}
                      disabled={isRecordingSession}
                      onClick={() =>
                        handleAudioConfigChange({
                          ...audioConfig,
                          rawInputMode: !audioConfig.rawInputMode,
                        })
                      }
                    >
                      {audioConfig.rawInputMode ? "ON" : "OFF"}
                    </button>
                  </div>
                  <div className="popover-hint">
                    Omite el procesado automático de micrófono del sistema.
                  </div>

                  <label className="popover-stack">
                    <span className="popover-label">
                      <Headphones size={12} /> Salida
                    </span>
                    <select
                      className="popover-select full"
                      value={audioConfig.outputDeviceId ?? ""}
                      onChange={(e) =>
                        handleAudioConfigChange({
                          ...audioConfig,
                          outputDeviceId: e.target.value || null,
                        })
                      }
                      disabled={isRecordingSession}
                    >
                      <option value="">Predeterminada del sistema</option>
                      {devices.outputs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({Math.round(d.sampleRate / 1000)}kHz)
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="popover-section">
                  <div className="popover-row">
                    <span>Compensación de latencia</span>
                    <div className="latency-inline">
                      <div className="num-stepper">
                        <button
                          type="button"
                          className="step-btn"
                          onClick={() =>
                            handleUpdateProject({
                              latencyCompensationMs: Math.max(
                                0,
                                Math.round((project.latencyCompensationMs - 1) * 10) / 10
                              ),
                            })
                          }
                        >
                          −
                        </button>
                        <input
                          type="number"
                          className="stepper-input"
                          min={0}
                          max={250}
                          step={0.5}
                          value={project.latencyCompensationMs}
                          onChange={(e) =>
                            handleUpdateProject({
                              latencyCompensationMs: parseFloat(e.target.value) || 0,
                            })
                          }
                        />
                        <button
                          type="button"
                          className="step-btn"
                          onClick={() =>
                            handleUpdateProject({
                              latencyCompensationMs: Math.min(
                                250,
                                Math.round((project.latencyCompensationMs + 1) * 10) / 10
                              ),
                            })
                          }
                        >
                          +
                        </button>
                      </div>
                      <span className="unit-ms">ms</span>
                    </div>
                  </div>
                  <button
                    className="btn-calibrate-full"
                    disabled={isRecordingSession}
                    onClick={() => {
                      setOpenPopover(null);
                      setShowCalibration(true);
                    }}
                  >
                    <Activity size={14} />
                    <span>Calibrar latencia...</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            className="seg-btn standalone-btn"
            onClick={() => setShowShortcuts(true)}
            title="Atajos de teclado (?)"
          >
            <Keyboard size={14} />
          </button>
        </div>
      </header>

      {/* Main Workspace Stage (fixed geometry — floating recording HUD causes zero layout shift!) */}
      <div className="workspace-stage">
        <div className="timeline-header-row">
          <div className="tracks-sidebar-head">
            <span className="sidebar-count">
              {project.tracks.length}{" "}
              {project.tracks.length === 1 ? "pista" : "pistas"}
            </span>
          </div>
          <div className="timeline-ruler-wrap">
            <TimelineRuler
              visibleDuration={visibleDuration}
              playheadSecs={telemetry.playheadSecs}
              bpm={project.bpm}
              beatsPerBar={project.beatsPerBar}
              isRecording={isRecordingSession}
              onSeek={(secs) => api.seek(secs)}
            />
          </div>
        </div>

        <main className="arrangement-area">
          {project.tracks.map((track, idx) => {
            const isRecordingThis =
              isRecordingSession && telemetry.recordingTrackId === track.id;
            const isSavingThis = savingTake?.trackId === track.id;
            return (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                accentColor={TRACK_COLORS[idx % TRACK_COLORS.length]}
                selected={selectedTrackId === track.id}
                isRecordingThis={isRecordingThis}
                isSavingThis={isSavingThis}
                anyRecording={isRecordingSession || Boolean(savingTake)}
                playheadSecs={telemetry.playheadSecs}
                visibleDuration={visibleDuration}
                recordingDurationSecs={
                  isSavingThis
                    ? savingTake.durationSecs
                    : telemetry.recordingDurationSecs
                }
                recordingPeaks={
                  isSavingThis
                    ? savingTake.peaks
                    : isRecordingThis
                    ? telemetry.recordingPeaks
                    : []
                }
                bpm={project.bpm}
                beatsPerBar={project.beatsPerBar}
                onSelect={() => setSelectedTrackId(track.id)}
                onRecordToggle={() => handleStartOrStopRecord(track.id)}
                onUpdate={async (patch) => {
                  try {
                    const updated = await api.updateTrack(track.id, patch);
                    setProject(updated);
                  } catch (e) {
                    flashStatus(`Error actualizando pista: ${e}`);
                  }
                }}
                onDeleteTrack={async () => {
                  try {
                    const updated = await api.deleteTrack(track.id);
                    setProject(updated);
                    if (selectedTrackId === track.id) {
                      setSelectedTrackId(updated.tracks[0]?.id ?? null);
                    }
                  } catch (e) {
                    flashStatus(`Error eliminando pista: ${e}`);
                  }
                }}
                onDeleteTake={async (takeId) => {
                  try {
                    const updated = await api.deleteTake(track.id, takeId);
                    setProject(updated);
                  } catch (e) {
                    flashStatus(`Error borrando toma: ${e}`);
                  }
                }}
                onSeek={(secs) => api.seek(secs)}
              />
            );
          })}

          {/* Natural docked Add Track row right below the tracks */}
          <div className="add-track-row">
            <button
              className="add-track-dock-btn"
              onClick={handleAddTrack}
              disabled={isRecordingSession}
              title="Añadir pista (N)"
            >
              <Plus size={14} />
              <span>Añadir pista</span>
            </button>
            <div className="add-track-spacer" />
          </div>
        </main>

        {/* Non-shifting Floating Recording HUD */}
        {isRecordingSession && (
          <div className={`rec-hud mode-${telemetry.mode}`}>
            <div className="rec-hud-status">
              {telemetry.mode === "preDelay" && (
                <>
                  <span className="rec-hud-tag">PREPÁRATE</span>
                  <span className="rec-hud-val">
                    {Math.ceil(telemetry.preDelayRemainingMs / 1000)} s
                  </span>
                </>
              )}
              {telemetry.mode === "countingIn" && (
                <>
                  <span className="rec-hud-tag">CUENTA ATRÁS</span>
                  <span className="rec-hud-val">
                    {telemetry.beat} / {project.beatsPerBar}
                  </span>
                </>
              )}
              {telemetry.mode === "recording" && (
                <>
                  <span className="rec-hud-dot" />
                  <span className="rec-hud-tag">GRABANDO</span>
                  <span className="rec-hud-val">
                    {telemetry.bar}.{telemetry.beat} ·{" "}
                    {formatTime(telemetry.recordingDurationSecs)}
                  </span>
                </>
              )}
            </div>

            <div className="rec-hud-actions">
              <button
                className="btn-save-take"
                onClick={() => handleStartOrStopRecord()}
              >
                <Square size={11} fill="currentColor" />
                <span>Guardar</span>
              </button>
              <button className="btn-discard-take" onClick={handleDiscardRecord}>
                <Trash2 size={12} />
                <span>Descartar</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <footer className="statusbar">
        <div className="status-left" title={projectDir}>
          {statusMessage ? (
            <span className="status-toast">{statusMessage}</span>
          ) : (
            <span className="status-path">{projectDir}</span>
          )}
        </div>
        <div className="status-shortcuts">
          <span><kbd>Espacio</kbd> Play</span>
          <span><kbd>R</kbd> Grabar</span>
          <span><kbd>Enter</kbd> / <kbd>0</kbd> Inicio</span>
          <span><kbd>K</kbd> Metrónomo</span>
          <span><kbd>M</kbd> Mute</span>
          <span><kbd>S</kbd> Solo</span>
          <button className="shortcuts-link" onClick={() => setShowShortcuts(true)}>
            <kbd>?</kbd> Atajos
          </button>
        </div>
      </footer>

      {showCalibration && (
        <CalibrationModal
          currentLatencyMs={project.latencyCompensationMs}
          onApply={(ms) => handleUpdateProject({ latencyCompensationMs: ms })}
          onClose={() => setShowCalibration(false)}
        />
      )}

      {showExport && (
        <ExportModal project={project} onClose={() => setShowExport(false)} />
      )}

      {showShortcuts && (
        <ShortcutsModal onClose={() => setShowShortcuts(false)} />
      )}
    </div>
  );
}
