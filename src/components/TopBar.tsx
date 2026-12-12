import React, { useEffect, useMemo, useRef } from "react";
import {
  AudioLines,
  ChevronDown,
  Circle,
  Download,
  FolderOpen,
  FolderPlus,
  Keyboard,
  Library,
  Loader2,
  Mic,
  Play,
  SkipBack,
  SlidersHorizontal,
  Sparkles,
  Square,
  Video,
  VideoOff,
} from "lucide-react";
import { api, platformCapabilities, type ProjectSettingsPatch } from "../api";
import type { CameraController } from "../hooks/useCamera";
import type { CollagePreferences } from "../hooks/useUiPreferences";
import type {
  AudioConfig,
  AudioDeviceList,
  Project,
  TelemetrySnapshot,
} from "../types";
import { formatDbfs, formatTime } from "../utils/format";
import { AudioSettingsPopover } from "./AudioSettingsPopover";
import { CameraPopover } from "./CameraPopover";
import { projectHasGlobalFx } from "./fx/fxHelpers";
import { MetronomePopover } from "./MetronomePopover";

export type OpenPopover = "metronome" | "audio" | "camera" | null;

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

interface TopBarProps {
  project: Project;
  projectDir: string;
  audioConfig: AudioConfig;
  devices: AudioDeviceList;
  telemetry: TelemetrySnapshot;
  isRecordingSession: boolean;
  isPlaying: boolean;
  isMetronomePreviewing: boolean;
  savingTake: boolean;
  processingDenoise: boolean;
  isStartingPlayback: boolean;
  openPopover: OpenPopover;
  setOpenPopover: React.Dispatch<React.SetStateAction<OpenPopover>>;
  closePopovers: () => void;
  globalFxOpen: boolean;
  onToggleGlobalFx: () => void;
  onUpdateProject: (patch: ProjectSettingsPatch) => void;
  onNewProject: () => void;
  onOpenProject: () => void;
  onOpenProjects: () => void;
  onOpenExport: () => void;
  onOpenCalibration: () => void;
  onOpenShortcuts: () => void;
  onRewind: () => void;
  onStop: () => void;
  onTogglePlay: () => void;
  onToggleRecord: () => void;
  onTapTempo: () => void;
  onRefreshDevices: () => void;
  onAudioConfigChange: (config: AudioConfig) => void;
  camera: CameraController;
  collage: CollagePreferences;
}

export const TopBar: React.FC<TopBarProps> = ({
  project,
  projectDir,
  audioConfig,
  devices,
  telemetry,
  isRecordingSession,
  isPlaying,
  isMetronomePreviewing,
  savingTake,
  processingDenoise,
  isStartingPlayback,
  openPopover,
  setOpenPopover,
  closePopovers,
  globalFxOpen,
  onToggleGlobalFx,
  onUpdateProject,
  onNewProject,
  onOpenProject,
  onOpenProjects,
  onOpenExport,
  onOpenCalibration,
  onOpenShortcuts,
  onRewind,
  onStop,
  onTogglePlay,
  onToggleRecord,
  onTapTempo,
  onRefreshDevices,
  onAudioConfigChange,
  camera,
  collage,
}) => {
  const metroAnchorRef = useRef<HTMLDivElement | null>(null);
  const audioAnchorRef = useRef<HTMLDivElement | null>(null);
  const cameraAnchorRef = useRef<HTMLDivElement | null>(null);
  const lcdBpmRef = useRef<HTMLDivElement | null>(null);

  const bpmRef = useRef(project.bpm);
  bpmRef.current = project.bpm;
  const onUpdateProjectRef = useRef(onUpdateProject);
  onUpdateProjectRef.current = onUpdateProject;

  // Close open popover when clicking outside its anchor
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
        openPopover === "camera" &&
        cameraAnchorRef.current &&
        !cameraAnchorRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [openPopover, closePopovers, setOpenPopover]);

  // Mouse wheel directly on the LCD BPM readout adjusts tempo smoothly
  useEffect(() => {
    const el = lcdBpmRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 5 : 1;
      const dir = e.deltaY < 0 ? 1 : -1;
      const curBpm = Math.round(bpmRef.current);
      const next = Math.max(30, Math.min(240, curBpm + dir * step));
      if (next !== curBpm) {
        onUpdateProjectRef.current({ bpm: next });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const meterPct = Math.min(
    100,
    Math.round(Math.pow(telemetry.inputPeak, 0.55) * 100)
  );
  const meterRmsPct = Math.min(
    100,
    Math.round(Math.pow(telemetry.inputRms, 0.55) * 100)
  );
  const beatDots = useMemo(
    () => Array.from({ length: project.beatsPerBar }, (_, i) => i + 1),
    [project.beatsPerBar]
  );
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

  const globalFxOn = projectHasGlobalFx(project);
  const topFxClass = project.fxBypass
    ? "fx-off"
    : globalFxOn
    ? "fx-global-on"
    : "";

  const handleToggleMetronomePreview = () => {
    if (isMetronomePreviewing) {
      void api.metronomePreviewStop();
    } else {
      void api.metronomePreviewStart();
    }
  };

  return (
    <header className="control-bar">
      <div className="cb-left">
        <AudioLines className="project-mark" size={25} aria-hidden="true" />
        <div className="cb-project-group">
          <input
            className="project-title-input"
            data-testid="project-name-input"
            value={project.name}
            onChange={(e) => onUpdateProject({ name: e.target.value })}
            aria-label="Nombre del proyecto"
            title={projectDir}
          />
        </div>

        <div className="segmented-group">
          <button
            className="seg-btn"
            data-testid="btn-projects"
            onClick={() => {
              closePopovers();
              onOpenProjects();
            }}
            disabled={isRecordingSession || savingTake}
            aria-label="Proyectos"
            title="Proyectos guardados"
          >
            <Library size={14} />
          </button>
          {platformCapabilities.canPickDirectories && (
            <>
              <button
                className="seg-btn"
                data-testid="btn-new-project"
                onClick={onNewProject}
                disabled={isRecordingSession || savingTake}
                aria-label="Nuevo proyecto"
                title="Nuevo proyecto"
              >
                <FolderPlus size={14} />
              </button>
              <button
                className="seg-btn"
                data-testid="btn-open-project"
                onClick={onOpenProject}
                disabled={isRecordingSession || savingTake}
                aria-label="Abrir proyecto"
                title="Abrir proyecto"
              >
                <FolderOpen size={14} />
              </button>
            </>
          )}
          <button
            className="seg-btn"
            data-testid="btn-export"
            onClick={() => {
              closePopovers();
              onOpenExport();
            }}
            disabled={isRecordingSession || savingTake}
            aria-label="Exportar audio o vídeo"
            title="Exportar audio o vídeo"
          >
            <Download size={14} />
          </button>
        </div>
      </div>

      {/* Center: Transport + Studio LCD + Metronome */}
      <div className="cb-center">
        <div className="segmented-group transport-group" role="group" aria-label="Transporte">
          <button
            className="seg-btn"
            data-testid="transport-rewind"
            onClick={onRewind}
            disabled={isRecordingSession || savingTake}
            aria-label="Volver al inicio"
            title="Volver al inicio (Enter / 0)"
          >
            <SkipBack size={17} />
          </button>
          <button
            className="seg-btn"
            data-testid="transport-stop"
            onClick={onStop}
            aria-label="Parar"
            title="Parar"
          >
            <Square size={15} fill="currentColor" />
          </button>
          <button
            className={`seg-btn play-seg ${isPlaying ? "active" : ""}`}
            data-testid="transport-play"
            onClick={onTogglePlay}
            disabled={isStartingPlayback || savingTake}
            aria-busy={isStartingPlayback}
            aria-label="Reproducir"
            aria-pressed={isPlaying}
            title={isStartingPlayback ? "Iniciando reproducción…" : "Reproducir / Parar (Espacio)"}
          >
            {isStartingPlayback ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <Play size={17} fill="currentColor" />
            )}
          </button>
          <button
            className={`seg-btn rec-seg ${isRecordingSession ? "active" : ""}`}
            data-testid="transport-record"
            onClick={onToggleRecord}
            disabled={savingTake}
            aria-label="Grabar"
            aria-pressed={isRecordingSession}
            title="Grabar (R)"
          >
            <Circle size={16} fill="currentColor" />
          </button>
        </div>

        <div
          className={`studio-lcd ${isRecordingSession ? "lcd-rec" : ""} ${
            isMetronomePreviewing ? "lcd-preview" : ""
          }`}
          data-testid="studio-lcd"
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
            <div className="lcd-val-bar" data-testid="lcd-bar-beat">
              <span>
                {telemetry.bar < 0
                  ? `-${Math.abs(telemetry.bar)}`
                  : String(telemetry.bar).padStart(2, "0")}
              </span>
              <span className="lcd-dot">.</span>
              <span className="lcd-beat">{telemetry.beat}</span>
            </div>
            <div className="lcd-sub" data-testid="lcd-time">
              {formatTime(telemetry.playheadSecs)}
            </div>
          </div>

          <div className="lcd-divider" />

          <div
            className="lcd-col lcd-meta lcd-bpm-wheel"
            ref={lcdBpmRef}
            title="Tempo (usa la rueda del ratón para subir/bajar BPM)"
          >
            <div className="lcd-val-small" data-testid="lcd-bpm">
              {Math.round(project.bpm)}
            </div>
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
              data-testid="metronome-toggle"
              onClick={() =>
                onUpdateProject({
                  metronomeEnabled: !project.metronomeEnabled,
                })
              }
              aria-label="Metrónomo"
              aria-pressed={project.metronomeEnabled}
              title="Metrónomo (K)"
            >
              <MetronomeIcon size={15} />
            </button>
            <button
              className={`seg-btn metro-caret ${
                openPopover === "metronome" ? "open" : ""
              }`}
              data-testid="metronome-menu-btn"
              onClick={() => {
                if (openPopover === "metronome") {
                  closePopovers();
                } else {
                  setOpenPopover("metronome");
                }
              }}
              aria-label="Ajustes de metrónomo y tempo"
              aria-expanded={openPopover === "metronome"}
              title="Ajustes de metrónomo y tempo"
            >
              <ChevronDown size={13} />
            </button>
          </div>

          {openPopover === "metronome" && (
            <MetronomePopover
              project={project}
              isRecordingSession={isRecordingSession}
              isMetronomePreviewing={isMetronomePreviewing}
              onUpdateProject={onUpdateProject}
              onToggleMetronomePreview={handleToggleMetronomePreview}
              onTapTempo={onTapTempo}
            />
          )}
        </div>
      </div>

      {/* Right: Camera + Global FX Toggle + Mic VU & Audio + Shortcuts */}
      <div className="cb-right">
        <div className="popover-anchor" ref={cameraAnchorRef}>
          <div className="segmented-group camera-split">
            <button
              type="button"
              className={`seg-btn camera-seg ${camera.enabled ? "active" : ""} ${
                camera.enabled && isRecordingSession ? "recording" : ""
              }`}
              data-testid="camera-toggle-btn"
              disabled={isRecordingSession || savingTake}
              onClick={() => void camera.toggleEnabled()}
              aria-label="Cámara de vídeo"
              aria-pressed={camera.enabled}
              title={
                camera.enabled
                  ? "Cámara activada (clic para desactivar)"
                  : "Activar cámara de vídeo"
              }
            >
              {camera.enabled ? <Video size={14} /> : <VideoOff size={14} />}
            </button>
            <button
              type="button"
              className={`seg-btn metro-caret ${
                openPopover === "camera" ? "open" : ""
              }`}
              data-testid="camera-menu-btn"
              onClick={() => {
                if (openPopover === "camera") {
                  setOpenPopover(null);
                } else {
                  closePopovers();
                  setOpenPopover("camera");
                }
              }}
              aria-label="Ajustes de cámara"
              aria-expanded={openPopover === "camera"}
              title="Ajustes de cámara"
            >
              <ChevronDown size={13} />
            </button>
          </div>

          {openPopover === "camera" && (
            <CameraPopover
              camera={camera}
              collage={collage}
              trackCount={project.tracks.length}
              isRecordingSession={isRecordingSession}
            />
          )}
        </div>

        <button
          className={`fx-trigger-btn ${topFxClass} ${globalFxOpen ? "open" : ""}`}
          data-testid="global-fx-btn"
          aria-label="FX globales"
          aria-pressed={globalFxOpen}
          onClick={onToggleGlobalFx}
          title={
            project.fxBypass
              ? "FX globales desactivados · Clic para abrir (E)"
              : globalFxOn
              ? "FX globales activos · Clic para abrir (E)"
              : "FX globales (E)"
          }
        >
          {processingDenoise ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Sparkles size={13} />
          )}
          <span>FX</span>
        </button>

        <div className="popover-anchor" ref={audioAnchorRef}>
          <div className="audio-pill">
            <button
              aria-label="Reiniciar indicador de saturación de entrada"
              className="mini-vu"
              onClick={() => void api.resetInputClip()}
              title={`Entrada: ${activeInputName} · Pico ${formatDbfs(
                telemetry.inputPeak
              )} · RMS ${formatDbfs(telemetry.inputRms)}${
                telemetry.inputClipCount > 0
                  ? ` · ${telemetry.inputClipCount} picos saturados (clic para reiniciar)`
                  : telemetry.inputClip
                  ? " · Saturación (clic para reiniciar)"
                  : ""
              }`}
            >
              <Mic size={12} className="mini-vu-icon" />
              <span className="mini-vu-bar">
                <span
                  className="mini-vu-rms"
                  style={{ width: `${meterRmsPct}%` }}
                />
                <span
                  className={`mini-vu-fill ${
                    meterPct > 90 ? "hot" : meterPct > 72 ? "warm" : ""
                  }`}
                  style={{ width: `${meterPct}%` }}
                />
              </span>
              <span
                className={`mini-clip-dot ${telemetry.inputClip ? "lit" : ""}`}
              />
            </button>

            <button
              className={`audio-config-btn ${openPopover === "audio" ? "open" : ""}`}
              data-testid="audio-config-btn"
              aria-label="Ajustes de audio"
              aria-expanded={openPopover === "audio"}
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
            <AudioSettingsPopover
              audioConfig={audioConfig}
              devices={devices}
              latencyCompensationMs={project.latencyCompensationMs}
              inputPeak={telemetry.inputPeak}
              inputRms={telemetry.inputRms}
              rawActive={telemetry.rawActive}
              inputActive={telemetry.inputActive}
              stopped={telemetry.mode === "stopped"}
              inputClip={telemetry.inputClip}
              inputClipCount={telemetry.inputClipCount}
              isRecordingSession={isRecordingSession}
              onRefreshDevices={onRefreshDevices}
              onAudioConfigChange={onAudioConfigChange}
              onUpdateProject={onUpdateProject}
              onResetInputClip={() => void api.resetInputClip()}
              onOpenCalibration={() => {
                setOpenPopover(null);
                onOpenCalibration();
              }}
            />
          )}
        </div>

        {platformCapabilities.hasKeyboardShortcuts && (
          <button
            className="seg-btn standalone-btn"
            data-testid="shortcuts-btn"
            aria-label="Atajos de teclado"
            onClick={onOpenShortcuts}
            title="Atajos de teclado (?)"
          >
            <Keyboard size={14} />
          </button>
        )}
      </div>
    </header>
  );
};
