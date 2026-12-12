import { formatSignedDb } from "../../utils/format";

interface FxSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  reset: number;
  unit: "dB" | "Hz" | "ms" | "%" | "Q";
  onChange: (value: number) => void;
  testId?: string;
}

export function FxSlider({ label, value, min, max, step, reset, unit, onChange, testId }: FxSliderProps) {
  const text = unit === "dB" ? formatSignedDb(value)
    : unit === "%" ? `${Math.round(value * 100)}%`
    : unit === "ms" && value === 0 ? "Auto"
    : unit === "Q" ? value.toFixed(1)
    : unit === "Hz" && value === 0 ? "Off"
    : `${value} ${unit}`;
  return (
    <label className="fx-slider-row">
      <span>{label}</span>
      <input type="range" className="studio-fader" data-testid={testId}
        aria-label={label} aria-valuetext={text}
        min={min} max={max} step={step} value={value}
        onDoubleClick={() => onChange(reset)}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
      <span className="fx-val">{text}</span>
    </label>
  );
}
