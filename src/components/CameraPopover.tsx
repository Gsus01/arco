import React from "react";
import { RefreshCw } from "lucide-react";
import type { CameraController } from "../hooks/useCamera";
import type { CollagePreferences } from "../hooks/useUiPreferences";
import type { VideoAspectRatio, VideoLayoutPreset } from "../types";
import { getAvailablePresetsForCount, VIDEO_ASPECT_RATIOS } from "../utils/videoLayout";

interface CameraPopoverProps {
  camera: CameraController;
  collage: CollagePreferences;
  trackCount: number;
  isRecordingSession: boolean;
}

export const CameraPopover: React.FC<CameraPopoverProps> = ({
  camera,
  collage,
  trackCount,
  isRecordingSession,
}) => {
  const { aspectRatio, layoutPreset, framingGuideEnabled } = collage;
  const presets = framingGuideEnabled && trackCount >= 2
    ? getAvailablePresetsForCount(trackCount, aspectRatio)
    : [];

  return (
    <div
      className="popover-panel camera-popover"
      data-testid="camera-popover"
      role="dialog"
      aria-label="Ajustes de cámara"
    >
      <div className="popover-title-row">
        <span>Cámara</span>
        {!camera.isMockCamera && (
          <button
            className="icon-btn"
            onClick={() => void camera.refreshCameras()}
            disabled={isRecordingSession}
            aria-label="Actualizar cámaras"
            title="Actualizar lista de cámaras"
          >
            <RefreshCw size={13} />
          </button>
        )}
      </div>

      <div className="popover-section">
        <div className="popover-row">
          <span>Grabar vídeo con la toma</span>
          <button
            type="button"
            className={`switch-pill ${camera.enabled ? "on" : ""}`}
            data-testid="camera-enable-switch"
            disabled={isRecordingSession}
            onClick={() => void camera.toggleEnabled()}
          >
            {camera.enabled ? "ON" : "OFF"}
          </button>
        </div>

        <label className="popover-stack">
          <span className="popover-label">Cámara</span>
          <select
            className="popover-select full"
            data-testid="camera-device-select"
            value={camera.selectedCameraId}
            disabled={isRecordingSession || camera.cameras.length === 0}
            onChange={(e) => camera.selectCamera(e.target.value)}
          >
            {camera.cameras.length === 0 ? (
              <option value="">Activa la cámara para detectar dispositivos</option>
            ) : (
              camera.cameras.map((cam) => (
                <option key={cam.id} value={cam.id}>
                  {cam.label}
                </option>
              ))
            )}
          </select>
        </label>

        <div className="popover-row">
          <span>Modo espejo</span>
          <button
            type="button"
            className={`switch-pill ${camera.mirrored ? "on" : ""}`}
            data-testid="camera-mirror-switch"
            disabled={isRecordingSession}
            onClick={() => camera.setMirrored(!camera.mirrored)}
          >
            {camera.mirrored ? "ON" : "OFF"}
          </button>
        </div>

        {camera.enabled && (
          <div className="popover-row">
            <span>Vista previa en directo</span>
            <button
              type="button"
              className={`switch-pill ${camera.showPreview ? "on" : ""}`}
              data-testid="camera-preview-switch"
              onClick={() => camera.setShowPreview(!camera.showPreview)}
            >
              {camera.showPreview ? "ON" : "OFF"}
            </button>
          </div>
        )}

        <div className="popover-row">
          <span>Guía de encuadre</span>
          <button
            type="button"
            role="switch"
            aria-label="Guía de encuadre"
            aria-checked={framingGuideEnabled}
            className={`switch-pill ${framingGuideEnabled ? "on" : ""}`}
            data-testid="camera-framing-guide-switch"
            onClick={() => collage.setFramingGuideEnabled(!framingGuideEnabled)}
          >
            {framingGuideEnabled ? "ON" : "OFF"}
          </button>
        </div>

        {framingGuideEnabled && (
          <div className="camera-framing-controls">
            <label className="popover-stack">
              <span className="popover-label">Formato</span>
              <select
                className="popover-select"
                data-testid="camera-framing-ratio"
                value={aspectRatio}
                onChange={(e) => collage.setAspectRatio(e.target.value as VideoAspectRatio)}
              >
                {VIDEO_ASPECT_RATIOS.map((ratio) => (
                  <option key={ratio} value={ratio}>{ratio}</option>
                ))}
              </select>
            </label>
            {presets.length > 0 && (
              <label className="popover-stack">
                <span className="popover-label">Disposición</span>
                <select
                  className="popover-select"
                  data-testid="camera-framing-preset"
                  value={presets.some((preset) => preset.value === layoutPreset) ? layoutPreset : "auto"}
                  onChange={(e) => collage.setLayoutPreset(e.target.value as VideoLayoutPreset)}
                >
                  <option value="auto">Automática</option>
                  {presets.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {camera.cameraError && <div className="alert-error">{camera.cameraError}</div>}
      </div>
    </div>
  );
};
