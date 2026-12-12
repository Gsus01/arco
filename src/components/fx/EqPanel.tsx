import React from "react";
import type { EqSettings } from "../../types";
import { EqCurveSvg } from "./EqCurveSvg";
import { FxModuleCard } from "./FxModuleCard";
import { FxSlider } from "./FxSlider";

interface EqPanelProps {
  eq: EqSettings;
  accentColor: string;
  bypassed: boolean;
  onChange: (next: EqSettings) => void;
}

export const EqPanel: React.FC<EqPanelProps> = React.memo(
  ({ eq, accentColor, bypassed, onChange }) => {
    const set = (key: Exclude<keyof EqSettings, "enabled">) => (v: number) =>
      onChange({ ...eq, enabled: true, [key]: v });
    const band = { min: -6, max: 6, step: 0.5, reset: 0, unit: "dB" } as const;

    return (
      <FxModuleCard
        title="Ecualizador"
        testId="fx-card-eq"
        enabled={eq.enabled}
        bypassed={bypassed}
        defaultOpen
        onToggleEnabled={() => onChange({ ...eq, enabled: !eq.enabled })}
      >
        <EqCurveSvg eq={eq} accentColor={accentColor} />
        <FxSlider label="Corte grave" value={eq.lowCutHz ?? 0}
          min={0} max={200} step={5} reset={0} unit="Hz" onChange={set("lowCutHz")} />
        <FxSlider {...band} label="Cuerpo" value={eq.lowDb} onChange={set("lowDb")} />
        <FxSlider {...band} label="Presencia" value={eq.midDb} onChange={set("midDb")} />
        <FxSlider {...band} label="Brillo" value={eq.highDb} onChange={set("highDb")} />
        <div className="fx-subtitle">Aspereza del arco</div>
        <FxSlider label="Suavizar" value={eq.deharsh ?? 0} testId="eq-deharsh-slider"
          min={0} max={1} step={0.05} reset={0} unit="%" onChange={set("deharsh")} />
        <FxSlider label="Zona" value={eq.deharshHz ?? 3600}
          min={1800} max={8000} step={100} reset={3600} unit="Hz" onChange={set("deharshHz")} />
        <details className="fx-advanced">
          <summary>Resonancia puntual{eq.bellDb ? ` · ${eq.bellHz} Hz · ${eq.bellDb} dB` : ""}</summary>
          <FxSlider label="Frecuencia" value={eq.bellHz ?? 600}
            min={120} max={8000} step={10} reset={600} unit="Hz" onChange={set("bellHz")} />
          <FxSlider {...band} label="Corrección" min={-12} value={eq.bellDb ?? 0} onChange={set("bellDb")} />
          <FxSlider label="Ancho · Q" value={eq.bellQ ?? 2}
            min={0.5} max={8} step={0.1} reset={2} unit="Q" onChange={set("bellQ")} />
          <p>Recorta donde retumbe la caja o la sala. Sube Q para afectar menos a las notas vecinas.</p>
        </details>
      </FxModuleCard>
    );
  }
);
