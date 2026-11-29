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

  // Mouse-anchored Ctrl+Wheel timeline zoom & Shift+Wheel horizontal scroll
  useEffect(() => {
    const el = arrangementScrollRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const curHeaderW = headerWidthRef.current;
        const cursorX = (e.clientX - rect.left) / uiScaleRef.current;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;

        setTimelineZoom((prev) => {
          const next = Math.max(1, Math.min(12, Math.round(prev * factor * 100) / 100));
          const oldLane = Math.max(260, el.clientWidth - curHeaderW) * prev;
          const newLane = Math.max(260, el.clientWidth - curHeaderW) * next;
          const laneCursor = Math.max(0, cursorX - curHeaderW);
          const frac = oldLane > 0 ? (el.scrollLeft + laneCursor) / oldLane : 0;
          window.requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, frac * newLane - laneCursor);
          });
          return next;
        });
      } else if (e.shiftKey && timelineZoomRef.current > 1) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasProject]);

  const visibleDuration = useMemo(() => {
    const maxTake =
      project?.tracks.reduce((acc, tr) => {
        const active = tr.takes.find((t) => t.id === tr.activeTakeId);
        return Math.max(acc, active?.durationSecs ?? 0);
      }, 0) ?? 0;
    const raw = Math.max(
      totalDurationSecs,
      maxTake,
      recordingDurationSecs,
      savingTake?.durationSecs ?? 0,
      16
    );
    return raw > 16 ? raw * 1.12 : 16;
  }, [project, totalDurationSecs, recordingDurationSecs, savingTake]);

  const baseLaneWidth = Math.max(260, stageWidth - headerWidth);
  const laneWidthPx = Math.round(baseLaneWidth * timelineZoom);

  const adjustTimelineZoom = useCallback((factor: number) => {
    const el = arrangementScrollRef.current;
    const curHeaderW = headerWidthRef.current;
    setTimelineZoom((prev) => {
      const next = Math.max(1, Math.min(12, Math.round(prev * factor * 100) / 100));
      if (el) {
        const base = Math.max(260, el.clientWidth - curHeaderW);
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
