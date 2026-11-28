import React, { useEffect, useRef, useState } from "react";

interface TimelineRulerProps {
  visibleDuration: number;
  playheadSecs: number;
  bpm: number;
  beatsPerBar: number;
  isRecording: boolean;
  onSeek: (secs: number) => void;
}

function formatMiniTime(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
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
  const [sizeTick, setSizeTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => setSizeTick((t) => t + 1));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const rect = canvas.getBoundingClientRect();
    if (w <= 0 || h <= 0 || rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const scaleX = Math.min((rect.width * dpr) / w, Math.max(1, 14000 / w));
    const scaleY = Math.min((rect.height * dpr) / h, Math.max(1, 2000 / h));

    canvas.width = Math.max(1, Math.round(w * scaleX));
    canvas.height = Math.max(1, Math.round(h * scaleY));
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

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
      ctx.strokeStyle = "rgba(255,255,255,0.24)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, h - 10);
      ctx.lineTo(x, h);
      ctx.stroke();

      if (barIdx % labelEvery === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.68)";
        const barLabel =
          pxPerBar >= 150 ? `${barIdx + 1} (${formatMiniTime(t)})` : `${barIdx + 1}`;
        ctx.fillText(barLabel, x + 4, 11);
      }

      // Beat minor ticks (and beat numbers when zoomed in deeply)
      if (pxPerBar >= 44) {
        for (let b = 1; b < beatsPerBar; b++) {
          const bt = t + b * secPerBeat;
          if (bt > visibleDuration) break;
          const bx = Math.round((bt / visibleDuration) * w) + 0.5;
          ctx.strokeStyle = "rgba(255,255,255,0.11)";
          ctx.beginPath();
          ctx.moveTo(bx, h - 6);
          ctx.lineTo(bx, h);
          ctx.stroke();

          if (pxPerBar >= 165) {
            ctx.fillStyle = "rgba(255,255,255,0.3)";
            ctx.fillText(`${barIdx + 1}.${b + 1}`, bx + 3, 11);
          }

          // Half-beat subdivisions at very high zoom
          if (pxPerBar >= 260) {
            const halfX = Math.round(((bt - secPerBeat * 0.5) / visibleDuration) * w) + 0.5;
            ctx.strokeStyle = "rgba(255,255,255,0.05)";
            ctx.beginPath();
            ctx.moveTo(halfX, h - 3);
            ctx.lineTo(halfX, h);
            ctx.stroke();
          }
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
  }, [visibleDuration, playheadSecs, bpm, beatsPerBar, isRecording, sizeTick]);

  const seekAtEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isRecording) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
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
