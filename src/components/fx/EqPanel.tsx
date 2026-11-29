import React from "react";
import type { EqSettings } from "../../types";
import { formatSignedDb } from "../../utils/format";
import { EqCurveSvg } from "./EqCurveSvg";
import { FxModuleCard } from "./FxModuleCard";

const EQ_PRESETS = [
  { id: "flat", label: "Plano", lowDb: 0, midDb: 0, highDb: 0 },
  { id: "warm", label: "Cálido", lowDb: 1.5, midDb: -1.5, highDb: 1.0 },
  { id: "softbow", label: "Suave", lowDb: 1.0, midDb: -2.5, highDb: -1.0 },
  { id: "bright", label: "Brillo", lowDb: 0.0, midDb: 1.0, highDb: 2.5 },
  { id: "piano", label: "Piano", lowDb: 1.0, midDb: 0.0, highDb: 1.5 },
] as const;

interface EqPanelProps {
  eq: EqSettings;
  accentColor: string;
  bypassed: boolean;
  onChange: (next: EqSettings) => void;
}

export const EqPanel: React.FC<EqPanelProps> = React.memo(
  ({ eq, accentColor, bypassed, onChange }) => {
    return (
      <FxModuleCard
        title="Ecualizador"
        testId="fx-card-eq"
        enabled={eq.enabled}
        bypassed={bypassed}
        defaultOpen={eq.enabled}
        onToggleEnabled={() => onChange({ ...eq, enabled: !eq.enabled })}
      >
        <EqCurveSvg eq={eq} accentColor={accentColor} />

        <div className="preset-row five-col">
          {EQ_PRESETS.map((p) => {
            const isMatch =
              eq.enabled &&
              Math.abs(eq.lowDb - p.lowDb) < 0.2 &&
              Math.abs(eq.midDb - p.midDb) < 0.2 &&
              Math.abs(eq.highDb - p.highDb) < 0.2;
            return (
              <button
                key={p.id}
                className={`preset-chip ${isMatch ? "active" : ""}`}
                onClick={() =>
                  onChange({
                    enabled: p.id !== "flat" ? true : eq.enabled,
                    lowDb: p.lowDb,
                    midDb: p.midDb,
                    highDb: p.highDb,
                  })
                }
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <label className="fx-slider-row">
          <span>Cuerpo</span>
          <input
            type="range"
            className="studio-fader"
            min={-6}
            max={6}
            step={0.5}
            value={eq.lowDb}
            onDoubleClick={() => onChange({ ...eq, lowDb: 0 })}
            onChange={(e) =>
              onChange({ ...eq, enabled: true, lowDb: parseFloat(e.target.value) })
            }
          />
          <span className="fx-val">{formatSignedDb(eq.lowDb)}</span>
        </label>

        <label className="fx-slider-row">
          <span>Presencia</span>
          <input
            type="range"
            className="studio-fader"
            min={-6}
            max={6}
            step={0.5}
            value={eq.midDb}
            onDoubleClick={() => onChange({ ...eq, midDb: 0 })}
            onChange={(e) =>
              onChange({ ...eq, enabled: true, midDb: parseFloat(e.target.value) })
            }
          />
          <span className="fx-val">{formatSignedDb(eq.midDb)}</span>
        </label>

        <label className="fx-slider-row">
          <span>Brillo</span>
          <input
            type="range"
            className="studio-fader"
            min={-6}
            max={6}
            step={0.5}
            value={eq.highDb}
            onDoubleClick={() => onChange({ ...eq, highDb: 0 })}
            onChange={(e) =>
              onChange({
                ...eq,
                enabled: true,
                highDb: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{formatSignedDb(eq.highDb)}</span>
        </label>
      </FxModuleCard>
    );
  }
);
