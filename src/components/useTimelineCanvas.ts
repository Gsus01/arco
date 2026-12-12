import { useEffectEvent, useLayoutEffect, useRef, type DependencyList } from "react";

/** The playhead moves independently. Paint a lane only when its data or size changes. */
export function useTimelineCanvas(
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void,
  deps: DependencyList
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const paint = useEffectEvent(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    // Bound the backing store even when the zoomed CSS width exceeds the GPU limit.
    const width = Math.min(14000, Math.round(rect.width * dpr));
    const height = Math.min(2000, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
    draw(ctx, w, h);
  });
  useLayoutEffect(() => paint(), deps);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const observer = new ResizeObserver(paint);
    try {
      observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(canvas);
    }
    return () => observer.disconnect();
  }, []);
  return ref;
}
