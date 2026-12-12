import React from "react";
import type { ReverbSettings } from "../../types";
import { FxModuleCard } from "./FxModuleCard";
import { FxSlider } from "./FxSlider";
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
    const set = (key: Exclude<keyof ReverbSettings, "enabled">) => (v: number) =>
      onChange({ ...reverb, [key]: v });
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
              reverb.roomSize === preset.roomSize && reverb.mix === preset.mix &&
              reverb.damping === preset.damping && !reverb.preDelayMs;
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

        <FxSlider label="Mezcla" value={reverb.mix}
          min={0} max={0.7} step={0.01} reset={0.22} unit="%" onChange={set("mix")} />
        <FxSlider label="Tamaño" value={reverb.roomSize}
          min={0.15} max={0.92} step={0.01} reset={0.58} unit="%" onChange={set("roomSize")} />
        <FxSlider label="Calidez" value={reverb.damping}
          min={0} max={0.9} step={0.01} reset={0.55} unit="%" onChange={set("damping")} />
        <FxSlider label="Preretardo" value={reverb.preDelayMs ?? 0}
          min={0} max={60} step={1} reset={0} unit="ms" onChange={set("preDelayMs")} />
      </FxModuleCard>
    );
  }
);
