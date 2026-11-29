import { useEffect, useRef, useState, type RefObject } from "react";

interface CanvasGeometry {
  /** CSS size of the canvas (drawing coordinates). */
  w: number;
  h: number;
  /** CSS px -> backing-store px. */
  scaleX: number;
  scaleY: number;
  pxW: number;
  pxH: number;
}

function measureCanvas(canvas: HTMLCanvasElement): CanvasGeometry | null {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const rect = canvas.getBoundingClientRect();
  if (w <= 0 || h <= 0 || rect.width <= 0 || rect.height <= 0) return null;

  const dpr = window.devicePixelRatio || 1;
  const scaleX = Math.min((rect.width * dpr) / w, Math.max(1, 14000 / w));
  const scaleY = Math.min((rect.height * dpr) / h, Math.max(1, 2000 / h));
  return {
    w,
    h,
    scaleX,
    scaleY,
    pxW: Math.max(1, Math.round(w * scaleX)),
    pxH: Math.max(1, Math.round(h * scaleY)),
  };
}

/** Assigning width/height reallocates (and clears) the backing store, so only do it on change. */
function ensureCanvasSize(canvas: HTMLCanvasElement, pxW: number, pxH: number) {
  if (canvas.width !== pxW) canvas.width = pxW;
  if (canvas.height !== pxH) canvas.height = pxH;
}

type DrawFn = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

/**
 * Two-layer canvas rendering: `drawStatic` (grid, waveform...) is rendered into a cached
 * offscreen layer only when `staticDeps` change; `drawOverlay` (the playhead) is redrawn
 * on top of a copy of that layer whenever `overlayDeps` change. The visible result is the
 * same as redrawing everything, without re-rendering the whole lane ~30 times a second.
 */
export function useLayeredCanvas(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  drawStatic: DrawFn,
  staticDeps: readonly unknown[],
  drawOverlay: DrawFn,
  overlayDeps: readonly unknown[]
) {
  const layerRef = useRef<HTMLCanvasElement | null>(null);
  const geomRef = useRef<CanvasGeometry | null>(null);
  const overlayRef = useRef(drawOverlay);
  overlayRef.current = drawOverlay;
  const [sizeTick, setSizeTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => setSizeTick((t) => t + 1));
    try {
      // Also fires on UI zoom / DPI changes, which leave the CSS box untouched.
      ro.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      ro.observe(canvas);
    }
    return () => ro.disconnect();
  }, [canvasRef]);

  const composite = () => {
    const canvas = canvasRef.current;
    const layer = layerRef.current;
    const geom = geomRef.current;
    if (!canvas || !layer || !geom) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ensureCanvasSize(canvas, geom.pxW, geom.pxH);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, geom.pxW, geom.pxH);
    ctx.drawImage(layer, 0, 0);
    ctx.setTransform(geom.scaleX, 0, 0, geom.scaleY, 0, 0);
    overlayRef.current(ctx, geom.w, geom.h);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const geom = measureCanvas(canvas);
    if (!geom) return;
    const layer = layerRef.current ?? document.createElement("canvas");
    layerRef.current = layer;
    ensureCanvasSize(layer, geom.pxW, geom.pxH);
    const ctx = layer.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, geom.pxW, geom.pxH);
    ctx.setTransform(geom.scaleX, 0, 0, geom.scaleY, 0, 0);
    drawStatic(ctx, geom.w, geom.h);
    geomRef.current = geom;
    composite();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...staticDeps, sizeTick]);

  useEffect(() => {
    composite();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, overlayDeps);
}
