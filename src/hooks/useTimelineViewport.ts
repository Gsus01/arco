import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../types";
import type { SavingTakeState } from "./useTelemetry";

interface UseTimelineViewportOptions {
  project: Project | null;
  totalDurationSecs: number;
  recordingDurationSecs: number;
  savingTake: SavingTakeState | null;
  headerWidth: number;
  setHeaderWidth: (width: number) => void;
  uiScale: number;
}

/** Narrowest lane at 100% zoom (a phone leaves ~200 px beside the compact headers). */
const MIN_LANE_WIDTH = 160;

export function useTimelineViewport({
  project,
  totalDurationSecs,
  recordingDurationSecs,
  savingTake,
  headerWidth,
  setHeaderWidth,
  uiScale,
}: UseTimelineViewportOptions) {
  const [timelineZoom, setTimelineZoom] = useState<number>(1.0);
  const [stageWidth, setStageWidth] = useState<number>(960);
  const arrangementScrollRef = useRef<HTMLDivElement | null>(null);

  const headerWidthRef = useRef(headerWidth);
  headerWidthRef.current = headerWidth;
  const timelineZoomRef = useRef(timelineZoom);
  timelineZoomRef.current = timelineZoom;
  const uiScaleRef = useRef(uiScale);
  uiScaleRef.current = uiScale;

  const hasProject = project !== null;

  // Observe arrangement scroll container width for exact 1:1 horizontal zoom sizing
  useEffect(() => {
    const el = arrangementScrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setStageWidth(el.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasProject]);

  // Ctrl+Wheel / pinch zoom anchored at a screen x, plus Shift+Wheel horizontal scroll
  useEffect(() => {
    const el = arrangementScrollRef.current;
    if (!el) return;

    const zoomAt = (clientX: number, nextZoom: (prev: number) => number) => {
      const rect = el.getBoundingClientRect();
      const curHeaderW = headerWidthRef.current;
      const cursorX = (clientX - rect.left) / uiScaleRef.current;
      setTimelineZoom((prev) => {
        const next = Math.max(1, Math.min(12, Math.round(nextZoom(prev) * 100) / 100));
        const oldLane = Math.max(MIN_LANE_WIDTH, el.clientWidth - curHeaderW) * prev;
        const newLane = Math.max(MIN_LANE_WIDTH, el.clientWidth - curHeaderW) * next;
        const laneCursor = Math.max(0, cursorX - curHeaderW);
        const frac = oldLane > 0 ? (el.scrollLeft + laneCursor) / oldLane : 0;
        window.requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, frac * newLane - laneCursor);
        });
        return next;
      });
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        zoomAt(e.clientX, (prev) => prev * factor);
      } else if (e.shiftKey && timelineZoomRef.current > 1) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };

    // Two-finger pinch zooms the timeline; one finger keeps native scrolling
    // (`touch-action: pan-x pan-y` on the container disables page pinch-zoom).
    let pinch: { spread: number; zoom: number } | null = null;
    const spreadOf = (t: TouchList) =>
      Math.max(1, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY));
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { spread: spreadOf(e.touches), zoom: timelineZoomRef.current };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const { spread, zoom } = pinch;
      const ratio = spreadOf(e.touches) / spread;
      zoomAt((e.touches[0].clientX + e.touches[1].clientX) / 2, () => zoom * ratio);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [hasProject]);

  const maxTake = useMemo(() => project?.tracks.reduce((acc, track) => {
    const active = track.takes.find((t) => t.id === track.activeTakeId);
    return Math.max(acc, (active?.durationSecs ?? 0) + track.offsetMs / 1000);
  }, 0) ?? 0, [project]);

  // Grow in steps so a live take doesn't rescale and repaint every other lane at 30 Hz.
  const recorded = Math.max(recordingDurationSecs, savingTake?.durationSecs ?? 0);
  const visibleDuration = Math.max(
    16,
    Math.max(totalDurationSecs, maxTake) * 1.12,
    Math.ceil(recorded / 8) * 8
  );

  const baseLaneWidth = Math.max(MIN_LANE_WIDTH, stageWidth - headerWidth);
  const laneWidthPx = Math.round(baseLaneWidth * timelineZoom);

  const adjustTimelineZoom = useCallback((factor: number) => {
    const el = arrangementScrollRef.current;
    const curHeaderW = headerWidthRef.current;
    setTimelineZoom((prev) => {
      const next = Math.max(1, Math.min(12, Math.round(prev * factor * 100) / 100));
      if (el) {
        const base = Math.max(MIN_LANE_WIDTH, el.clientWidth - curHeaderW);
        const centerOffset = base * 0.5;
        const frac = (el.scrollLeft + centerOffset) / (base * prev);
        window.requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, frac * (base * next) - centerOffset);
        });
      }
      return next;
    });
  }, []);

  const resetTimelineZoom = useCallback(() => {
    setTimelineZoom(1);
  }, []);

  const handleHeaderResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = headerWidthRef.current;
      const scale = uiScaleRef.current;
      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / scale;
        setHeaderWidth(Math.round(Math.max(232, Math.min(380, startW + dx))));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        document.body.style.cursor = "";
      };
      document.body.style.cursor = "col-resize";
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [setHeaderWidth]
  );

  return {
    arrangementScrollRef,
    timelineZoom,
    visibleDuration,
    laneWidthPx,
    adjustTimelineZoom,
    resetTimelineZoom,
    handleHeaderResizeStart,
  };
}
