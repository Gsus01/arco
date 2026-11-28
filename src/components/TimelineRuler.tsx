import React, { useEffect, useRef } from "react";

interface TimelineRulerProps {
  visibleDuration: number;
  playheadSecs: number;
  bpm: number;
  beatsPerBar: number;
  isRecording: boolean;
  onSeek: (secs: number) => void;
}

export const TimelineRuler: React.FC<TimelineRulerProps> = ({
  visibleDuration,
  playheadSecs,
  bpm,
  beatsPerBar,
  isRecording,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;

    ctx.fillStyle = "#1d1d20";
    ctx.fillRect(0, 0, w, h);

    const secPerBeat = 60 / Math.max(20, bpm);
    const secPerBar = secPerBeat * Math.max(1, beatsPerBar);
    const pxPerBar = (secPerBar / visibleDuration) * w;
    const labelEvery = pxPerBar < 26 ? 4 : pxPerBar < 48 ? 2 : 1;

    ctx.font = "10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    let barIdx = 0;
    for (let t = 0; t <= visibleDuration; t += secPerBar) {
      const x = Math.round((t / visibleDuration) * w) + 0.5;
      // Bar tick
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, h - 10);
      ctx.lineTo(x, h);
      ctx.stroke();

      if (barIdx % labelEvery === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.62)";
        ctx.fillText(`${barIdx + 1}`, x + 4, 11);
      }

      // Beat minor ticks if wide enough
      if (pxPerBar >= 52) {
        ctx.strokeStyle = "rgba(255,255,255,0.09)";
        for (let b = 1; b < beatsPerBar; b++) {
          const bx = Math.round(((t + b * secPerBeat) / visibleDuration) * w) + 0.5;
          if (bx > w) break;
          ctx.beginPath();
          ctx.moveTo(bx, h - 5);
          ctx.lineTo(bx, h);
          ctx.stroke();
        }
      }
      barIdx++;
    }

    // Playhead cap triangle
    if (playheadSecs >= 0) {
      const px = (playheadSecs / visibleDuration) * w;
      ctx.fillStyle = isRecording ? "#ef4444" : "#e5e7eb";
      ctx.beginPath();
      ctx.moveTo(px - 5, 2);
      ctx.lineTo(px + 5, 2);
      ctx.lineTo(px + 5, 10);
      ctx.lineTo(px, 16);
      ctx.lineTo(px - 5, 10);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = isRecording ? "#ef4444" : "#e5e7eb";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 15);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }, [visibleDuration, playheadSecs, bpm, beatsPerBar, isRecording]);

  const seekAtEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isRecording) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * visibleDuration);
  };

  return (
    <canvas
      ref={canvasRef}
      className="timeline-ruler-canvas"
      onPointerDown={(e) => {
        if (isRecording) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        draggingRef.current = true;
        seekAtEvent(e);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) seekAtEvent(e);
      }}
      onPointerUp={(e) => {
        if (draggingRef.current) {
          e.currentTarget.releasePointerCapture(e.pointerId);
          draggingRef.current = false;
        }
      }}
      title="Haz clic o arrastra para mover el cabezal"
    />
  );
};
