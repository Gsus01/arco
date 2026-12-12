/** Keep divisions aligned on powers of two even on a phone or a long recording. */
export function barStride(pxPerBar: number, minSpacing: number) {
  return 2 ** Math.max(0, Math.ceil(Math.log2(minSpacing / pxPerBar)));
}

export function drawTimelineGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  visibleDuration: number,
  bpm: number,
  beatsPerBar: number
) {
  ctx.fillStyle = "#10151e";
  ctx.fillRect(0, 0, w, h);

  const secPerBeat = 60 / Math.max(20, bpm);
  const secPerBar = secPerBeat * Math.max(1, beatsPerBar);
  const pxPerBar = (secPerBar / visibleDuration) * w;

  const stride = barStride(pxPerBar, 10);
  for (let bar = 0; bar * pxPerBar < w; bar += stride) {
    const x = bar * pxPerBar;
    if ((bar / stride) % 2 === 1) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.015)";
      ctx.fillRect(x, 0, pxPerBar * stride, h);
    }
    ctx.strokeStyle =
      (bar / stride) % 4 === 0
        ? "rgba(255, 255, 255, 0.12)"
        : "rgba(255, 255, 255, 0.065)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, h);
    ctx.stroke();

    // Subtle beat subdivisions when zoomed in
    if (pxPerBar >= 90) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.037)";
      for (let b = 1; b < beatsPerBar; b++) {
        const bx = Math.round(x + (b * pxPerBar) / beatsPerBar) + 0.5;
        if (bx > w) break;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, h);
        ctx.stroke();
      }
    }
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
