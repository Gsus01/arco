import React from "react";
import { drawTimelineGrid, seekTimelineAt } from "./timelineCanvas";
import { useTimelineCanvas } from "./useTimelineCanvas";

interface WaveformCanvasProps {
  peaks: number[];
  takeLabel: string | null;
  takeDurationSecs: number;
  visibleDuration: number;
  offsetMs: number;
  bpm: number;
  beatsPerBar: number;
  accentColor: string;
  isRecording: boolean;
  isSaving: boolean;
  recordingDurationSecs: number;
  recordingPeaks: number[];
  muted: boolean;
  onSeek: (secs: number) => void;
}

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  peaks,
  takeLabel,
  takeDurationSecs,
  visibleDuration,
  offsetMs,
  bpm,
  beatsPerBar,
  accentColor,
  isRecording,
  isSaving,
  recordingDurationSecs,
  recordingPeaks,
  muted,
  onSeek,
}) => {
  const live = isRecording || isSaving;
  const samples = live ? recordingPeaks : peaks;
  const duration = live ? recordingDurationSecs : takeDurationSecs;
  const color = isSaving ? accentColor : isRecording ? "#ff6874" : muted ? "#8291a6" : accentColor;
  const label = isSaving ? "Guardando…" : isRecording ? "Grabando…" : takeLabel;
  const start = live ? 0 : offsetMs / 1000;
  const canvasRef = useTimelineCanvas(
    (ctx, w, h) => {
      drawTimelineGrid(ctx, w, h, visibleDuration, bpm, beatsPerBar);
      if (!live && (!samples.length || duration <= 0)) return;

      const x = (start / visibleDuration) * w;
      const width = Math.max(live ? 8 : 4, (duration / visibleDuration) * w);
      if (x + width <= 0 || x >= w) return;
      const top = 5;
      const height = h - 2 * top;
      const header = h < 80 ? 16 : 20;
      const waveHeight = height - header;
      const mid = top + header + waveHeight / 2;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x + 0.5, top + 0.5, width - 1, height - 1, 5);
      ctx.strokeStyle = color + "85";
      ctx.stroke();
      ctx.clip();
      ctx.fillStyle = color + "22";
      ctx.fillRect(x, top, width, height);
      ctx.fillStyle = color + "2b";
      ctx.fillRect(x, top, width, header);
      ctx.fillStyle = color;
      if (label && width > 45) {
        ctx.font = "600 11px system-ui";
        ctx.fillText(label, Math.max(x, 0) + 8, top + header / 2 + 4);
      }

      ctx.fillRect(x, Math.floor(mid), width, 1);
      const step = width / samples.length;
      const barWidth = Math.max(1, step - Math.min(1, step * 0.15));
      for (let i = 0; i < samples.length; i++) {
        const px = x + i * step;
        if (px > w) break;
        if (px + step < 0) continue;
        const half = samples[i] * waveHeight * 0.46;
        ctx.fillRect(px, mid - half, barWidth, half * 2);
      }
      ctx.restore();
    },
    [visibleDuration, bpm, beatsPerBar, live, samples, duration, color, label, start]
  );

  return (
    <canvas
      ref={canvasRef}
      className="waveform-canvas"
      onClick={(e) => {
        if (!live) seekTimelineAt(e.clientX, e.currentTarget, visibleDuration, onSeek);
      }}
    />
  );
};
