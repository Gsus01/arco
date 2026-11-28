import React, { useEffect, useRef } from "react";

interface WaveformCanvasProps {
  peaks: number[];
  takeLabel: string | null;
  takeDurationSecs: number;
  visibleDuration: number;
  playheadSecs: number;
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

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  peaks,
  takeLabel,
  takeDurationSecs,
  visibleDuration,
  playheadSecs,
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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

    // Alternating bar background shading (Logic-inspired subtle cadence)
    ctx.fillStyle = "#161618";
    ctx.fillRect(0, 0, w, h);

    const secPerBar = (60 / Math.max(20, bpm)) * Math.max(1, beatsPerBar);
    let barIdx = 0;
    for (let t = 0; t <= visibleDuration; t += secPerBar) {
      const x = (t / visibleDuration) * w;
      const barW = (secPerBar / visibleDuration) * w;
      if (barIdx % 2 === 1) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.015)";
        ctx.fillRect(x, 0, barW, h);
      }
      ctx.strokeStyle =
        barIdx % 4 === 0
          ? "rgba(255, 255, 255, 0.075)"
          : "rgba(255, 255, 255, 0.032)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, h);
      ctx.stroke();
      barIdx++;
    }

    // Active audio region
    if (peaks.length > 0 && takeDurationSecs > 0 && !isRecording && !isSaving) {
      const offsetSecs = offsetMs / 1000;
      const startX = (offsetSecs / visibleDuration) * w;
      const clipWidth = Math.max(4, (takeDurationSecs / visibleDuration) * w);
      const rx = Math.max(0, startX);
      const ry = 5;
      const rh = h - 10;
      const headerH = 16;
      const waveTop = ry + headerH;
      const waveH = rh - headerH;
      const midY = waveTop + waveH / 2;

      const regionColor = muted ? "#52525b" : accentColor;

      // Region container
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(rx, ry, clipWidth, rh, 4);
      ctx.clip();

      // Region body fill
      ctx.fillStyle = hexToRgba(regionColor, muted ? 0.14 : 0.22);
      ctx.fillRect(rx, ry, clipWidth, rh);

      // Region top header strip
      ctx.fillStyle = hexToRgba(regionColor, muted ? 0.28 : 0.55);
      ctx.fillRect(rx, ry, clipWidth, headerH);

      if (takeLabel && clipWidth > 44) {
        ctx.fillStyle = muted ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.92)";
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(takeLabel, rx + 6, ry + 11.5);
      }

      // Center zero line inside region
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx, midY);
      ctx.lineTo(rx + clipWidth, midY);
      ctx.stroke();

      // Crisp waveform bars
      ctx.fillStyle = muted ? "rgba(212, 212, 216, 0.45)" : "rgba(250, 250, 250, 0.88)";
      const stepPx = clipWidth / peaks.length;
      const drawW = Math.max(1, stepPx * 0.85);
      for (let i = 0; i < peaks.length; i++) {
        const x = startX + i * stepPx;
        if (x < -2 || x > w + 2) continue;
        const amp = Math.max(0.025, peaks[i]);
        const halfH = amp * (waveH * 0.44);
        ctx.fillRect(x, midY - halfH, drawW, halfH * 2);
      }

      ctx.restore();

      // Crisp region outline
      ctx.strokeStyle = hexToRgba(regionColor, muted ? 0.35 : 0.72);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(rx + 0.5, ry + 0.5, Math.max(2, clipWidth - 1), rh - 1, 4);
      ctx.stroke();
    }

    // Live recording region (or seamless saving transition holding live peaks)
    if (isRecording || isSaving) {
      const recW = Math.max(8, (Math.max(0, recordingDurationSecs) / visibleDuration) * w);
      const ry = 5;
      const rh = h - 10;
      const headerH = 16;
      const waveTop = ry + headerH;
      const waveH = rh - headerH;
      const midY = waveTop + waveH / 2;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(0.5, ry + 0.5, recW, rh - 1, 4);
      ctx.clip();

      ctx.fillStyle = isSaving
        ? hexToRgba(accentColor, 0.2)
        : "rgba(220, 38, 38, 0.22)";
      ctx.fillRect(0, ry, recW, rh);

      ctx.fillStyle = isSaving
        ? hexToRgba(accentColor, 0.52)
        : "rgba(239, 68, 68, 0.72)";
      ctx.fillRect(0, ry, recW, headerH);

      if (recW > 56) {
        ctx.fillStyle = "#fff";
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(isSaving ? "Guardando..." : "Grabando...", 6, ry + 11.5);
      }

      // Center zero line
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(recW, midY);
      ctx.stroke();

      // Live real-time waveform bars
      if (recordingPeaks.length > 0) {
        ctx.fillStyle = isSaving
          ? "rgba(250, 250, 250, 0.82)"
          : "rgba(254, 226, 226, 0.92)";
        const stepPx = recW / recordingPeaks.length;
        const drawW = Math.max(1.2, stepPx * 0.85);
        for (let i = 0; i < recordingPeaks.length; i++) {
          const x = i * stepPx;
          if (x > w + 2) break;
          const amp = Math.max(0.025, recordingPeaks[i]);
          const halfH = amp * (waveH * 0.44);
          ctx.fillRect(x, midY - halfH, drawW, halfH * 2);
        }
      }

      ctx.restore();

      ctx.strokeStyle = isSaving ? hexToRgba(accentColor, 0.7) : "#ef4444";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(0.5, ry + 0.5, recW, rh - 1, 4);
      ctx.stroke();
    }

    // Continuous playhead hairline
    if (playheadSecs >= 0) {
      const px = Math.round((playheadSecs / visibleDuration) * w) + 0.5;
      ctx.strokeStyle = isRecording ? "#ef4444" : "rgba(244, 244, 245, 0.9)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }, [
    peaks,
    takeLabel,
    takeDurationSecs,
    visibleDuration,
    playheadSecs,
    offsetMs,
    bpm,
    beatsPerBar,
    accentColor,
    isRecording,
    isSaving,
    recordingDurationSecs,
    recordingPeaks,
    muted,
  ]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isRecording) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * visibleDuration);
  };

  return (
    <canvas
      ref={canvasRef}
      className="waveform-canvas"
      onClick={handleClick}
    />
  );
};
