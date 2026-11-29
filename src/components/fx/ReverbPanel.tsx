import React from "react";
import type { ReverbSettings } from "../../types";
import { FxModuleCard } from "./FxModuleCard";
import { ReverbDecaySvg } from "./ReverbDecaySvg";

const REVERB_PRESETS = [
  { id: "studio", label: "Estudio", mix: 0.16, roomSize: 0.38, damping: 0.65 },
  { id: "chamber", label: "Cámara", mix: 0.24, roomSize: 0.58, damping: 0.55 },
  { id: "hall", label: "Auditorio", mix: 0.34, roomSize: 0.78, damping: 0.44 },
] as const;

interface ReverbPanelProps {
  reverb: ReverbSettings;
  bypassed: boolean;
  onChange: (next: ReverbSettings) => void;
}

export const ReverbPanel: React.FC<ReverbPanelProps> = React.memo(
  ({ reverb, bypassed, onChange }) => {
    return (
      <FxModuleCard
        title="Reverb de sala"
        testId="fx-card-reverb"
        enabled={reverb.enabled}
        bypassed={bypassed}
        onToggleEnabled={() => onChange({ ...reverb, enabled: !reverb.enabled })}
      >
        <ReverbDecaySvg reverb={reverb} />
        <div className="preset-row">
          {REVERB_PRESETS.map((preset) => {
            const isMatch =
              reverb.enabled &&
              Math.abs(reverb.roomSize - preset.roomSize) < 0.04 &&
              Math.abs(reverb.mix - preset.mix) < 0.04;
            return (
              <button
                key={preset.id}
                className={`preset-chip ${isMatch ? "active" : ""}`}
                onClick={() =>
                  onChange({
                    enabled: true,
                    mix: preset.mix,
                    roomSize: preset.roomSize,
                    damping: preset.damping,
                  })
                }
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <label className="fx-slider-row">
          <span>Mezcla</span>
          <input
            type="range"
            className="studio-fader"
            min={0}
            max={0.65}
            step={0.01}
            value={reverb.mix}
            onChange={(e) =>
              onChange({
                ...reverb,
                enabled: true,
                mix: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{Math.round(reverb.mix * 100)}%</span>
        </label>

        <label className="fx-slider-row">
          <span>Tamaño</span>
          <input
            type="range"
            className="studio-fader"
            min={0.15}
            max={0.92}
            step={0.01}
            value={reverb.roomSize}
            onChange={(e) =>
              onChange({
                ...reverb,
                enabled: true,
                roomSize: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{Math.round(reverb.roomSize * 100)}%</span>
        </label>

        <label className="fx-slider-row">
          <span>Calidez</span>
          <input
            type="range"
            className="studio-fader"
            min={0.05}
            max={0.9}
            step={0.01}
            value={reverb.damping}
            onChange={(e) =>
              onChange({
                ...reverb,
                enabled: true,
                damping: parseFloat(e.target.value),
              })
            }
          />
          <span className="fx-val">{Math.round(reverb.damping * 100)}%</span>
        </label>
      </FxModuleCard>
    );
  }
);
