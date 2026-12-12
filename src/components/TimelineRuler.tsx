import React, { useRef } from "react";
import { useTimelineCanvas } from "./useTimelineCanvas";
import { barStride, seekTimelineAt } from "./timelineCanvas";
import { formatTime } from "../utils/format";

interface TimelineRulerProps {
  visibleDuration: number;
  bpm: number;
  beatsPerBar: number;
  isRecording: boolean;
  onSeek: (secs: number) => void;
}

export const TimelineRuler: React.FC<TimelineRulerProps> = ({
  visibleDuration,
  bpm,
  beatsPerBar,
  isRecording,
  onSeek,
}) => {
  const draggingRef = useRef(false);
  const canvasRef = useTimelineCanvas(
    (ctx, w, h) => {
      ctx.fillStyle = "#191f2a";
      ctx.fillRect(0, 0, w, h);
      const pxPerBeat = (60 / Math.max(20, bpm) / visibleDuration) * w;
      const barSeconds = (60 / Math.max(20, bpm)) * Math.max(1, beatsPerBar);
      const pxPerBar = pxPerBeat * Math.max(1, beatsPerBar);
      const stride = barStride(pxPerBar, 10);
      const labelEvery = barStride(pxPerBar, 55);
      for (let bar = 0; bar * pxPerBar < w; bar += stride) {
        const x = Math.round(bar * pxPerBar);
        const labelled = bar % labelEvery === 0;
        ctx.fillStyle = labelled ? "#596475" : "#374150";
        ctx.fillRect(x, labelled ? 6 : h - 10, 1, labelled ? h - 6 : 10);
        if (labelled) {
          ctx.fillStyle = "#e3eaf5";
          ctx.font = "600 12px system-ui";
          ctx.fillText(String(bar + 1), x + 7, 15);
          ctx.fillStyle = "#a0adbf";
          ctx.font = "10px system-ui";
          if (w - x >= 48) ctx.fillText(formatTime(bar * barSeconds), x + 7, 30);
        }
        if (pxPerBeat >= 10) {
          ctx.fillStyle = "#485363";
          for (let b = 1; b < beatsPerBar; b++) {
            ctx.fillRect(Math.round(x + b * pxPerBeat), h - 5, 1, 5);
          }
        }
      }
    },
    [visibleDuration, bpm, beatsPerBar]
  );

  const seekAtEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isRecording) seekTimelineAt(e.clientX, e.currentTarget, visibleDuration, onSeek);
  };

  return (
    <canvas
      ref={canvasRef}
      className="timeline-ruler-canvas"
      onPointerDown={(e) => {
        if (isRecording || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        draggingRef.current = true;
        seekAtEvent(e);
      }}
      onPointerMove={(e) => {
        if (e.isPrimary && draggingRef.current) seekAtEvent(e);
      }}
      onPointerUp={(e) => {
        if (e.isPrimary && draggingRef.current) {
          e.currentTarget.releasePointerCapture(e.pointerId);
          draggingRef.current = false;
        }
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
      title="Toca o arrastra para mover el cabezal"
    />
  );
};
