import React, { useEffect, useRef } from "react";
import { FlipHorizontal2, Minimize2, Video } from "lucide-react";
import type { CameraController } from "../hooks/useCamera";

interface CameraPreviewPipProps {
  camera: CameraController;
  isRecordingSession: boolean;
}

export const CameraPreviewPip: React.FC<CameraPreviewPipProps> = React.memo(
  ({ camera, isRecordingSession }) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);

    useEffect(() => {
      const el = videoRef.current;
      if (!el) return;
      el.srcObject = camera.stream;
      if (camera.stream) {
        void el.play().catch(() => {});
      }
      return () => {
        el.srcObject = null;
      };
    }, [camera.stream]);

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

    return (
      <div
        className={`camera-pip-card ${isRecordingSession ? "recording" : ""}`}
        data-testid="camera-preview"
        aria-label="Vista previa de cámara"
      >
        <div className="camera-pip-viewport">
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

          <div className="camera-pip-overlay-top">
            <span className={`camera-pip-badge ${isRecordingSession ? "rec" : ""}`}>
              <span className="camera-pip-dot" />
              {isRecordingSession ? "REC" : "LIVE"}
            </span>
            <div className="camera-pip-actions">
              {!isRecordingSession && (
                <button
                  type="button"
                  className={`camera-pip-btn ${camera.mirrored ? "active" : ""}`}
                  data-testid="camera-pip-mirror"
                  onClick={() => camera.setMirrored(!camera.mirrored)}
                  aria-label="Invertir espejo"
                  title="Modo espejo"
                >
                  <FlipHorizontal2 size={12} />
                </button>
              )}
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
            </div>
          </div>
        </div>
      </div>
    );
  }
);
