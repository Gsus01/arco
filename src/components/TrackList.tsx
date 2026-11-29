import React from "react";
import { Plus } from "lucide-react";
import type { TrackPatch } from "../api";
import type { SavingTakeState } from "../hooks/useTelemetry";
import type { Project, TelemetrySnapshot } from "../types";
import { TRACK_COLORS } from "../utils/format";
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
          className="arrangement-content"
          style={{ width: headerWidth + laneWidthPx }}
        >
          <div className="timeline-header-row">
            <div className="tracks-sidebar-head">
              <span className="sidebar-count" data-testid="track-count">
                {project.tracks.length}{" "}
                {project.tracks.length === 1 ? "pista" : "pistas"}
              </span>
              {timelineZoom > 1.02 && (
                <button
                  className="zoom-reset-chip"
                  onClick={onResetZoom}
                  title="Ajustar toda la línea de tiempo a la ventana"
                >
                  {Math.round(timelineZoom * 100)}%
                </button>
              )}
            </div>
            <div
              className="timeline-ruler-wrap"
              style={{ width: laneWidthPx, minWidth: laneWidthPx }}
            >
              <TimelineRuler
                visibleDuration={visibleDuration}
                playheadSecs={telemetry.playheadSecs}
                bpm={project.bpm}
                beatsPerBar={project.beatsPerBar}
                isRecording={isRecordingSession}
                onSeek={onSeek}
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
                  project={project}
                  index={idx}
                  accentColor={TRACK_COLORS[idx % TRACK_COLORS.length]}
                  selected={selectedTrackId === track.id}
                  isEditingFx={fxTarget === track.id}
                  isRecordingThis={isRecordingThis}
                  isSavingThis={isSavingThis}
                  anyRecording={isRecordingSession || Boolean(savingTake)}
                  playheadSecs={telemetry.playheadSecs}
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
                  bpm={project.bpm}
                  beatsPerBar={project.beatsPerBar}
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
                  disabled={isRecordingSession}
                  title="Añadir pista (N)"
                >
                  <Plus size={14} />
                  <span>Añadir pista</span>
                </button>
              </div>
              <TimelineBackdrop
                laneWidthPx={laneWidthPx}
                visibleDuration={visibleDuration}
                playheadSecs={telemetry.playheadSecs}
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
