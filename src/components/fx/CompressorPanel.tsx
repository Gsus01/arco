import React from "react";
import type { CompressorSettings } from "../../types";
import { formatSignedDb } from "../../utils/format";
import { FxModuleCard } from "./FxModuleCard";

const COMP_PRESETS = [
  { id: "light", label: "Suave", amount: 0.25, makeupDb: 0.0 },
  { id: "balanced", label: "Equilibrado", amount: 0.48, makeupDb: 0.5 },
  { id: "present", label: "Presente", amount: 0.72, makeupDb: 1.0 },
] as const;

interface CompressorPanelProps {
  compressor: CompressorSettings;
  grDb: number;
  bypassed: boolean;
  onChange: (next: CompressorSettings) => void;
}

export const CompressorPanel: React.FC<CompressorPanelProps> = React.memo(
  ({ compressor, grDb, bypassed, onChange }) => {
    const grPct = Math.min(100, (grDb / 12) * 100);

    return (
      <FxModuleCard
        title="Compresor"
        testId="fx-card-compressor"
        enabled={compressor.enabled}
        bypassed={bypassed}
        defaultOpen={compressor.enabled}
        onToggleEnabled={() =>
          onChange({ ...compressor, enabled: !compressor.enabled })
        }
      >
        <div className="gr-meter-row" title="Reducción de volumen en tiempo real">
          <span className="gr-label">RED</span>
          <div className="gr-track">
            <div className="gr-fill" style={{ width: `${grPct}%` }} />
          </div>
          <span className="gr-val">
            {grDb > 0.1 ? `−${grDb.toFixed(1)} dB` : "0.0 dB"}
          </span>
        </div>

        <div className="preset-row">
          {COMP_PRESETS.map((p) => {
            const isMatch =
              compressor.enabled && Math.abs(compressor.amount - p.amount) < 0.05;
            return (
              <button
                key={p.id}
                className={`preset-chip ${isMatch ? "active" : ""}`}
                onClick={() =>
                  onChange({
                    enabled: true,
                    amount: p.amount,
                    makeupDb: p.makeupDb,
                  })
                }
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <label className="fx-slider-row">
          <span>Cantidad</span>
          <input
            type="range"
            className="studio-fader"
            min={0.05}
            max={1.0}
            step={0.05}
            value={compressor.amount}
            onChange={(e) =>
              onChange({
                ...compressor,
                enabled: true,
                amount: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{Math.round(compressor.amount * 100)}%</span>
        </label>

        <label className="fx-slider-row">
          <span>Salida</span>
          <input
            type="range"
            className="studio-fader"
            min={-3}
            max={6}
            step={0.5}
            value={compressor.makeupDb}
            onDoubleClick={() => onChange({ ...compressor, makeupDb: 0 })}
            onChange={(e) =>
              onChange({
                ...compressor,
                enabled: true,
                makeupDb: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{formatSignedDb(compressor.makeupDb)}</span>
        </label>
      </FxModuleCard>
    );
  }
);
