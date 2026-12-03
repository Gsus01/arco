import React, { useCallback } from "react";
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
import { CompressorPanel } from "./CompressorPanel";
import { DenoisePanel } from "./DenoisePanel";
import { EqPanel } from "./EqPanel";
import type { FxFloatRect, FxPanelMode } from "./fxHelpers";
import { FxPanelContainer } from "./FxPanelContainer";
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
const FX_TAB_LABELS = ["Reverb", "Ruido", "EQ", "Compresor"] as const;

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
  const activeTakeClippedSamples = targetTrack
    ? targetTrack.takes.find((tk) => tk.id === targetTrack.activeTakeId)
        ?.clippedSamples ?? 0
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
      tabLabels={FX_TAB_LABELS}
    >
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
      <EqPanel
        eq={eq}
        accentColor={eqAccent}
        bypassed={cardsDimmed}
        onChange={updateEq}
      />
      <CompressorPanel
        compressor={comp}
        grDb={grDb}
        bypassed={cardsDimmed}
        onChange={updateComp}
      />
    </FxPanelContainer>
  );
};
