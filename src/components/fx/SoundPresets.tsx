import { useState } from "react";
import type { TrackFxConfig } from "../../types";

type Sound = Pick<TrackFxConfig, "eq" | "compressor" | "reverb">;

const natural: Sound = {
  eq: { enabled: true, lowCutHz: 90, lowDb: 0.5, midDb: -0.5, highDb: 0,
    bellHz: 600, bellQ: 2, bellDb: 0, deharsh: 0.3, deharshHz: 3600 },
  compressor: { enabled: true, amount: 0.25, inputDb: 0, attackMs: 30, releaseMs: 180, makeupDb: -0.5 },
  reverb: { enabled: true, mix: 0.17, preDelayMs: 22, roomSize: 0.5, damping: 0.55 },
};

const presets: Record<string, Sound> = {
  "Violín · Natural": natural,
  "Violín · Micro estridente": {
    eq: { ...natural.eq, lowCutHz: 100, lowDb: 1.5, midDb: -1, highDb: -1, deharsh: 0.65, deharshHz: 4000 },
    compressor: { ...natural.compressor, amount: 0.35, attackMs: 22 },
    reverb: { enabled: true, mix: 0.2, preDelayMs: 26, roomSize: 0.55, damping: 0.7 },
  },
  "Violín · Sonido apagado": {
    eq: { ...natural.eq, lowDb: 0, midDb: 1, highDb: 2, bellHz: 450, bellDb: -1.5, bellQ: 1, deharsh: 0.2 },
    compressor: natural.compressor,
    reverb: { ...natural.reverb, mix: 0.11 },
  },
  "Viola y chelo · Madera": {
    eq: { ...natural.eq, lowCutHz: 40, lowDb: 0, bellHz: 320, bellDb: -1.5, bellQ: 1.5, deharsh: 0.2 },
    compressor: { ...natural.compressor, releaseMs: 230 },
    reverb: { ...natural.reverb, roomSize: 0.6 },
  },
  "Guitarra · Acústica": {
    eq: { ...natural.eq, lowCutHz: 55, lowDb: 0, bellHz: 240, bellDb: -2, midDb: 0.5, highDb: 1, deharshHz: 5500 },
    compressor: { ...natural.compressor, amount: 0.4, attackMs: 15, releaseMs: 125 },
    reverb: { ...natural.reverb, mix: 0.12, preDelayMs: 12, roomSize: 0.32 },
  },
  "Piano · Recital": {
    eq: { ...natural.eq, lowCutHz: 25, lowDb: 0, midDb: 0, highDb: 0.5, deharsh: 0 },
    compressor: { ...natural.compressor, enabled: false },
    reverb: { ...natural.reverb, roomSize: 0.68, mix: 0.23 },
  },
  "Conjunto · Cámara": {
    eq: { ...natural.eq, lowCutHz: 35, lowDb: 0, midDb: 0, deharsh: 0.15 },
    compressor: { ...natural.compressor, amount: 0.2, attackMs: 45, releaseMs: 250 },
    reverb: { ...natural.reverb, mix: 0.24, roomSize: 0.62 },
  },
};

function matches<T extends object>(actual: T, preset: T) {
  return (Object.keys(preset) as (keyof T)[]).every((key) => actual[key] === preset[key]);
}

interface Props {
  sound: Sound;
  onApply: (sound: Sound) => void;
  disabled: boolean;
}

export function SoundPresets({ sound, onApply, disabled }: Props) {
  const [reference, setReference] = useState<Sound | null>(null);
  const [listeningA, setListeningA] = useState(false);
  const active = Object.keys(presets).find((name) => {
    const p = presets[name];
    return matches(sound.eq, p.eq) && matches(sound.reverb, p.reverb)
      && matches(sound.compressor, { ...p.compressor, inputDb: sound.compressor.inputDb });
  });

  return (
    <div className="fx-sounds">
      <select className="popover-select" aria-label="Perfil de sonido" value={active ?? ""}
        disabled={disabled}
        onChange={(e) => {
          const preset = presets[e.currentTarget.value];
          if (!reference || listeningA) setReference(sound);
          setListeningA(false);
          const inputDb = sound.compressor.enabled ? sound.compressor.inputDb ?? 0 : 0;
          onApply({ ...preset, compressor: { ...preset.compressor, inputDb } });
        }}>
        <option value="" disabled>{reference ? "Personalizado" : "Elegir sonido…"}</option>
        {Object.keys(presets).map((name) => <option key={name}>{name}</option>)}
      </select>
      <button className="preset-chip" disabled={disabled}
        title="Compara EQ, compresor y sala. Los ajustes de ruido se mantienen."
        onClick={() => {
          setReference(sound);
          if (reference) {
            onApply(reference);
            setListeningA(!listeningA);
          }
        }}>
        {reference ? listeningA ? "Oír B" : "Oír A" : "Guardar A"}
      </button>
    </div>
  );
}
