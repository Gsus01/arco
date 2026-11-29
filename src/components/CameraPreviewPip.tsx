import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Minimize2, Video } from "lucide-react";
import type { CameraController } from "../hooks/useCamera";
import { readNumberPref, writePref } from "../platform/storage";
import { computeSafeFrame } from "../utils/videoLayout";

const WIDTH_PREF = "arco.cameraPipWidth";
const MIN_WIDTH = 140;
const MAX_WIDTH = 640;
const HEIGHT_PER_WIDTH = 9 / 16;

interface CameraPreviewPipProps {
  camera: CameraController;
  framingAspect?: number | null;
  isRecordingSession: boolean;
  uiScale: number;
}

export const CameraPreviewPip: React.FC<CameraPreviewPipProps> = React.memo(
  ({ camera, framingAspect, isRecordingSession, uiScale }) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const cardRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      startWidth: number;
      width: number;
    } | null>(null);
    const [preferredWidth, setPreferredWidth] = useState(() =>
      readNumberPref(WIDTH_PREF, 0, MIN_WIDTH, MAX_WIDTH)
    );
    const [dragWidth, setDragWidth] = useState<number | null>(null);
    const [bounds, setBounds] = useState({ maxWidth: MAX_WIDTH, defaultWidth: 220 });
    const [videoSize, setVideoSize] = useState<{ stream: MediaStream; aspect: number } | null>(null);
    const visible = camera.enabled && camera.showPreview;

    useLayoutEffect(() => {
      const card = cardRef.current;
      const stage = card?.parentElement;
      if (!card || !stage) return;

      const measure = () => {
        const maxWidth = Math.max(
          0,
          Math.min(MAX_WIDTH, stage.clientWidth - 24, Math.floor((stage.clientHeight - 24) / HEIGHT_PER_WIDTH))
        );
        const defaultWidth = parseFloat(
          getComputedStyle(card).getPropertyValue("--camera-pip-default-width")
        ) || 220;
        setBounds((prev) =>
          prev.maxWidth === maxWidth && prev.defaultWidth === defaultWidth
            ? prev
            : { maxWidth, defaultWidth }
        );
      };

      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(stage);
      window.addEventListener("resize", measure);
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", measure);
      };
    }, [visible, uiScale]);

    useEffect(() => {
      if (!visible) {
        dragRef.current = null;
        setDragWidth(null);
      }
    }, [visible]);

    useEffect(() => {
      const el = videoRef.current;
      if (!el) return;
      const stream = camera.stream;
      const updateVideoSize = () => {
        if (stream && el.videoWidth > 0 && el.videoHeight > 0) {
          const aspect = el.videoWidth / el.videoHeight;
          setVideoSize((prev) => prev?.stream === stream && prev.aspect === aspect
            ? prev
            : { stream, aspect });
        }
      };
      el.addEventListener("loadedmetadata", updateVideoSize);
      el.addEventListener("resize", updateVideoSize);
      el.srcObject = stream;
      if (stream) {
        void el.play().catch(() => {});
      }
      return () => {
        el.removeEventListener("loadedmetadata", updateVideoSize);
        el.removeEventListener("resize", updateVideoSize);
        el.srcObject = null;
      };
    }, [camera.stream, visible]);

    const { maxWidth, defaultWidth } = bounds;
    const minWidth = Math.min(MIN_WIDTH, maxWidth);
    const customWidth = dragWidth ?? preferredWidth;
    const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));
    const width = clampWidth(customWidth || defaultWidth);

    const saveWidth = (nextWidth: number) => {
      setPreferredWidth(nextWidth);
      writePref(WIDTH_PREF, String(nextWidth));
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || dragRef.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWidth: width,
        width,
      };
    };

    const resizeFromPointer = (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = (drag.startX - event.clientX) / uiScale;
      const dy = (drag.startY - event.clientY) / uiScale;
      // Project the pointer movement onto the fixed-aspect diagonal.
      const delta = (dx + dy * HEIGHT_PER_WIDTH) / (1 + HEIGHT_PER_WIDTH ** 2);
      drag.width = clampWidth(drag.startWidth + delta);
      setDragWidth(drag.width);
    };

    const finishResize = (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.type === "pointerup" && drag.width !== drag.startWidth) {
        saveWidth(clampWidth(drag.width));
      }
      dragRef.current = null;
      setDragWidth(null);
    };

    if (!camera.enabled) return null;

    if (!camera.showPreview) {
      return (
        <button
          type="button"
          className={`camera-pip-pill ${isRecordingSession ? "recording" : ""}`}
          data-testid="camera-preview-restore"
          onClick={() => camera.setShowPreview(true)}
          title="Mostrar vista previa de cámara"
        >
          <Video size={13} />
          <span>{isRecordingSession ? "REC Vídeo" : "Cámara activa"}</span>
        </button>
      );
    }

    const activeCameraLabel =
      camera.cameras.find((c) => c.id === camera.selectedCameraId)?.label ?? "Cámara";
    const sourceAspect = videoSize?.stream === camera.stream ? videoSize.aspect : 1 / HEIGHT_PER_WIDTH;
    const safeFrame = framingAspect ? computeSafeFrame(sourceAspect, framingAspect) : null;

    return (
      <div
        ref={cardRef}
        className={`camera-pip-card ${isRecordingSession ? "recording" : ""}`}
        data-testid="camera-preview"
        aria-label="Vista previa de cámara"
        style={{ width: customWidth ? width : undefined, maxWidth }}
      >
        <div className={`camera-pip-viewport${safeFrame ? " framed" : ""}`}>
          {camera.stream ? (
            <video
              ref={videoRef}
              className={`camera-pip-video ${camera.mirrored ? "mirrored" : ""}`}
              autoPlay
              playsInline
              muted
            />
          ) : (
            <div
              className={`camera-pip-mock ${camera.mirrored ? "mirrored" : ""}`}
              data-testid="camera-preview-mock"
            >
              <div className="camera-pip-grid-guide" />
              <Video size={22} className="camera-pip-mock-icon" />
              <span className="camera-pip-mock-label">{activeCameraLabel}</span>
            </div>
          )}

          {safeFrame && (
            <div
              className="camera-framing-source"
              aria-hidden="true"
              style={{
                width: `min(100%, ${100 * sourceAspect}cqh)`,
                height: `min(100%, ${100 / sourceAspect}cqw)`,
              }}
            >
              <div
                className="camera-framing-mask"
                data-testid="camera-framing-mask"
                style={{
                  width: `${safeFrame.widthPct}%`,
                  height: `${safeFrame.heightPct}%`,
                  left: `${safeFrame.leftPct}%`,
                  top: `${safeFrame.topPct}%`,
                }}
              />
            </div>
          )}

          <div
            className="camera-pip-resize"
            data-testid="camera-pip-resize"
            role="slider"
            tabIndex={0}
            aria-label="Tamaño de vista previa"
            aria-valuemin={minWidth}
            aria-valuemax={maxWidth}
            aria-valuenow={width}
            onPointerDown={handlePointerDown}
            onPointerMove={resizeFromPointer}
            onPointerUp={finishResize}
            onPointerCancel={finishResize}
            onLostPointerCapture={finishResize}
            onKeyDown={(event) => {
              let nextWidth: number;
              switch (event.key) {
                case "ArrowUp":
                case "ArrowRight":
                  nextWidth = width + 10;
                  break;
                case "ArrowDown":
                case "ArrowLeft":
                  nextWidth = width - 10;
                  break;
                case "Home":
                  nextWidth = minWidth;
                  break;
                case "End":
                  nextWidth = maxWidth;
                  break;
                default:
                  return;
              }
              event.preventDefault();
              event.stopPropagation();
              const next = clampWidth(nextWidth);
              if (next !== width) saveWidth(next);
            }}
          />
          <button
            type="button"
            className="camera-pip-btn"
            data-testid="camera-pip-minimize"
            onClick={() => camera.setShowPreview(false)}
            aria-label="Ocultar vista previa"
            title="Minimizar vista previa"
          >
            <Minimize2 size={12} />
          </button>
          <span className={`camera-pip-badge ${isRecordingSession ? "rec" : ""}`}>
            <span className="camera-pip-dot" />
            {isRecordingSession ? "REC" : "LIVE"}
          </span>
        </div>
      </div>
    );
  }
);
