import { drawTimelineGrid, seekTimelineAt } from "./timelineCanvas";
import { useTimelineCanvas } from "./useTimelineCanvas";

interface TimelineBackdropProps {
  laneWidthPx: number;
  visibleDuration: number;
  bpm: number;
  beatsPerBar: number;
  isRecording: boolean;
  onSeek: (secs: number) => void;
}

export function TimelineBackdrop({
  laneWidthPx,
  visibleDuration,
  bpm,
  beatsPerBar,
  isRecording,
  onSeek,
}: TimelineBackdropProps) {
  const canvasRef = useTimelineCanvas(
    (ctx, w, h) => drawTimelineGrid(ctx, w, h, visibleDuration, bpm, beatsPerBar),
    [visibleDuration, bpm, beatsPerBar]
  );

  return (
    <canvas
      ref={canvasRef}
      className="arrangement-backdrop"
      style={{ width: laneWidthPx }}
      onClick={(e) => {
        if (isRecording) return;
        seekTimelineAt(e.clientX, e.currentTarget, visibleDuration, onSeek);
      }}
    />
  );
}
