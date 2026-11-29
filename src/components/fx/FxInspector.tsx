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
  ReverbSettings,
  TelemetrySnapshot,
  Track,
} from "../../types";
import { EqCurveSvg } from "./EqCurveSvg";
import { FxModuleCard } from "./FxModuleCard";
import { NoiseSpectrumCanvas } from "./NoiseSpectrumCanvas";
import { ReverbDecaySvg } from "./ReverbDecaySvg";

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
  targetTrack: Track | null; // null = Global FX; Track = Per-track FX
  targetTrackColor: string;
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
  return track.fx.useCustom;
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
  if (track.fx.useCustom) return "custom";
  return "global";
}

function listEnabledModules(
  reverb: ReverbSettings,
  denoise: DenoiseSettings,
  eq: EqSettings,
  comp: CompressorSettings
): string[] {
  const parts: string[] = [];
  if (reverb.enabled) parts.push("Reverb");
  if (denoise.enabled) parts.push("Ruido");
  if (eq.enabled) parts.push("EQ");
  if (comp.enabled) parts.push("Compresor");
  return parts;
}

export function describeTrackFx(track: Track, project: Project): string {
  if (track.fx.bypass) {
    return `FX de ${track.name}: Desactivados · Clic para abrir`;
  }
  if (track.fx.useCustom) {
    const active = listEnabledModules(
      track.fx.reverb,
      track.fx.denoise,
      track.fx.eq,
      track.fx.compressor
    );
    return active.length > 0
      ? `FX de ${track.name}: Propios (${active.join(" · ")}) · Clic para editar`
      : `FX de ${track.name}: Propios (ninguno activo) · Clic para editar`;
  }
  if (project.fxBypass) {
    return `FX de ${track.name}: Globales (apagados) · Clic para editar`;
  }
  const globals = listEnabledModules(
    project.reverb,
    project.denoise,
    project.masterEq,
    project.masterCompressor
  );
  return globals.length > 0
    ? `FX de ${track.name}: Globales (${globals.join(" · ")}) · Clic para personalizar`
    : `FX de ${track.name}: Globales · Clic para editar`;
}

function formatSignedDb(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} dB`;
}

export const FxInspector: React.FC<FxInspectorProps> = ({
  project,
  targetTrack,
  targetTrackColor,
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
    const id = window.setTimeout(() => setPulsing(false), 620);
    return () => window.clearTimeout(id);
  }, [focusPulseKey]);

  const isTrack = targetTrack !== null;
  const targetId: string | null = targetTrack ? targetTrack.id : null;
  const isCustomTrack = Boolean(targetTrack && targetTrack.fx.useCustom);

  // Exact same 4 modules for Global AND Per-Track!
  const reverb: ReverbSettings =
    targetTrack && targetTrack.fx.useCustom ? targetTrack.fx.reverb : project.reverb;
  const denoise: DenoiseSettings =
    targetTrack && targetTrack.fx.useCustom ? targetTrack.fx.denoise : project.denoise;
  const eq: EqSettings =
    targetTrack && targetTrack.fx.useCustom ? targetTrack.fx.eq : project.masterEq;
  const comp: CompressorSettings =
    targetTrack && targetTrack.fx.useCustom
      ? targetTrack.fx.compressor
      : project.masterCompressor;
  const grDb =
    targetTrack && targetTrack.fx.useCustom
      ? telemetry.trackGrDb
      : telemetry.masterGrDb;
  const eqAccent = isTrack ? targetTrackColor : "#38bdf8";

  const isPowerOn = targetTrack
    ? !targetTrack.fx.bypass
    : !project.fxBypass;
  const cardsDimmed = targetTrack
    ? targetTrack.fx.bypass || (!targetTrack.fx.useCustom && project.fxBypass)
    : project.fxBypass;

  useEffect(() => {
    if (cardsDimmed && capturingTarget !== null) {
      onCancelNoiseCapture();
    }
  }, [cardsDimmed, capturingTarget, onCancelNoiseCapture]);

  const updateReverb = (next: ReverbSettings) => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: false, reverb: next });
    } else {
      onUpdateProject({ reverb: next });
    }
  };

  const updateDenoise = (patch: DenoisePatch) => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: false, denoise: patch });
    } else {
      onUpdateProject({ denoise: patch });
    }
  };

  const updateEq = (next: EqSettings) => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: false, eq: next });
    } else {
      onUpdateProject({ masterEq: next });
    }
  };

  const updateComp = (next: CompressorSettings) => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: false, compressor: next });
    } else {
      onUpdateProject({ masterCompressor: next });
    }
  };

  const togglePower = () => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: !targetTrack.fx.bypass });
    } else {
      onUpdateProject({ fxBypass: !project.fxBypass });
    }
  };

  const triggerCapture = async () => {
    if (isRecordingSession || capturingTarget !== null) return;
    setCapturingTarget(targetId ?? "global");
    setCaptureProgress(0);
    const start = performance.now();
    timerRef.current = window.setInterval(() => {
      const elapsed = (performance.now() - start) / 2000;
      setCaptureProgress(Math.min(0.98, elapsed));
    }, 45);
    try {
      await onCaptureNoiseProfile(targetId);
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

  const isCapturingThis = capturingTarget === (targetId ?? "global");
  const hasNoiseProfile = Boolean(
    denoise.profileMeta && denoise.profileMeta.spectrumBands.length > 0
  );
  const grPct = Math.min(100, (grDb / 12) * 100);
  const outPctL = Math.min(100, Math.round(Math.pow(telemetry.outputPeakL, 0.55) * 100));
  const outPctR = Math.min(100, Math.round(Math.pow(telemetry.outputPeakR, 0.55) * 100));

  const powerColorClass = !isPowerOn
    ? "off"
    : isTrack && isCustomTrack
    ? "custom"
    : "global";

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
      data-testid="fx-inspector"
      data-mode={mode}
      aria-label={targetTrack ? `FX de ${targetTrack.name}` : "FX globales"}
      style={panelStyle}
    >
      {/* Left edge vertical splitter when docked */}
      {mode === "docked" && (
        <div
          className="fx-dock-resizer"
          onPointerDown={handleDockResizeStart}
          title="Arrastra para redimensionar el panel"
        />
      )}

      {/* Single Clean Header Bar — Identical for Global & Track FX */}
      <div
        className={`fx-inspector-header ${mode === "floating" ? "draggable" : ""}`}
        onPointerDown={handleFloatDragStart}
      >
        <div className="fx-title-wrap">
          {mode === "floating" && (
            <GripHorizontal size={13} className="fx-drag-grip" />
          )}
          {targetTrack && (
            <span
              className="scope-track-dot"
              style={{ backgroundColor: targetTrackColor }}
            />
          )}
          <span className="fx-inspector-title" data-testid="fx-inspector-title">
            {targetTrack ? `FX · ${targetTrack.name}` : "FX · Global"}
          </span>
          {processingDenoise && (
            <span className="fx-header-busy" title="Aplicando reducción de ruido">
              <Loader2 size={11} className="spin" />
            </span>
          )}
        </div>

        <div className="fx-header-actions">
          {targetTrack && isCustomTrack && (
            <button
              className="fx-reset-track-btn"
              data-testid="fx-reset-track-btn"
              onClick={() =>
                onUpdateTrackFx(targetTrack.id, { resetAll: true })
              }
              title="Restablecer para igualar a los FX globales"
            >
              <RotateCcw size={11} />
              <span>Igualar a global</span>
            </button>
          )}

          <button
            className={`fx-master-power ${powerColorClass}`}
            data-testid="fx-master-power-btn"
            aria-label={
              targetTrack
                ? isPowerOn
                  ? `Desactivar FX de ${targetTrack.name}`
                  : `Activar FX de ${targetTrack.name}`
                : isPowerOn
                ? "Desactivar FX globales"
                : "Activar FX globales"
            }
            aria-pressed={isPowerOn}
            onClick={togglePower}
            title={
              targetTrack
                ? isPowerOn
                  ? `Desactivar FX de ${targetTrack.name}`
                  : `Activar FX de ${targetTrack.name}`
                : isPowerOn
                ? "Desactivar FX globales (B)"
                : "Activar FX globales (B)"
            }
          >
            <Power size={12} />
          </button>

          <button
            className="icon-btn"
            data-testid="fx-mode-toggle-btn"
            aria-label={
              mode === "floating"
                ? "Anclar al lateral derecho"
                : "Abrir como ventana flotante"
            }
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

          <button
            className="icon-btn"
            data-testid="fx-close-btn"
            aria-label="Cerrar panel de FX"
            onClick={onClose}
            title="Cerrar (E)"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Identical 4-Module FX Rack Body */}
      <div className="fx-rack-scroll">
        <div className="fx-cards-grid">
          {/* 1. Reverb */}
          <FxModuleCard
            title="Reverb de sala"
            testId="fx-card-reverb"
            enabled={reverb.enabled}
            bypassed={cardsDimmed}
            onToggleEnabled={() =>
              updateReverb({ ...reverb, enabled: !reverb.enabled })
            }
          >
            <ReverbDecaySvg reverb={reverb} />
            <div className="preset-row">
              {REVERB_PRESETS.map((preset) => {
                const isMatch =
                  reverb.enabled &&
                  Math.abs(reverb.roomSize - preset.roomSize) < 0.04 &&
                  Math.abs(reverb.mix - preset.mix) < 0.04;
                return (
                  <button
                    key={preset.id}
                    className={`preset-chip ${isMatch ? "active" : ""}`}
                    onClick={() =>
                      updateReverb({
                        enabled: true,
                        mix: preset.mix,
                        roomSize: preset.roomSize,
                        damping: preset.damping,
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
                value={reverb.mix}
                onChange={(e) =>
                  updateReverb({
                    ...reverb,
                    enabled: true,
                    mix: parseFloat(e.target.value),
                  })
                }
              />
              <span className="fx-val">{Math.round(reverb.mix * 100)}%</span>
            </label>

            <label className="fx-slider-row">
              <span>Tamaño</span>
              <input
                type="range"
                className="studio-fader"
                min={0.15}
                max={0.92}
                step={0.01}
                value={reverb.roomSize}
                onChange={(e) =>
                  updateReverb({
                    ...reverb,
                    enabled: true,
                    roomSize: parseFloat(e.target.value),
                  })
                }
              />
              <span className="fx-val">{Math.round(reverb.roomSize * 100)}%</span>
            </label>

            <label className="fx-slider-row">
              <span>Calidez</span>
              <input
                type="range"
                className="studio-fader"
                min={0.05}
                max={0.9}
                step={0.01}
                value={reverb.damping}
                onChange={(e) =>
                  updateReverb({
                    ...reverb,
                    enabled: true,
                    damping: parseFloat(e.target.value),
                  })
                }
              />
              <span className="fx-val">{Math.round(reverb.damping * 100)}%</span>
            </label>
          </FxModuleCard>

          {/* 2. Noise Reduction */}
          <FxModuleCard
            title="Reducción de ruido"
            testId="fx-card-denoise"
            enabled={denoise.enabled}
            bypassed={cardsDimmed}
            loading={processingDenoise}
            onToggleEnabled={() => updateDenoise({ enabled: !denoise.enabled })}
          >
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
                  onDenoiseStrengthChange(parseFloat(e.target.value), targetId)
                }
              />
              <span className="fx-val">{Math.round(denoise.strength * 100)}%</span>
            </label>

            <div className="popover-row">
              <span>Filtro graves 150 Hz</span>
              <button
                className={`switch-pill ${denoise.highPassEnabled ? "on" : ""}`}
                onClick={() =>
                  updateDenoise({ highPassEnabled: !denoise.highPassEnabled })
                }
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
                    disabled={cardsDimmed || !denoise.enabled || isRecordingSession || capturingTarget !== null}
                    onClick={() => void triggerCapture()}
                  >
                    <Mic size={13} />
                    <span>
                      {hasNoiseProfile
                        ? "Recapturar perfil (2 s)"
                        : "Capturar perfil (2 s)"}
                    </span>
                  </button>
                  {hasNoiseProfile && (
                    <button
                      className="btn-clear-profile"
                      disabled={cardsDimmed || !denoise.enabled || capturingTarget !== null}
                      onClick={() => void onClearNoiseProfile(targetId)}
                      title="Volver al perfil automático"
                    >
                      Auto
                    </button>
                  )}
                </>
              )}
            </div>
          </FxModuleCard>

          {/* 3. 3-Band EQ */}
          <FxModuleCard
            title="Ecualizador"
            testId="fx-card-eq"
            enabled={eq.enabled}
            bypassed={cardsDimmed}
            defaultOpen={eq.enabled}
            onToggleEnabled={() => updateEq({ ...eq, enabled: !eq.enabled })}
          >
            <EqCurveSvg eq={eq} accentColor={eqAccent} />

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
                      updateEq({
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
                onDoubleClick={() => updateEq({ ...eq, lowDb: 0 })}
                onChange={(e) =>
                  updateEq({ ...eq, enabled: true, lowDb: parseFloat(e.target.value) })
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
                onDoubleClick={() => updateEq({ ...eq, midDb: 0 })}
                onChange={(e) =>
                  updateEq({ ...eq, enabled: true, midDb: parseFloat(e.target.value) })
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
                onDoubleClick={() => updateEq({ ...eq, highDb: 0 })}
                onChange={(e) =>
                  updateEq({ ...eq, enabled: true, highDb: parseFloat(e.target.value) })
                }
              />
              <span className="fx-val">{formatSignedDb(eq.highDb)}</span>
            </label>
          </FxModuleCard>

          {/* 4. Compressor */}
          <FxModuleCard
            title="Compresor"
            testId="fx-card-compressor"
            enabled={comp.enabled}
            bypassed={cardsDimmed}
            defaultOpen={comp.enabled}
            onToggleEnabled={() => updateComp({ ...comp, enabled: !comp.enabled })}
          >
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
                      updateComp({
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
                  updateComp({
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
                onDoubleClick={() => updateComp({ ...comp, makeupDb: 0 })}
                onChange={(e) =>
                  updateComp({
                    ...comp,
                    enabled: true,
                    makeupDb: parseFloat(e.target.value),
                  })
                }
              />
              <span className="fx-val">{formatSignedDb(comp.makeupDb)}</span>
            </label>
          </FxModuleCard>
        </div>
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
