import React, { useEffect, useRef, useState } from "react";
import {
  GripHorizontal,
  Loader2,
  Mic,
  PanelRight,
  PictureInPicture2,
  Power,
  RotateCcw,
  X,
} from "lucide-react";
import type { DenoisePatch, ProjectSettingsPatch, TrackFxPatch } from "../../api";
import type {
  CompressorSettings,
  DenoiseSettings,
  EqSettings,
  Project,
  TelemetrySnapshot,
  Track,
} from "../../types";
import { EqCurveSvg } from "./EqCurveSvg";
import { FxModuleCard } from "./FxModuleCard";
import { NoiseSpectrumCanvas } from "./NoiseSpectrumCanvas";
import { ReverbDecaySvg } from "./ReverbDecaySvg";

export type FxScope = "global" | "track";
export type FxPanelMode = "floating" | "docked";
export type TrackFxState = "off" | "global" | "custom";

export interface FxFloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FxInspectorProps {
  project: Project;
  selectedTrack: Track | null;
  selectedTrackColor: string;
  scope: FxScope;
  onScopeChange: (scope: FxScope) => void;
  mode: FxPanelMode;
  onModeChange: (mode: FxPanelMode) => void;
  dockWidth: number;
  onDockWidthChange: (width: number) => void;
  floatRect: FxFloatRect;
  onFloatRectChange: (rect: FxFloatRect) => void;
  uiScale: number;
  focusPulseKey: number;
  telemetry: TelemetrySnapshot;
  isRecordingSession: boolean;
  processingDenoise: boolean;
  onUpdateProject: (patch: ProjectSettingsPatch) => void;
  onDenoiseStrengthChange: (strength: number, trackId?: string | null) => void;
  onUpdateTrackFx: (trackId: string, fx: TrackFxPatch) => void;
  onCaptureNoiseProfile: (trackId?: string | null) => Promise<void>;
  onCancelNoiseCapture: () => void;
  onClearNoiseProfile: (trackId?: string | null) => Promise<void>;
  onClose: () => void;
}

const REVERB_PRESETS = [
  { id: "studio", label: "Estudio", mix: 0.16, roomSize: 0.38, damping: 0.65 },
  { id: "chamber", label: "Cámara", mix: 0.24, roomSize: 0.58, damping: 0.55 },
  { id: "hall", label: "Auditorio", mix: 0.34, roomSize: 0.78, damping: 0.44 },
];

const EQ_PRESETS = [
  { id: "flat", label: "Plano", lowDb: 0, midDb: 0, highDb: 0 },
  { id: "warm", label: "Cálido", lowDb: 1.5, midDb: -1.5, highDb: 1.0 },
  { id: "softbow", label: "Suave", lowDb: 1.0, midDb: -2.5, highDb: -1.0 },
  { id: "bright", label: "Brillo", lowDb: 0.0, midDb: 1.0, highDb: 2.5 },
  { id: "piano", label: "Piano", lowDb: 1.0, midDb: 0.0, highDb: 1.5 },
];

const COMP_PRESETS = [
  { id: "light", label: "Suave", amount: 0.25, makeupDb: 0.0 },
  { id: "balanced", label: "Equilibrado", amount: 0.48, makeupDb: 0.5 },
  { id: "present", label: "Presente", amount: 0.72, makeupDb: 1.0 },
];

export function trackHasCustomFx(track: Track): boolean {
  return (
    track.fx.eq.enabled ||
    track.fx.compressor.enabled ||
    track.fx.denoiseOverride !== null ||
    Math.abs(track.fx.reverbSend - 1.0) > 0.04
  );
}

export function projectHasGlobalFx(project: Project): boolean {
  return (
    project.reverb.enabled ||
    project.denoise.enabled ||
    project.masterEq.enabled ||
    project.masterCompressor.enabled
  );
}

export function getTrackFxState(track: Track): TrackFxState {
  if (track.fx.bypass) return "off";
  if (trackHasCustomFx(track)) return "custom";
  return "global";
}

export function describeTrackFx(track: Track, project: Project): string {
  if (project.fxBypass) {
    return "Todos los efectos están desactivados temporalmente (audio original). Clic para abrir Efectos.";
  }
  if (track.fx.bypass) {
    return "Sin efectos en esta pista (suena original). Clic para configurar.";
  }
  if (trackHasCustomFx(track)) {
    const parts: string[] = [];
    if (track.fx.eq.enabled) parts.push("EQ");
    if (track.fx.compressor.enabled) parts.push("Compresor");
    if (Math.abs(track.fx.reverbSend - 1.0) > 0.04) {
      parts.push(`Sala ${Math.round(track.fx.reverbSend * 100)}%`);
    }
    if (track.fx.denoiseOverride) {
      parts.push(track.fx.denoiseOverride.enabled ? "Ruido propio" : "Sin ruido");
    }
    return `Efectos propios (${parts.join(" · ")}) · Clic para editar`;
  }
  const globals: string[] = [];
  if (project.reverb.enabled) globals.push("Reverb");
  if (project.denoise.enabled) globals.push("Ruido");
  if (project.masterEq.enabled) globals.push("EQ");
  if (project.masterCompressor.enabled) globals.push("Compresor");
  if (globals.length > 0) {
    return `Usando efectos globales (${globals.join(" · ")}) · Clic para personalizar`;
  }
  return "Usando mezcla global (ningún efecto activo) · Clic para abrir Efectos";
}

function formatSignedDb(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} dB`;
}

export const FxInspector: React.FC<FxInspectorProps> = ({
  project,
  selectedTrack,
  selectedTrackColor,
  scope,
  onScopeChange,
  mode,
  onModeChange,
  dockWidth,
  onDockWidthChange,
  floatRect,
  onFloatRectChange,
  uiScale,
  focusPulseKey,
  telemetry,
  isRecordingSession,
  processingDenoise,
  onUpdateProject,
  onDenoiseStrengthChange,
  onUpdateTrackFx,
  onCaptureNoiseProfile,
  onCancelNoiseCapture,
  onClearNoiseProfile,
  onClose,
}) => {
  const [capturingTarget, setCapturingTarget] = useState<"global" | string | null>(null);
  const [captureProgress, setCaptureProgress] = useState(0);
  const [pulsing, setPulsing] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (focusPulseKey <= 0) return;
    setPulsing(true);
    const id = window.setTimeout(() => setPulsing(false), 720);
    return () => window.clearTimeout(id);
  }, [focusPulseKey]);

  const triggerCapture = async (trackId: string | null) => {
    if (isRecordingSession || capturingTarget !== null) return;
    setCapturingTarget(trackId ?? "global");
    setCaptureProgress(0);
    const start = performance.now();
    timerRef.current = window.setInterval(() => {
      const elapsed = (performance.now() - start) / 2000;
      setCaptureProgress(Math.min(0.98, elapsed));
    }, 45);
    try {
      await onCaptureNoiseProfile(trackId);
      setCaptureProgress(1);
    } finally {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setCapturingTarget(null);
      setCaptureProgress(0);
    }
  };

  // Drag handle for docked panel width (left edge)
  const handleDockResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = dockWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = (startX - ev.clientX) / uiScale;
      const maxW = Math.min(580, Math.floor((window.innerWidth / uiScale) * 0.52));
      onDockWidthChange(Math.round(Math.max(280, Math.min(maxW, startW + dx))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Drag title bar in floating mode
  const handleFloatDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "floating") return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = { ...floatRect };
    const onMove = (ev: PointerEvent) => {
      const vw = window.innerWidth / uiScale;
      const vh = window.innerHeight / uiScale;
      const dx = (ev.clientX - startX) / uiScale;
      const dy = (ev.clientY - startY) / uiScale;
      const nx = Math.max(8, Math.min(vw - 120, origin.x + dx));
      const ny = Math.max(58, Math.min(vh - 70, origin.y + dy));
      onFloatRectChange({ ...origin, x: Math.round(nx), y: Math.round(ny) });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "grabbing";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Resize handle (corner or right/bottom edges) in floating mode
  const handleFloatResizeStart = (
    e: React.PointerEvent<HTMLDivElement>,
    axes: "both" | "x" | "y"
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = { ...floatRect };
    const onMove = (ev: PointerEvent) => {
      const vw = window.innerWidth / uiScale;
      const vh = window.innerHeight / uiScale;
      const dx = (ev.clientX - startX) / uiScale;
      const dy = (ev.clientY - startY) / uiScale;
      const nextW =
        axes === "y"
          ? origin.width
          : Math.round(
              Math.max(308, Math.min(Math.min(760, vw - origin.x - 10), origin.width + dx))
            );
      const nextH =
        axes === "x"
          ? origin.height
          : Math.round(
              Math.max(340, Math.min(vh - origin.y - 32, origin.height + dy))
            );
      onFloatRectChange({ ...origin, width: nextW, height: nextH });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor =
      axes === "both" ? "nwse-resize" : axes === "x" ? "ew-resize" : "ns-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Helper that also auto-reactivates track FX if the user edits a control while track was in "Sin FX"
  const editTrackFx = (trackId: string, patch: TrackFxPatch) => {
    onUpdateTrackFx(trackId, { bypass: false, ...patch });
  };

  const renderEqBody = (
    eq: EqSettings,
    onChange: (next: EqSettings) => void,
    accent: string
  ) => (
    <>
      <EqCurveSvg eq={eq} accentColor={accent} />

      <div className="preset-row five-col">
        {EQ_PRESETS.map((p) => {
          const isMatch =
            eq.enabled &&
            Math.abs(eq.lowDb - p.lowDb) < 0.2 &&
            Math.abs(eq.midDb - p.midDb) < 0.2 &&
            Math.abs(eq.highDb - p.highDb) < 0.2;
          return (
            <button
              key={p.id}
              className={`preset-chip ${isMatch ? "active" : ""}`}
              onClick={() =>
                onChange({
                  enabled: p.id !== "flat" ? true : eq.enabled,
                  lowDb: p.lowDb,
                  midDb: p.midDb,
                  highDb: p.highDb,
                })
              }
            >
              {p.label}
            </button>
          );
        })}
      </div>

      <label className="fx-slider-row">
        <span>Cuerpo</span>
        <input
          type="range"
          className="studio-fader"
          min={-6}
          max={6}
          step={0.5}
          value={eq.lowDb}
          onDoubleClick={() => onChange({ ...eq, lowDb: 0 })}
          onChange={(e) =>
            onChange({ ...eq, enabled: true, lowDb: parseFloat(e.target.value) })
          }
        />
        <span className="fx-val">{formatSignedDb(eq.lowDb)}</span>
      </label>

      <label className="fx-slider-row">
        <span>Presencia</span>
        <input
          type="range"
          className="studio-fader"
          min={-6}
          max={6}
          step={0.5}
          value={eq.midDb}
          onDoubleClick={() => onChange({ ...eq, midDb: 0 })}
          onChange={(e) =>
            onChange({ ...eq, enabled: true, midDb: parseFloat(e.target.value) })
          }
        />
        <span className="fx-val">{formatSignedDb(eq.midDb)}</span>
      </label>

      <label className="fx-slider-row">
        <span>Brillo</span>
        <input
          type="range"
          className="studio-fader"
          min={-6}
          max={6}
          step={0.5}
          value={eq.highDb}
          onDoubleClick={() => onChange({ ...eq, highDb: 0 })}
          onChange={(e) =>
            onChange({ ...eq, enabled: true, highDb: parseFloat(e.target.value) })
          }
        />
        <span className="fx-val">{formatSignedDb(eq.highDb)}</span>
      </label>
    </>
  );

  const renderCompressorBody = (
    comp: CompressorSettings,
    grDb: number,
    onChange: (next: CompressorSettings) => void
  ) => {
    const grPct = Math.min(100, (grDb / 12) * 100);
    return (
      <>
        <div className="gr-meter-row" title="Reducción de volumen en tiempo real">
          <span className="gr-label">RED</span>
          <div className="gr-track">
            <div className="gr-fill" style={{ width: `${grPct}%` }} />
          </div>
          <span className="gr-val">
            {grDb > 0.1 ? `−${grDb.toFixed(1)} dB` : "0.0 dB"}
          </span>
        </div>

        <div className="preset-row">
          {COMP_PRESETS.map((p) => {
            const isMatch =
              comp.enabled && Math.abs(comp.amount - p.amount) < 0.05;
            return (
              <button
                key={p.id}
                className={`preset-chip ${isMatch ? "active" : ""}`}
                onClick={() =>
                  onChange({
                    enabled: true,
                    amount: p.amount,
                    makeupDb: p.makeupDb,
                  })
                }
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <label className="fx-slider-row">
          <span>Cantidad</span>
          <input
            type="range"
            className="studio-fader"
            min={0.05}
            max={1.0}
            step={0.05}
            value={comp.amount}
            onChange={(e) =>
              onChange({
                ...comp,
                enabled: true,
                amount: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{Math.round(comp.amount * 100)}%</span>
        </label>

        <label className="fx-slider-row">
          <span>Salida</span>
          <input
            type="range"
            className="studio-fader"
            min={-3}
            max={6}
            step={0.5}
            value={comp.makeupDb}
            onDoubleClick={() => onChange({ ...comp, makeupDb: 0 })}
            onChange={(e) =>
              onChange({
                ...comp,
                enabled: true,
                makeupDb: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{formatSignedDb(comp.makeupDb)}</span>
        </label>
      </>
    );
  };

  const renderDenoiseBody = (
    denoise: DenoiseSettings,
    trackId: string | null,
    onPatch: (patch: DenoisePatch) => void
  ) => {
    const isCapturingThis = capturingTarget === (trackId ?? "global");
    const hasProfile = Boolean(
      denoise.profileMeta && denoise.profileMeta.spectrumBands.length > 0
    );
    return (
      <>
        <NoiseSpectrumCanvas
          denoise={denoise}
          capturing={isCapturingThis}
          captureProgress={captureProgress}
          processing={processingDenoise}
        />

        <label className="fx-slider-row">
          <span>Intensidad</span>
          <input
            type="range"
            className="studio-fader"
            min={0.1}
            max={1.0}
            step={0.05}
            value={denoise.strength}
            onChange={(e) =>
              onDenoiseStrengthChange(parseFloat(e.target.value), trackId)
            }
          />
          <span className="fx-val">{Math.round(denoise.strength * 100)}%</span>
        </label>

        <div className="popover-row">
          <span>Filtro graves 150 Hz</span>
          <button
            className={`switch-pill ${denoise.highPassEnabled ? "on" : ""}`}
            onClick={() => onPatch({ highPassEnabled: !denoise.highPassEnabled })}
          >
            {denoise.highPassEnabled ? "ON" : "OFF"}
          </button>
        </div>

        <div className="noise-actions-row">
          {isCapturingThis ? (
            <>
              <div className="noise-capturing-pill">
                <Loader2 size={13} className="spin" />
                <span>
                  Escuchando silencio... {(captureProgress * 2).toFixed(1)} s
                </span>
              </div>
              <button
                className="btn-cancel-capture"
                onClick={onCancelNoiseCapture}
                title="Cancelar captura de ruido"
              >
                <X size={13} />
                <span>Cancelar</span>
              </button>
            </>
          ) : (
            <>
              <button
                className="btn-calibrate-full"
                disabled={isRecordingSession || capturingTarget !== null}
                onClick={() => void triggerCapture(trackId)}
              >
                <Mic size={13} />
                <span>
                  {hasProfile
                    ? "Recapturar perfil (2 s)"
                    : "Capturar perfil (2 s)"}
                </span>
              </button>
              {hasProfile && (
                <button
                  className="btn-clear-profile"
                  disabled={capturingTarget !== null}
                  onClick={() => void onClearNoiseProfile(trackId)}
                  title="Volver al perfil automático"
                >
                  Auto
                </button>
              )}
            </>
          )}
        </div>
      </>
    );
  };

  const outPctL = Math.min(100, Math.round(Math.pow(telemetry.outputPeakL, 0.55) * 100));
  const outPctR = Math.min(100, Math.round(Math.pow(telemetry.outputPeakR, 0.55) * 100));

  const effectiveScope: FxScope =
    scope === "track" && selectedTrack ? "track" : "global";

  const trackState: TrackFxState = selectedTrack
    ? getTrackFxState(selectedTrack)
    : "global";
  const trackCustom = selectedTrack ? trackHasCustomFx(selectedTrack) : false;

  const panelStyle: React.CSSProperties =
    mode === "floating"
      ? {
          left: floatRect.x,
          top: floatRect.y,
          width: floatRect.width,
          height: floatRect.height,
        }
      : {
          width: dockWidth,
        };

  return (
    <aside
      className={`fx-inspector ${mode} ${pulsing ? "fx-pulse" : ""}`}
      style={panelStyle}
    >
      {/* Left edge vertical splitter when docked */}
      {mode === "docked" && (
        <div
          className="fx-dock-resizer"
          onPointerDown={handleDockResizeStart}
          title="Arrastra para redimensionar el panel de efectos"
        />
      )}

      {/* Inspector Header (also drag handle when floating) */}
      <div
        className={`fx-inspector-header ${mode === "floating" ? "draggable" : ""}`}
        onPointerDown={handleFloatDragStart}
      >
        <div className="fx-title-wrap">
          {mode === "floating" && (
            <GripHorizontal size={13} className="fx-drag-grip" />
          )}
          <span className="fx-inspector-title">Efectos</span>
          {processingDenoise && (
            <span className="fx-header-busy" title="Aplicando reducción de ruido">
              <Loader2 size={11} className="spin" />
            </span>
          )}
        </div>

        <div className="fx-header-actions">
          <button
            className={`original-toggle-btn ${project.fxBypass ? "active" : ""}`}
            onClick={() => onUpdateProject({ fxBypass: !project.fxBypass })}
            title={
              project.fxBypass
                ? "Pulsa para volver a escuchar con efectos (B)"
                : "Escuchar el audio original sin ningún efecto para comparar (B)"
            }
          >
            {project.fxBypass ? "Audio original" : "Sin efectos"}
          </button>

          <button
            className="icon-btn"
            onClick={() => onModeChange(mode === "floating" ? "docked" : "floating")}
            title={
              mode === "floating"
                ? "Anclar al lateral derecho"
                : "Abrir como ventana flotante"
            }
          >
            {mode === "floating" ? (
              <PanelRight size={14} />
            ) : (
              <PictureInPicture2 size={14} />
            )}
          </button>

          <button className="icon-btn" onClick={onClose} title="Cerrar (E)">
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Scope Switcher: Global Mix vs Selected Track */}
      <div className="fx-scope-bar">
        <button
          className={`fx-scope-tab ${effectiveScope === "global" ? "active" : ""}`}
          onClick={() => onScopeChange("global")}
        >
          Mezcla global
        </button>
        <button
          className={`fx-scope-tab ${effectiveScope === "track" ? "active" : ""}`}
          disabled={!selectedTrack}
          onClick={() => onScopeChange("track")}
        >
          {selectedTrack ? (
            <>
              <span
                className="scope-track-dot"
                style={{ backgroundColor: selectedTrackColor }}
              />
              <span className="scope-track-name">{selectedTrack.name}</span>
            </>
          ) : (
            <span>Pista</span>
          )}
        </button>
      </div>

      {project.fxBypass && (
        <div className="fx-bypass-banner">
          <span>Escuchando audio original (efectos desactivados).</span>
          <button
            className="banner-restore-btn"
            onClick={() => onUpdateProject({ fxBypass: false })}
          >
            Reactivar
          </button>
        </div>
      )}

      {/* Modular Rack Body (responsive 1-col or 2-col when widened!) */}
      <div className="fx-rack-scroll">
        {effectiveScope === "global" ? (
          <div className="fx-cards-grid">
            {/* 1. Global Room Reverb */}
            <FxModuleCard
              title="Reverb de sala"
              enabled={project.reverb.enabled}
              bypassed={project.fxBypass}
              onToggleEnabled={() =>
                onUpdateProject({
                  reverb: { ...project.reverb, enabled: !project.reverb.enabled },
                })
              }
            >
              <ReverbDecaySvg reverb={project.reverb} />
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
                        onUpdateProject({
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

              <label className="fx-slider-row">
                <span>Mezcla</span>
                <input
                  type="range"
                  className="studio-fader"
                  min={0}
                  max={0.65}
                  step={0.01}
                  value={project.reverb.mix}
                  onChange={(e) =>
                    onUpdateProject({
                      reverb: {
                        ...project.reverb,
                        enabled: true,
                        mix: parseFloat(e.target.value),
                      },
                    })
                  }
                />
                <span className="fx-val">
                  {Math.round(project.reverb.mix * 100)}%
                </span>
              </label>

              <label className="fx-slider-row">
                <span>Tamaño</span>
                <input
                  type="range"
                  className="studio-fader"
                  min={0.15}
                  max={0.92}
                  step={0.01}
                  value={project.reverb.roomSize}
                  onChange={(e) =>
                    onUpdateProject({
                      reverb: {
                        ...project.reverb,
                        enabled: true,
                        roomSize: parseFloat(e.target.value),
                      },
                    })
                  }
                />
                <span className="fx-val">
                  {Math.round(project.reverb.roomSize * 100)}%
                </span>
              </label>

              <label className="fx-slider-row">
                <span>Calidez</span>
                <input
                  type="range"
                  className="studio-fader"
                  min={0.05}
                  max={0.9}
                  step={0.01}
                  value={project.reverb.damping}
                  onChange={(e) =>
                    onUpdateProject({
                      reverb: {
                        ...project.reverb,
                        enabled: true,
                        damping: parseFloat(e.target.value),
                      },
                    })
                  }
                />
                <span className="fx-val">
                  {Math.round(project.reverb.damping * 100)}%
                </span>
              </label>
            </FxModuleCard>

            {/* 2. Global Noise Reduction */}
            <FxModuleCard
              title="Reducción de ruido"
              enabled={project.denoise.enabled}
              bypassed={project.fxBypass}
              loading={processingDenoise}
              onToggleEnabled={() =>
                onUpdateProject({
                  denoise: { enabled: !project.denoise.enabled },
                })
              }
            >
              {renderDenoiseBody(project.denoise, null, (patch) =>
                onUpdateProject({ denoise: patch })
              )}
            </FxModuleCard>

            {/* 3. Master EQ */}
            <FxModuleCard
              title="Ecualizador"
              enabled={project.masterEq.enabled}
              bypassed={project.fxBypass}
              defaultOpen={project.masterEq.enabled}
              onToggleEnabled={() =>
                onUpdateProject({
                  masterEq: {
                    ...project.masterEq,
                    enabled: !project.masterEq.enabled,
                  },
                })
              }
            >
              {renderEqBody(
                project.masterEq,
                (masterEq) => onUpdateProject({ masterEq }),
                "#38bdf8"
              )}
            </FxModuleCard>

            {/* 4. Master Compressor */}
            <FxModuleCard
              title="Compresor"
              enabled={project.masterCompressor.enabled}
              bypassed={project.fxBypass}
              defaultOpen={project.masterCompressor.enabled}
              onToggleEnabled={() =>
                onUpdateProject({
                  masterCompressor: {
                    ...project.masterCompressor,
                    enabled: !project.masterCompressor.enabled,
                  },
                })
              }
            >
              {renderCompressorBody(
                project.masterCompressor,
                telemetry.masterGrDb,
                (masterCompressor) => onUpdateProject({ masterCompressor })
              )}
            </FxModuleCard>
          </div>
        ) : (
          selectedTrack && (
            <>
              {/* Track Context Banner with clear 3-state status + controls */}
              <div
                className={`fx-track-banner ${pulsing ? "banner-pulse" : ""}`}
                style={{ borderLeftColor: selectedTrackColor }}
              >
                <div className="fx-track-banner-top">
                  <div className="fx-track-banner-title">
                    <strong>{selectedTrack.name}</strong>
                    <span className={`fx-state-tag state-${trackState}`}>
                      {trackState === "off"
                        ? "Sin FX"
                        : trackState === "custom"
                        ? "Propios"
                        : "Global"}
                    </span>
                  </div>

                  <div className="fx-track-banner-actions">
                    <button
                      className={`fx-track-power-pill ${
                        !selectedTrack.fx.bypass ? "on" : "off"
                      }`}
                      onClick={() =>
                        onUpdateTrackFx(selectedTrack.id, {
                          bypass: !selectedTrack.fx.bypass,
                        })
                      }
                      title={
                        selectedTrack.fx.bypass
                          ? "Reactivar efectos en esta pista"
                          : "Desactivar todos los efectos en esta pista (suena original)"
                      }
                    >
                      <Power size={11} />
                      <span>{selectedTrack.fx.bypass ? "Sin FX" : "Activos"}</span>
                    </button>

                    {trackCustom && (
                      <button
                        className="fx-reset-track-btn"
                        onClick={() =>
                          onUpdateTrackFx(selectedTrack.id, { resetAll: true })
                        }
                        title="Quitar ajustes propios y volver a usar la mezcla global"
                      >
                        <RotateCcw size={11} />
                        <span>Usar global</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="fx-track-banner-sub">
                  {selectedTrack.fx.bypass
                    ? "Esta pista suena original (sin reverb ni reducción de ruido)."
                    : trackCustom
                    ? "Tiene ajustes propios. Los módulos que no toques siguen usando la mezcla global."
                    : "Usa la mezcla global. Al ajustar cualquier módulo pasará a tener efectos propios."}
                </div>
              </div>

              <div className="fx-cards-grid">
                {/* 1. Per-track Reverb Send */}
                <FxModuleCard
                  title="Envío a sala"
                  enabled={
                    project.reverb.enabled && selectedTrack.fx.reverbSend > 0.01
                  }
                  bypassed={project.fxBypass || selectedTrack.fx.bypass}
                  badge={
                    Math.abs(selectedTrack.fx.reverbSend - 1.0) > 0.04
                      ? `${Math.round(selectedTrack.fx.reverbSend * 100)}%`
                      : "Global"
                  }
                >
                  {!project.reverb.enabled && (
                    <div className="fx-inline-notice">
                      <span>La reverb de sala está desactivada.</span>
                      <button
                        className="link-reset-btn"
                        onClick={() =>
                          onUpdateProject({
                            reverb: { ...project.reverb, enabled: true },
                          })
                        }
                      >
                        Activar
                      </button>
                    </div>
                  )}

                  <div className="preset-row">
                    {[
                      { label: "Seco", val: 0 },
                      { label: "Normal", val: 1.0 },
                      { label: "Fondo", val: 1.4 },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        className={`preset-chip ${
                          Math.abs(selectedTrack.fx.reverbSend - opt.val) < 0.05
                            ? "active"
                            : ""
                        }`}
                        onClick={() =>
                          editTrackFx(selectedTrack.id, {
                            reverbSend: opt.val,
                          })
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <label className="fx-slider-row">
                    <span>Nivel</span>
                    <input
                      type="range"
                      className="studio-fader"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={selectedTrack.fx.reverbSend}
                      onDoubleClick={() =>
                        editTrackFx(selectedTrack.id, { reverbSend: 1.0 })
                      }
                      onChange={(e) =>
                        editTrackFx(selectedTrack.id, {
                          reverbSend: parseFloat(e.target.value),
                        })
                      }
                    />
                    <span className="fx-val">
                      {Math.round(selectedTrack.fx.reverbSend * 100)}%
                    </span>
                  </label>
                </FxModuleCard>

                {/* 2. Per-track 3-Band EQ */}
                <FxModuleCard
                  title="Ecualizador"
                  enabled={selectedTrack.fx.eq.enabled}
                  bypassed={project.fxBypass || selectedTrack.fx.bypass}
                  onToggleEnabled={() =>
                    editTrackFx(selectedTrack.id, {
                      eq: {
                        ...selectedTrack.fx.eq,
                        enabled: !selectedTrack.fx.eq.enabled,
                      },
                    })
                  }
                >
                  {renderEqBody(
                    selectedTrack.fx.eq,
                    (eq) => editTrackFx(selectedTrack.id, { eq }),
                    selectedTrackColor
                  )}
                </FxModuleCard>

                {/* 3. Per-track Compressor */}
                <FxModuleCard
                  title="Compresor"
                  enabled={selectedTrack.fx.compressor.enabled}
                  bypassed={project.fxBypass || selectedTrack.fx.bypass}
                  defaultOpen={selectedTrack.fx.compressor.enabled}
                  onToggleEnabled={() =>
                    editTrackFx(selectedTrack.id, {
                      compressor: {
                        ...selectedTrack.fx.compressor,
                        enabled: !selectedTrack.fx.compressor.enabled,
                      },
                    })
                  }
                >
                  {renderCompressorBody(
                    selectedTrack.fx.compressor,
                    telemetry.trackGrDb,
                    (compressor) => editTrackFx(selectedTrack.id, { compressor })
                  )}
                </FxModuleCard>

                {/* 4. Per-track Noise Reduction (Inherit Global vs Custom) */}
                <FxModuleCard
                  title="Reducción de ruido"
                  enabled={
                    (selectedTrack.fx.denoiseOverride ?? project.denoise).enabled
                  }
                  bypassed={project.fxBypass || selectedTrack.fx.bypass}
                  loading={processingDenoise}
                  badge={selectedTrack.fx.denoiseOverride ? "Propia" : "Global"}
                  defaultOpen={Boolean(selectedTrack.fx.denoiseOverride)}
                  onToggleEnabled={() => {
                    const cur =
                      selectedTrack.fx.denoiseOverride ?? project.denoise;
                    editTrackFx(selectedTrack.id, {
                      denoiseOverride: { enabled: !cur.enabled },
                    });
                  }}
                >
                  <div className="inherit-toggle-row">
                    <button
                      className={`inherit-btn ${
                        !selectedTrack.fx.denoiseOverride ? "active" : ""
                      }`}
                      onClick={() =>
                        editTrackFx(selectedTrack.id, { denoiseOverride: null })
                      }
                    >
                      Usar global
                    </button>
                    <button
                      className={`inherit-btn ${
                        selectedTrack.fx.denoiseOverride ? "active" : ""
                      }`}
                      onClick={() =>
                        editTrackFx(selectedTrack.id, {
                          denoiseOverride: {
                            enabled: project.denoise.enabled,
                            strength: project.denoise.strength,
                            highPassEnabled: project.denoise.highPassEnabled,
                          },
                        })
                      }
                    >
                      Personalizar
                    </button>
                  </div>

                  {selectedTrack.fx.denoiseOverride ? (
                    renderDenoiseBody(
                      selectedTrack.fx.denoiseOverride,
                      selectedTrack.id,
                      (patch) =>
                        editTrackFx(selectedTrack.id, {
                          denoiseOverride: patch,
                        })
                    )
                  ) : (
                    <div className="fx-inherited-summary">
                      {project.denoise.enabled
                        ? `Usando ajuste global (${Math.round(
                            project.denoise.strength * 100
                          )}%${
                            project.denoise.profileMeta
                              ? ` · suelo ${project.denoise.profileMeta.noiseFloorDb.toFixed(
                                  1
                                )} dBFS`
                              : ""
                          }).`
                        : "Usando ajuste global (desactivado)."}
                    </div>
                  )}
                </FxModuleCard>
              </div>
            </>
          )
        )}
      </div>

      {/* Live Master Stereo Output Meter */}
      <div className="fx-output-footer">
        <span className="out-meter-label">SALIDA</span>
        <div className="out-meter-bars">
          <div className="out-bar-track">
            <div
              className={`out-bar-fill ${
                outPctL > 92 ? "hot" : outPctL > 74 ? "warm" : ""
              }`}
              style={{ width: `${outPctL}%` }}
            />
          </div>
          <div className="out-bar-track">
            <div
              className={`out-bar-fill ${
                outPctR > 92 ? "hot" : outPctR > 74 ? "warm" : ""
              }`}
              style={{ width: `${outPctR}%` }}
            />
          </div>
        </div>
      </div>

      {/* Floating Window Resize Handles */}
      {mode === "floating" && (
        <>
          <div
            className="fx-float-edge-x"
            onPointerDown={(e) => handleFloatResizeStart(e, "x")}
          />
          <div
            className="fx-float-edge-y"
            onPointerDown={(e) => handleFloatResizeStart(e, "y")}
          />
          <div
            className="fx-float-corner"
            onPointerDown={(e) => handleFloatResizeStart(e, "both")}
            title="Arrastra para redimensionar"
          />
        </>
      )}
    </aside>
  );
};
