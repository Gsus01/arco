import { useRef } from "react";
import { drawTimelineGrid, drawTimelinePlayhead, seekTimelineAt } from "./timelineCanvas";
import { useLayeredCanvas } from "./useLayeredCanvas";

interface TimelineBackdropProps {
  laneWidthPx: number;
  visibleDuration: number;
  playheadSecs: number;
  bpm: number;
  beatsPerBar: number;
  isRecording: boolean;
  onSeek: (secs: number) => void;
}

export function TimelineBackdrop({
  laneWidthPx,
  visibleDuration,
  playheadSecs,
  bpm,
  beatsPerBar,
  isRecording,
  onSeek,
}: TimelineBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useLayeredCanvas(
    canvasRef,
    (ctx, w, h) => drawTimelineGrid(ctx, w, h, visibleDuration, bpm, beatsPerBar),
    [visibleDuration, bpm, beatsPerBar],
    (ctx, w, h) => drawTimelinePlayhead(ctx, w, h, visibleDuration, playheadSecs, isRecording),
    [visibleDuration, playheadSecs, isRecording]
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
