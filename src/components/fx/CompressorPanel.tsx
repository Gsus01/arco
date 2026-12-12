import React from "react";
import type { CompressorSettings } from "../../types";
import { FxSlider } from "./FxSlider";
import { FxModuleCard } from "./FxModuleCard";

const COMP_PRESETS = [
  { id: "light", label: "Suave", amount: 0.25, makeupDb: 0.0 },
  { id: "balanced", label: "Equilibrado", amount: 0.5, makeupDb: 0.5 },
  { id: "present", label: "Presente", amount: 0.7, makeupDb: 1.0 },
] as const;

interface CompressorPanelProps {
  compressor: CompressorSettings;
  grDb: number;
  peakDb?: number | null;
  bypassed: boolean;
  onChange: (next: CompressorSettings) => void;
}

export const CompressorPanel: React.FC<CompressorPanelProps> = React.memo(
  ({ compressor, grDb, peakDb, bypassed, onChange }) => {
    const set = (key: Exclude<keyof CompressorSettings, "enabled">) => (v: number) =>
      onChange({ ...compressor, enabled: true, [key]: v });
    const trim = peakDb != null && peakDb > -60
      ? Math.min(24, Math.max(-12, Math.round((-12 - peakDb) * 2) / 2))
      : null;
    const grPct = Math.min(100, (grDb / 12) * 100);

    return (
      <FxModuleCard
        title="Compresor"
        testId="fx-card-compressor"
        enabled={compressor.enabled}
        bypassed={bypassed}
        defaultOpen={compressor.enabled || peakDb != null}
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
              compressor.enabled && compressor.amount === p.amount && compressor.makeupDb === p.makeupDb;
            return (
              <button
                key={p.id}
                className={`preset-chip ${isMatch ? "active" : ""}`}
                onClick={() =>
                  onChange({
                    ...compressor,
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

        {trim != null && (
          <button type="button" className="preset-chip" onClick={() => set("inputDb")(trim)}
            title="Acerca el pico original a −12 dBFS antes de comprimir. El ajuste se aplica a la pista.">
            Pico {peakDb?.toFixed(1)} dBFS · Ajustar entrada {trim > 0 ? "+" : ""}{trim} dB
          </button>
        )}
        <FxSlider label="Entrada" value={compressor.inputDb ?? 0}
          min={-12} max={24} step={0.5} reset={0} unit="dB" onChange={set("inputDb")} />
        <FxSlider label="Cantidad" value={compressor.amount}
          min={0} max={1} step={0.05} reset={0.35} unit="%" onChange={set("amount")} />
        <FxSlider label="Ataque" value={compressor.attackMs ?? 18}
          min={3} max={80} step={1} reset={18} unit="ms" onChange={set("attackMs")} />
        <FxSlider label="Relajación" value={compressor.releaseMs ?? 140}
          min={45} max={500} step={5} reset={140} unit="ms" onChange={set("releaseMs")} />
        <FxSlider label="Salida" value={compressor.makeupDb}
          min={-3} max={6} step={0.5} reset={0} unit="dB" onChange={set("makeupDb")} />
      </FxModuleCard>
    );
  }
);
