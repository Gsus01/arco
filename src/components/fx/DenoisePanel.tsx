import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mic, X } from "lucide-react";
import type { DenoisePatch } from "../../api";
import type { DenoiseSettings } from "../../types";
import { FxModuleCard } from "./FxModuleCard";
import { NoiseSpectrumCanvas } from "./NoiseSpectrumCanvas";

interface DenoisePanelProps {
  targetId: string | null;
  denoise: DenoiseSettings;
  bypassed: boolean;
  processing: boolean;
  isRecordingSession: boolean;
  onUpdate: (patch: DenoisePatch) => void;
  onStrengthChange: (strength: number, trackId?: string | null) => void;
  onCaptureNoiseProfile: (trackId?: string | null) => Promise<void>;
  onCancelNoiseCapture: () => void;
  onClearNoiseProfile: (trackId?: string | null) => Promise<void>;
}

export const DenoisePanel: React.FC<DenoisePanelProps> = React.memo(
  ({
    targetId,
    denoise,
    bypassed,
    processing,
    isRecordingSession,
    onUpdate,
    onStrengthChange,
    onCaptureNoiseProfile,
    onCancelNoiseCapture,
    onClearNoiseProfile,
  }) => {
    const [capturingTarget, setCapturingTarget] = useState<"global" | string | null>(
      null
    );
    const [captureProgress, setCaptureProgress] = useState(0);
    const timerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (timerRef.current !== null) window.clearInterval(timerRef.current);
      };
    }, []);

    useEffect(() => {
      if (bypassed && capturingTarget !== null) {
        onCancelNoiseCapture();
      }
    }, [bypassed, capturingTarget, onCancelNoiseCapture]);

    const triggerCapture = async () => {
      if (isRecordingSession || capturingTarget !== null) return;
      setCapturingTarget(targetId ?? "global");
      setCaptureProgress(0);
      const start = performance.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = (performance.now() - start) / 2000;
        setCaptureProgress(Math.min(0.98, elapsed));
      }, 45);
      try {
        await onCaptureNoiseProfile(targetId);
        setCaptureProgress(1);
      } finally {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setCapturingTarget(null);
        setCaptureProgress(0);
      }
    };

    const isCapturingThis = capturingTarget === (targetId ?? "global");
    const hasNoiseProfile = Boolean(
      denoise.profileMeta && denoise.profileMeta.spectrumBands.length > 0
    );

    return (
      <FxModuleCard
        title="Reducción de ruido"
        testId="fx-card-denoise"
        enabled={denoise.enabled}
        bypassed={bypassed}
        loading={processing}
        onToggleEnabled={() => onUpdate({ enabled: !denoise.enabled })}
      >
        <NoiseSpectrumCanvas
          denoise={denoise}
          capturing={isCapturingThis}
          captureProgress={captureProgress}
          processing={processing}
        />

        <label className="fx-slider-row">
          <span>Intensidad</span>
          <input
            type="range"
            className="studio-fader"
            min={0.1}
            max={1.0}
            step={0.05}
            value={denoise.strength}
            onChange={(e) =>
              onStrengthChange(parseFloat(e.target.value), targetId)
            }
          />
          <span className="fx-val">{Math.round(denoise.strength * 100)}%</span>
        </label>

        <div className="popover-row">
          <span>Filtro graves 150 Hz</span>
          <button
            className={`switch-pill ${denoise.highPassEnabled ? "on" : ""}`}
            onClick={() =>
              onUpdate({ highPassEnabled: !denoise.highPassEnabled })
            }
          >
            {denoise.highPassEnabled ? "ON" : "OFF"}
          </button>
        </div>

        <div className="noise-actions-row">
          {isCapturingThis ? (
            <>
              <div className="noise-capturing-pill">
                <Loader2 size={13} className="spin" />
                <span>
                  Escuchando silencio... {(captureProgress * 2).toFixed(1)} s
                </span>
              </div>
              <button
                className="btn-cancel-capture"
                onClick={onCancelNoiseCapture}
                title="Cancelar captura de ruido"
              >
                <X size={13} />
                <span>Cancelar</span>
              </button>
            </>
          ) : (
            <>
              <button
                className="btn-calibrate-full"
                disabled={
                  bypassed ||
                  !denoise.enabled ||
                  isRecordingSession ||
                  capturingTarget !== null
                }
                onClick={() => void triggerCapture()}
              >
                <Mic size={13} />
                <span>
                  {hasNoiseProfile
                    ? "Recapturar perfil (2 s)"
                    : "Capturar perfil (2 s)"}
                </span>
              </button>
              {hasNoiseProfile && (
                <button
                  className="btn-clear-profile"
                  disabled={
                    bypassed || !denoise.enabled || capturingTarget !== null
                  }
                  onClick={() => void onClearNoiseProfile(targetId)}
                  title="Volver al perfil automático"
                >
                  Auto
                </button>
              )}
            </>
          )}
        </div>
      </FxModuleCard>
    );
  }
);
