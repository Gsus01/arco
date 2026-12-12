import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { CalibrationModal } from "./components/CalibrationModal";
import { CameraPreviewPip } from "./components/CameraPreviewPip";
import { ExportModal } from "./components/ExportModal";
import { FxInspector } from "./components/fx/FxInspector";
import { ProjectManagerModal } from "./components/ProjectManagerModal";
import { RecordingHud } from "./components/RecordingHud";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { StatusBar } from "./components/StatusBar";
import { TakeVideoPreviewModal } from "./components/TakeVideoPreviewModal";
import { TopBar, type OpenPopover } from "./components/TopBar";
import { TrackList } from "./components/TrackList";
import { useCamera } from "./hooks/useCamera";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { useTelemetry } from "./hooks/useTelemetry";
import { useTimelineViewport } from "./hooks/useTimelineViewport";
import { useUiPreferences } from "./hooks/useUiPreferences";
import { useWorkspace } from "./hooks/useWorkspace";
import { getInitialScenarioFxUi } from "./mockBackend";
import { platformCapabilities } from "./platform/capabilities";
import { TRACK_COLORS } from "./utils/format";
import { computeVideoLayout } from "./utils/videoLayout";

type FxTarget = "global" | string | null;

// Breakpoints shared with src/styles (phone portrait / narrow window, and tablet portrait).
const COMPACT_QUERY = "(max-width: 640px)";
const SHEET_FX_QUERY = "(max-width: 900px)";
// Fits name + Rec/Mute/Solo/FX touch targets (4 x 44 px) on a phone.
const COMPACT_HEADER_WIDTH = 212;
const COMPACT_MIN_TRACK_HEIGHT = 104;

export default function App() {
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [fxTarget, setFxTarget] = useState<FxTarget>(
    () => getInitialScenarioFxUi().target
  );
  const [fxFocusPulse, setFxFocusPulse] = useState(0);
  const [showCalibration, setShowCalibration] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null);
  const compactLayout = useMediaQuery(COMPACT_QUERY);
  const narrowLayout = useMediaQuery(SHEET_FX_QUERY);

  const lastFxTargetRef = useRef<"global" | string>("global");
  const fxTargetRef = useRef(fxTarget);
  fxTargetRef.current = fxTarget;

  useEffect(() => {
    if (fxTarget !== null) {
      lastFxTargetRef.current = fxTarget;
    }
  }, [fxTarget]);

  const closePopovers = useCallback(() => {
    setOpenPopover((cur) => {
      if (cur === "metronome") {
        void api.metronomePreviewStop();
      }
      return null;
    });
  }, []);

  const prefs = useUiPreferences();
  const touch = useMediaQuery("(pointer: coarse)");
  const headerWidth = compactLayout
    ? COMPACT_HEADER_WIDTH
    : Math.max(touch ? 344 : 232, prefs.headerWidth);
  const minHeight = compactLayout ? COMPACT_MIN_TRACK_HEIGHT : touch ? 152 : 72;
  const trackHeight = Math.max(prefs.trackHeight, minHeight);
  const fxPanelMode =
    narrowLayout || !platformCapabilities.supportsFloatingFx ? "sheet" : prefs.fxPanelMode;
  const {
    telemetry,
    telemetryRef,
    processingDenoise,
    lastLiveRecRef,
    isRecordingSession,
    isPlaying,
    isMetronomePreviewing,
  } = useTelemetry();

  const handleProjectReset = useCallback(() => {
    lastFxTargetRef.current = "global";
    setFxTarget(null);
    setPreviewTrackId(null);
  }, []);

  const handleTrackDeleted = useCallback((trackId: string) => {
    if (lastFxTargetRef.current === trackId) lastFxTargetRef.current = "global";
    if (fxTargetRef.current === trackId) {
      setFxTarget(null);
    }
  }, []);

  const flashStatusProxyRef = useRef<(msg: string) => void>(() => {});
  const camera = useCamera(
    useCallback((msg: string) => {
      flashStatusProxyRef.current(msg);
    }, [])
  );

  const ws = useWorkspace({
    telemetryRef,
    lastLiveRecRef,
    onBeforeRecordStart: closePopovers,
    onStartVideoRecord: camera.beginRecordingSession,
    onFinishVideoRecord: camera.finishRecordingSession,
    onDiscardVideoRecord: camera.discardRecordingSession,
    onProjectReset: handleProjectReset,
    onTrackDeleted: handleTrackDeleted,
  });
  flashStatusProxyRef.current = ws.flashStatus;

  const { aspectRatio, layoutPreset, borderWidth, framingGuideEnabled } = prefs.collage;
  const trackCount = ws.project?.tracks.length ?? 0;
  const showFramingGuide = framingGuideEnabled && camera.enabled && camera.showPreview;
  const framingCells = useMemo(
    () => showFramingGuide
      ? computeVideoLayout(Math.max(1, trackCount), aspectRatio, layoutPreset, borderWidth).cells
      : null,
    [showFramingGuide, trackCount, aspectRatio, layoutPreset, borderWidth]
  );

  useEffect(() => {
    if (telemetry.mode === "recording") {
      camera.noteAudioRecordingTick(telemetry.recordingDurationSecs);
    }
  }, [telemetry.mode, telemetry.recordingDurationSecs, camera]);

  const viewport = useTimelineViewport({
    project: ws.project,
    totalDurationSecs: telemetry.totalDurationSecs,
    recordingDurationSecs: telemetry.recordingDurationSecs,
    savingTake: ws.savingTake,
    headerWidth,
    setHeaderWidth: prefs.setHeaderWidth,
    uiScale: prefs.uiScale,
  });

  const handleSeekZero = useCallback(() => {
    ws.seek(0);
  }, [ws.seek]);

  const handleResetUiScale = useCallback(() => {
    prefs.setUiScale(1);
  }, [prefs.setUiScale]);

  const handleOpenTrackFx = useCallback(
    (trackId: string) => {
      ws.selectTrack(trackId);
      if (fxTargetRef.current === trackId) {
        setFxTarget(null);
      } else {
        setFxTarget(trackId);
        setFxFocusPulse((k) => k + 1);
      }
    },
    [ws.selectTrack]
  );

  const handleToggleGlobalFx = useCallback(() => {
    if (fxTargetRef.current === "global") {
      setFxTarget(null);
    } else {
      setFxTarget("global");
      setFxFocusPulse((k) => k + 1);
    }
  }, []);

  const handleCloseFx = useCallback(() => {
    setFxTarget(null);
  }, []);

  const handleOpenShortcuts = useCallback(() => setShowShortcuts(true), []);
  const handleCloseShortcuts = useCallback(() => setShowShortcuts(false), []);
  const handleOpenCalibration = useCallback(() => setShowCalibration(true), []);
  const handleCloseCalibration = useCallback(() => setShowCalibration(false), []);
  const handleOpenExport = useCallback(() => setShowExport(true), []);
  const handleCloseExport = useCallback(() => setShowExport(false), []);
  const handleCloseTakeVideo = useCallback(() => setPreviewTrackId(null), []);
  const handleOpenProjects = useCallback(() => setShowProjects(true), []);
  const handleCloseProjects = useCallback(() => setShowProjects(false), []);
  const handleRenameCurrent = useCallback(
    (name: string) => void ws.updateProject({ name }),
    [ws.updateProject]
  );

  const handleToggleRecordDefault = useCallback(() => {
    void ws.startOrStopRecord();
  }, [ws.startOrStopRecord]);

  useEffect(() => {
    if (!confirmDiscard) return;
    if (!isRecordingSession) {
      setConfirmDiscard(false);
      return;
    }
    const timer = window.setTimeout(() => setConfirmDiscard(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDiscard, isRecordingSession]);

  const requestDiscard = () => {
    if (telemetry.mode === "recording" && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    void ws.discardRecord();
  };

  const previewTrack = previewTrackId
    ? ws.project?.tracks.find((track) => track.id === previewTrackId)
    : undefined;
  const previewTake = previewTrack?.takes.find((take) => take.id === previewTrack.activeTakeId);
  const previewVideoUrl = previewTake?.videoFileName
    ? api.getTakeVideoUrl(previewTake.videoFileName)
    : null;
  const previewAudioUrl = previewTake?.fileName
    ? api.getTakeAudioUrl(previewTake.fileName)
    : null;
  useKeyboardShortcuts({
    showProjects,
    onCloseProjects: handleCloseProjects,
    showCalibration,
    showExport,
    showTakeVideoPreview: Boolean(previewTake?.videoFileName),
    showShortcuts,
    setShowShortcuts,
    fxTarget,
    setFxTarget,
    lastFxTargetRef,
    fxPanelMode,
    openPopover,
    closePopovers,
    isRecordingSession,
    project: ws.project,
    selectedTrackId: ws.selectedTrackId,
    setSelectedTrackId: ws.setSelectedTrackId,
    adjustUiScale: prefs.adjustUiScale,
    setUiScale: prefs.setUiScale,
    onTogglePlay: ws.togglePlay,
    onStartOrStopRecord: ws.startOrStopRecord,
    onDiscardRecord: requestDiscard,
    onSeekZero: handleSeekZero,
    onStepBars: ws.stepBars,
    onUpdateProject: ws.updateProject,
    onUpdateTrack: ws.updateTrack,
    onAddTrack: ws.addTrack,
  });

  if (!ws.project) {
    return (
      <div className="loading-screen">
        <span>Iniciando Arco...</span>
      </div>
    );
  }

  const project = ws.project;
  const framingCell = framingCells?.[
    Math.max(0, project.tracks.findIndex((track) => track.id === ws.selectedTrackId))
  ];
  const targetIdx =
    fxTarget === null || fxTarget === "global"
      ? -1
      : project.tracks.findIndex((t) => t.id === fxTarget);
  const targetTrack = targetIdx >= 0 ? project.tracks[targetIdx] : null;
  const targetColor =
    targetIdx >= 0 ? TRACK_COLORS[targetIdx % TRACK_COLORS.length] : TRACK_COLORS[0];

  const shellStyle = {
    "--header-width": `${headerWidth}px`,
    "--ui-scale": String(prefs.uiScale),
  } as React.CSSProperties;

  return (
    <div className={`app-shell ${compactLayout ? "layout-compact" : ""}`} style={shellStyle}>
      <TopBar
        project={project}
        projectDir={ws.projectDir}
        audioConfig={ws.audioConfig}
        devices={ws.devices}
        telemetry={telemetry}
        isRecordingSession={isRecordingSession}
        isPlaying={isPlaying}
        isMetronomePreviewing={isMetronomePreviewing}
        savingTake={Boolean(ws.savingTake)}
        processingDenoise={processingDenoise}
        isStartingPlayback={ws.isStartingPlayback}
        openPopover={openPopover}
        setOpenPopover={setOpenPopover}
        closePopovers={closePopovers}
        globalFxOpen={fxTarget === "global"}
        onToggleGlobalFx={handleToggleGlobalFx}
        onUpdateProject={ws.updateProject}
        onNewProject={ws.newProject}
        onOpenProject={ws.openProject}
        onOpenProjects={handleOpenProjects}
        onOpenExport={handleOpenExport}
        onOpenCalibration={handleOpenCalibration}
        onOpenShortcuts={handleOpenShortcuts}
        onRewind={handleSeekZero}
        onStop={ws.stopTransport}
        onTogglePlay={ws.togglePlay}
        onToggleRecord={handleToggleRecordDefault}
        onTapTempo={ws.tapTempo}
        onRefreshDevices={ws.refreshDevices}
        onAudioConfigChange={ws.changeAudioConfig}
        camera={camera}
        collage={prefs.collage}
      />

      <div className="workspace-body">
        <div className="workspace-stage">
          {ws.saveError && (
            <div className="save-error" role="alert">
              <span>Falló el autoguardado. {ws.saveError}</span>
              <button type="button" className="btn-secondary" onClick={ws.retrySave}>
                Reintentar
              </button>
            </div>
          )}
          <TrackList
            project={project}
            telemetry={telemetry}
            isRecordingSession={isRecordingSession}
            savingTake={ws.savingTake}
            selectedTrackId={ws.selectedTrackId}
            fxTarget={fxTarget}
            headerWidth={headerWidth}
            trackHeight={trackHeight}
            compact={compactLayout}
            timelineZoom={viewport.timelineZoom}
            visibleDuration={viewport.visibleDuration}
            laneWidthPx={viewport.laneWidthPx}
            arrangementScrollRef={viewport.arrangementScrollRef}
            onHeaderResizeStart={viewport.handleHeaderResizeStart}
            onResetZoom={viewport.resetTimelineZoom}
            onSelectTrack={ws.selectTrack}
            onOpenTrackFx={handleOpenTrackFx}
            onOpenTakeVideo={setPreviewTrackId}
            onToggleTrackFxBypass={ws.toggleTrackFxBypass}
            onRecordToggle={ws.startOrStopRecord}
            onUpdateTrack={ws.updateTrack}
            onDeleteTrack={ws.deleteTrack}
            onDeleteTake={ws.deleteTake}
            onAddTrack={ws.addTrack}
            onSeek={ws.seek}
          />

          {isRecordingSession && (
            <RecordingHud
              mode={telemetry.mode}
              preDelayRemainingMs={telemetry.preDelayRemainingMs}
              bar={telemetry.bar}
              beat={telemetry.beat}
              beatsPerBar={project.beatsPerBar}
              recordingDurationSecs={telemetry.recordingDurationSecs}
              inputPeak={telemetry.inputPeak}
              inputClip={telemetry.inputClip}
              onSave={handleToggleRecordDefault}
              confirmDiscard={confirmDiscard}
              onDiscard={requestDiscard}
            />
          )}

          <CameraPreviewPip
            camera={camera}
            framingAspect={framingCell ? framingCell.width / framingCell.height : null}
            isRecordingSession={isRecordingSession}
            uiScale={prefs.uiScale}
          />
        </div>

        {fxTarget !== null && (
          <FxInspector
            key={JSON.stringify([ws.projectDir, fxTarget])}
            project={project}
            targetTrack={targetTrack}
            targetTrackColor={targetColor}
            mode={fxPanelMode}
            onModeChange={prefs.setFxPanelMode}
            dockWidth={prefs.fxDockWidth}
            onDockWidthChange={prefs.setFxDockWidth}
            floatRect={prefs.fxFloatRect}
            onFloatRectChange={prefs.setFxFloatRect}
            uiScale={prefs.uiScale}
            focusPulseKey={fxFocusPulse}
            telemetry={telemetry}
            isRecordingSession={isRecordingSession}
            processingDenoise={processingDenoise}
            onUpdateProject={ws.updateProject}
            onDenoiseStrengthChange={ws.changeDenoiseStrength}
            onUpdateTrackFx={ws.updateTrackFx}
            onCaptureNoiseProfile={ws.captureNoiseProfile}
            onCancelNoiseCapture={ws.cancelNoiseCapture}
            onClearNoiseProfile={ws.clearNoiseProfile}
            onTogglePlay={ws.togglePlay}
            onRewind={handleSeekZero}
            onClose={handleCloseFx}
          />
        )}
      </div>

      <StatusBar
        selectedTrackName={project.tracks.find((track) =>
          track.id === (telemetry.recordingTrackId ?? ws.selectedTrackId)
        )?.name ?? ""}
        compact={compactLayout || touch}
        projectDir={ws.projectDir}
        statusMessage={ws.statusMessage}
        processingDenoise={processingDenoise}
        timelineZoom={viewport.timelineZoom}
        trackHeight={trackHeight}
        uiScale={prefs.uiScale}
        onAdjustTimelineZoom={viewport.adjustTimelineZoom}
        onResetTimelineZoom={viewport.resetTimelineZoom}
        onChangeTrackHeight={prefs.setTrackHeight}
        onAdjustUiScale={prefs.adjustUiScale}
        onResetUiScale={handleResetUiScale}
        onOpenShortcuts={handleOpenShortcuts}
      />

      {showCalibration && (
        <CalibrationModal
          currentLatencyMs={project.latencyCompensationMs}
          onApply={(ms) => void ws.updateProject({ latencyCompensationMs: ms })}
          onClose={handleCloseCalibration}
        />
      )}

      {showExport && (
        <ExportModal project={project} collage={prefs.collage} onClose={handleCloseExport} />
      )}

      {previewTrack && previewTake?.videoFileName && (
        <TakeVideoPreviewModal
          key={previewTake.id}
          trackName={previewTrack.name}
          take={previewTake}
          latencyCompensationMs={project.latencyCompensationMs}
          videoUrl={previewVideoUrl}
          audioUrl={previewAudioUrl}
          hasMultipleVideoTakes={project.tracks.some((track) =>
            track.takes.some((take) => take.id !== previewTake.id && take.videoFileName)
          )}
          onChangeSyncOffset={(offsetMs, applyToAll) =>
            void ws.setTakeVideoSyncOffset(previewTrack.id, previewTake.id, offsetMs, applyToAll)
          }
          onClose={handleCloseTakeVideo}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={handleCloseShortcuts} />}

      {showProjects && (
        <ProjectManagerModal
          currentDir={ws.projectDir}
          busy={isRecordingSession || Boolean(ws.savingTake)}
          onOpen={ws.openLibraryProject}
          onCreate={ws.createLibraryProject}
          onRenameCurrent={handleRenameCurrent}
          onClose={handleCloseProjects}
        />
      )}
    </div>
  );
}
