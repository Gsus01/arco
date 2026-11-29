import React, { useState } from "react";
import { Activity, CheckCircle2, X } from "lucide-react";
import { api } from "../api";
import type { CalibrationResult } from "../types";

interface CalibrationModalProps {
  currentLatencyMs: number;
  onApply: (latencyMs: number) => void;
  onClose: () => void;
}

export const CalibrationModal: React.FC<CalibrationModalProps> = ({
  currentLatencyMs,
  onApply,
  onClose,
}) => {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.runLatencyCalibration();
      setResult(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !running && onClose()}>
      <div
        className="modal-card"
        data-testid="calibration-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Calibración de latencia"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Activity size={16} />
            <span>Calibración de latencia</span>
          </div>
          <button
            className="icon-btn"
            onClick={onClose}
            disabled={running}
            aria-label="Cerrar"
            title="Cerrar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p className="muted-text">
            Emite 4 pulsos breves para medir el retardo real entre salida y
            entrada y compensar automáticamente cada grabación.
          </p>

          <ol className="cal-steps">
            <li>Sube el volumen de salida a un nivel medio-alto.</li>
            <li>Acerca los auriculares al micrófono en silencio.</li>
            <li>Pulsa <strong>Iniciar medición</strong>.</li>
          </ol>

          <div className="cal-current">
            Compensación actual: <strong>{currentLatencyMs.toFixed(1)} ms</strong>
          </div>

          {error && <div className="alert-error">{error}</div>}

          {result && (
            <div className="alert-success">
              <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
              <div>
                <strong>{result.latencyMs.toFixed(1)} ms</strong> ({result.latencySamples}{" "}
                samples · {result.measuredPulses}/4 pulsos · confianza{" "}
                {Math.round(result.confidence * 100)}%)
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={running}>
            Cancelar
          </button>
          <button
            className="btn-primary"
            data-testid="calibration-run-btn"
            onClick={handleRun}
            disabled={running}
          >
            {running ? "Midiendo..." : "Iniciar medición"}
          </button>
          {result && (
            <button
              className="btn-accent"
              data-testid="calibration-apply-btn"
              onClick={() => {
                onApply(result.latencyMs);
                onClose();
              }}
            >
              Aplicar {result.latencyMs.toFixed(1)} ms
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
