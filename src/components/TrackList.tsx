import React, { useLayoutEffect, useState } from "react";
import { AudioLines, ListMusic, Plus } from "lucide-react";
import type { TrackPatch } from "../api";
import type { SavingTakeState } from "../hooks/useTelemetry";
import type { Project, TelemetrySnapshot } from "../types";
import { TRACK_COLORS, formatTime } from "../utils/format";
import { TimelineBackdrop } from "./TimelineBackdrop";
import { TimelineRuler } from "./TimelineRuler";
import { TrackRow } from "./TrackRow";

const NO_PEAKS: number[] = [];

interface TrackListProps {
  project: Project;
  telemetry: TelemetrySnapshot;
  isRecordingSession: boolean;
  savingTake: SavingTakeState | null;
  selectedTrackId: string | null;
  fxTarget: "global" | string | null;
  headerWidth: number;
  trackHeight: number;
  compact: boolean;
  timelineZoom: number;
  visibleDuration: number;
  laneWidthPx: number;
  arrangementScrollRef: React.RefObject<HTMLDivElement | null>;
  onHeaderResizeStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResetZoom: () => void;
  onSelectTrack: (trackId: string) => void;
  onOpenTrackFx: (trackId: string) => void;
  onOpenTakeVideo: (trackId: string) => void;
  onToggleTrackFxBypass: (trackId: string) => void;
  onRecordToggle: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: TrackPatch) => void;
  onDeleteTrack: (trackId: string) => void;
  onDeleteTake: (trackId: string, takeId: string) => void;
  onAddTrack: () => void;
  onSeek: (secs: number) => void;
}

export const TrackList: React.FC<TrackListProps> = ({
  project,
  telemetry,
  isRecordingSession,
  savingTake,
  selectedTrackId,
  fxTarget,
  headerWidth,
  trackHeight,
  compact,
  timelineZoom,
  visibleDuration,
  laneWidthPx,
  arrangementScrollRef,
  onHeaderResizeStart,
  onResetZoom,
  onSelectTrack,
  onOpenTrackFx,
  onOpenTakeVideo,
  onToggleTrackFxBypass,
  onRecordToggle,
  onUpdateTrack,
  onDeleteTrack,
  onDeleteTake,
  onAddTrack,
  onSeek,
}) => {
  const [follow, setFollow] = useState(true);
  const x = Math.round((telemetry.playheadSecs / visibleDuration) * laneWidthPx);
  const moving = telemetry.mode === "playing" || isRecordingSession;
  const anySolo = project.tracks.some((t) => t.solo && t.id !== telemetry.recordingTrackId);
  const duration = Math.max(telemetry.totalDurationSecs, telemetry.recordingDurationSecs);
  const headStyle = { transform: `translateX(${x}px)` };
  const showHead = x >= 0 && x < laneWidthPx;

  useLayoutEffect(() => {
    const scroll = arrangementScrollRef.current;
    if (!follow || !moving || !scroll || timelineZoom <= 1) return;
    const width = scroll.clientWidth - headerWidth;
    if (x < scroll.scrollLeft || x >= scroll.scrollLeft + width - 2) {
      scroll.scrollLeft = Math.max(0, x - width * 0.12);
    }
  }, [arrangementScrollRef, follow, moving, timelineZoom, x, headerWidth]);

  return (
    <>
      {/* Full-height draggable column splitter between Track Headers and Waveforms */}
      {!compact && (
        <div
          className="header-col-resizer"
          style={{ left: headerWidth - 2 }}
          onPointerDown={onHeaderResizeStart}
          title="Arrastra para ajustar el ancho de las cabeceras de pista"
        />
      )}

      {/* Single Scroll Container: Sticky Top Ruler + Sticky Left Headers + Synchronized Horizontal Zoom */}
      <div className="arrangement-scroll" ref={arrangementScrollRef}>
        <div
          className={`arrangement-content${isRecordingSession ? " recording" : ""}`}
          style={{ width: headerWidth + laneWidthPx }}
        >
          <div className="timeline-header-row">
            <div className="tracks-sidebar-head">
              <span className="sidebar-count" data-testid="track-count">
                <ListMusic size={15} aria-hidden="true" />
                {project.tracks.length}{" "}
                {project.tracks.length === 1 ? "pista" : "pistas"}
              </span>
              {timelineZoom <= 1 ? (
                <span className="sidebar-duration" title="Duración">
                  {formatTime(duration)}
                </span>
              ) : (
                <div className="timeline-tools">
                  <button
                    className="follow-playhead"
                    aria-label="Seguir cabezal"
                    title="Seguir el cabezal al reproducir o grabar"
                    aria-pressed={follow}
                    onClick={() => setFollow(!follow)}
                  >
                    <AudioLines size={16} />
                  </button>
                  <button
                    className="zoom-reset-chip"
                    onClick={onResetZoom}
                    title="Ajustar toda la línea de tiempo a la ventana"
                  >
                    {Math.round(timelineZoom * 100)}%
                  </button>
                </div>
              )}
            </div>
            <div
              className="timeline-ruler-wrap"
              style={{ width: laneWidthPx, minWidth: laneWidthPx }}
            >
              {showHead && <div className="playhead cap" style={headStyle} aria-hidden="true" />}
              <TimelineRuler
                visibleDuration={visibleDuration}
                bpm={project.bpm}
                beatsPerBar={project.beatsPerBar}
                isRecording={isRecordingSession}
                onSeek={onSeek}
              />
            </div>
          </div>

          <main className="arrangement-area">
            {showHead && <div className="playhead" style={headStyle} aria-hidden="true" />}
            {project.tracks.map((track, idx) => {
              const isRecordingThis =
                isRecordingSession && telemetry.recordingTrackId === track.id;
              const isSavingThis = savingTake?.trackId === track.id;
              return (
                <TrackRow
                  key={track.id}
                  track={track}
                  project={project}
                  index={idx}
                  accentColor={TRACK_COLORS[idx % TRACK_COLORS.length]}
                  inaudible={anySolo ? !track.solo : track.muted}
                  selected={selectedTrackId === track.id}
                  isEditingFx={fxTarget === track.id}
                  isRecordingThis={isRecordingThis}
                  isSavingThis={isSavingThis}
                  anyRecording={isRecordingSession || Boolean(savingTake)}
                  visibleDuration={visibleDuration}
                  laneWidthPx={laneWidthPx}
                  trackHeightPx={trackHeight}
                  compact={compact}
                  recordingDurationSecs={
                    isSavingThis
                      ? savingTake.durationSecs
                      : isRecordingThis
                      ? telemetry.recordingDurationSecs
                      : 0
                  }
                  recordingPeaks={
                    isSavingThis
                      ? savingTake.peaks
                      : isRecordingThis
                      ? telemetry.recordingPeaks
                      : NO_PEAKS
                  }
                  onSelect={onSelectTrack}
                  onOpenTrackFx={onOpenTrackFx}
                  onOpenTakeVideo={onOpenTakeVideo}
                  onToggleTrackFxBypass={onToggleTrackFxBypass}
                  onRecordToggle={onRecordToggle}
                  onUpdate={onUpdateTrack}
                  onDeleteTrack={onDeleteTrack}
                  onDeleteTake={onDeleteTake}
                  onSeek={onSeek}
                />
              );
            })}

            <div className="add-track-row">
              <div className="add-track-sidebar">
                <button
                  className="add-track-dock-btn"
                  data-testid="add-track-btn"
                  onClick={onAddTrack}
                  disabled={isRecordingSession || Boolean(savingTake)}
                  title="Añadir pista (N)"
                >
                  <Plus size={14} />
                  <span>Añadir pista</span>
                </button>
              </div>
              <TimelineBackdrop
                laneWidthPx={laneWidthPx}
                visibleDuration={visibleDuration}
                bpm={project.bpm}
                beatsPerBar={project.beatsPerBar}
                isRecording={isRecordingSession}
                onSeek={onSeek}
              />
            </div>
          </main>
        </div>
      </div>
    </>
  );
};
