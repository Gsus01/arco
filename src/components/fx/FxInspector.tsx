import React, { useCallback } from "react";
import { Pause, Play, SkipBack } from "lucide-react";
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
import { linearToDb } from "../../utils/format";
import { CompressorPanel } from "./CompressorPanel";
import { DenoisePanel } from "./DenoisePanel";
import { EqPanel } from "./EqPanel";
import type { FxFloatRect, FxPanelMode } from "./fxHelpers";
import { FxPanelContainer } from "./FxPanelContainer";
import { SoundPresets } from "./SoundPresets";
import { ReverbPanel } from "./ReverbPanel";

export {
  describeTrackFx,
  getTrackFxState,
  projectHasGlobalFx,
  trackHasCustomFx,
  type FxFloatRect,
  type FxPanelMode,
  type TrackFxState,
} from "./fxHelpers";

// Order matches the child modules below (sheet mode shows one per tab).
const FX_TAB_LABELS = ["EQ", "Compresor", "Reverb", "Ruido"] as const;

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
  onTogglePlay: () => void;
  onRewind: () => void;
  onClose: () => void;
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
  onTogglePlay,
  onRewind,
  onClose,
}) => {
  const playing = telemetry.mode === "playing" || telemetry.mode === "metronomePreview";
  const isTrack = targetTrack !== null;
  const targetId: string | null = targetTrack ? targetTrack.id : null;
  const isCustomTrack = Boolean(targetTrack && targetTrack.fx.useCustom);

  // Identical 4-module FX rack for Global AND Per-Track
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
  const activeTake = targetTrack?.takes.find((tk) => tk.id === targetTrack.activeTakeId);
  const peakDb = activeTake?.peakDb ?? (activeTake
    ? linearToDb(activeTake.peaks.reduce((peak, value) => Math.max(peak, value), 0))
    : null);
  const activeTakeClippedSamples = targetTrack
    ? activeTake?.clippedSamples ?? 0
    : project.tracks.reduce((sum, tr) => {
        if (tr.fx.bypass || tr.fx.useCustom) return sum;
        const active = tr.takes.find((tk) => tk.id === tr.activeTakeId);
        return sum + (active?.clippedSamples ?? 0);
      }, 0);
  const eqAccent = isTrack ? targetTrackColor : "#38bdf8";

  const isPowerOn = targetTrack ? !targetTrack.fx.bypass : !project.fxBypass;
  const cardsDimmed = targetTrack
    ? targetTrack.fx.bypass || (!targetTrack.fx.useCustom && project.fxBypass)
    : project.fxBypass;

  const updateReverb = useCallback(
    (next: ReverbSettings) => {
      if (targetId) {
        onUpdateTrackFx(targetId, { bypass: false, reverb: next });
      } else {
        onUpdateProject({ reverb: next });
      }
    },
    [targetId, onUpdateTrackFx, onUpdateProject]
  );

  const updateDenoise = useCallback(
    (patch: DenoisePatch) => {
      if (targetId) {
        onUpdateTrackFx(targetId, { bypass: false, denoise: patch });
      } else {
        onUpdateProject({ denoise: patch });
      }
    },
    [targetId, onUpdateTrackFx, onUpdateProject]
  );

  const updateEq = useCallback(
    (next: EqSettings) => {
      if (targetId) {
        onUpdateTrackFx(targetId, { bypass: false, eq: next });
      } else {
        onUpdateProject({ masterEq: next });
      }
    },
    [targetId, onUpdateTrackFx, onUpdateProject]
  );

  const updateComp = useCallback(
    (next: CompressorSettings) => {
      if (targetId) {
        onUpdateTrackFx(targetId, { bypass: false, compressor: next });
      } else {
        onUpdateProject({ masterCompressor: next });
      }
    },
    [targetId, onUpdateTrackFx, onUpdateProject]
  );

  const togglePower = () => {
    if (targetTrack) {
      onUpdateTrackFx(targetTrack.id, { bypass: !targetTrack.fx.bypass });
    } else {
      onUpdateProject({ fxBypass: !project.fxBypass });
    }
  };

  const powerColorClass = !isPowerOn
    ? "off"
    : isTrack && isCustomTrack
    ? "custom"
    : "global";

  const powerLabel = targetTrack
    ? isPowerOn
      ? `Desactivar FX de ${targetTrack.name}`
      : `Activar FX de ${targetTrack.name}`
    : isPowerOn
    ? "Desactivar FX globales"
    : "Activar FX globales";

  const powerTitle = targetTrack
    ? powerLabel
    : isPowerOn
    ? "Desactivar FX globales (B)"
    : "Activar FX globales (B)";

  return (
    <FxPanelContainer
      title={targetTrack ? `FX · ${targetTrack.name}` : "FX · Global"}
      ariaLabel={targetTrack ? `FX de ${targetTrack.name}` : "FX globales"}
      trackColor={targetTrack ? targetTrackColor : undefined}
      mode={mode}
      onModeChange={onModeChange}
      dockWidth={dockWidth}
      onDockWidthChange={onDockWidthChange}
      floatRect={floatRect}
      onFloatRectChange={onFloatRectChange}
      uiScale={uiScale}
      focusPulseKey={focusPulseKey}
      processing={processingDenoise}
      showResetToGlobal={Boolean(targetTrack && isCustomTrack)}
      onResetToGlobal={
        targetTrack
          ? () => onUpdateTrackFx(targetTrack.id, { resetAll: true })
          : undefined
      }
      isPowerOn={isPowerOn}
      powerColorClass={powerColorClass}
      powerLabel={powerLabel}
      powerTitle={powerTitle}
      onTogglePower={togglePower}
      outputPeakL={telemetry.outputPeakL}
      outputPeakR={telemetry.outputPeakR}
      onClose={onClose}
      guardGrDb={telemetry.guardGrDb}
      transport={mode === "sheet" && !isRecordingSession && (
        <>
          <button type="button" className="icon-btn" aria-label="Volver al inicio" onClick={onRewind}>
            <SkipBack size={16} />
          </button>
          <button type="button" className="icon-btn fx-listen" aria-label={playing ? "Pausar mezcla" : "Escuchar mezcla"} onClick={onTogglePlay}>
            {playing ? <Pause size={17} /> : <Play size={17} />}
          </button>
        </>
      )}
      tabLabels={FX_TAB_LABELS}
      soundControls={
        <SoundPresets
          sound={{ eq, compressor: comp, reverb }}
          disabled={!isPowerOn}
          onApply={(next) => {
            if (targetId) onUpdateTrackFx(targetId, { ...next, bypass: false });
            else onUpdateProject({ masterEq: next.eq, masterCompressor: next.compressor, reverb: next.reverb });
          }}
        />
      }
    >
      <EqPanel
        eq={eq}
        accentColor={eqAccent}
        bypassed={cardsDimmed}
        onChange={updateEq}
      />
      <CompressorPanel
        compressor={comp}
        grDb={grDb}
        peakDb={peakDb}
        bypassed={cardsDimmed}
        onChange={updateComp}
      />
      <ReverbPanel
        reverb={reverb}
        bypassed={cardsDimmed}
        onChange={updateReverb}
      />
      <DenoisePanel
        targetId={targetId}
        denoise={denoise}
        bypassed={cardsDimmed}
        processing={processingDenoise}
        isRecordingSession={isRecordingSession}
        activeTakeClippedSamples={activeTakeClippedSamples}
        onUpdate={updateDenoise}
        onStrengthChange={onDenoiseStrengthChange}
        onCaptureNoiseProfile={onCaptureNoiseProfile}
        onCancelNoiseCapture={onCancelNoiseCapture}
        onClearNoiseProfile={onClearNoiseProfile}
      />
    </FxPanelContainer>
  );
};
