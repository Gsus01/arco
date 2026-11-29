export function drawTimelineGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  visibleDuration: number,
  bpm: number,
  beatsPerBar: number
) {
  // Alternating bar background shading
  ctx.fillStyle = "#161618";
  ctx.fillRect(0, 0, w, h);

  const secPerBeat = 60 / Math.max(20, bpm);
  const secPerBar = secPerBeat * Math.max(1, beatsPerBar);
  const pxPerBar = (secPerBar / visibleDuration) * w;

  let barIdx = 0;
  for (let t = 0; t <= visibleDuration; t += secPerBar) {
    const x = (t / visibleDuration) * w;
    if (barIdx % 2 === 1) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.015)";
      ctx.fillRect(x, 0, pxPerBar, h);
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

    // Subtle beat subdivisions when zoomed in
    if (pxPerBar >= 90) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.018)";
      for (let b = 1; b < beatsPerBar; b++) {
        const bx = Math.round(((t + b * secPerBeat) / visibleDuration) * w) + 0.5;
        if (bx > w) break;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, h);
        ctx.stroke();
      }
    }

    barIdx++;
  }
}

export function drawTimelinePlayhead(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  visibleDuration: number,
  playheadSecs: number,
  isRecording: boolean
) {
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
}

export function seekTimelineAt(
  clientX: number,
  canvas: HTMLCanvasElement,
  visibleDuration: number,
  onSeek: (secs: number) => void
) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0) return;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  onSeek(ratio * visibleDuration);
}
