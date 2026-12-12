import { useEffect, useRef, useState } from "react";

interface Reading {
  noisePower: number;
  frames: number;
  peak: number;
}

export function inputAdvice({ noisePower, frames, peak }: Reading): string {
  if (peak < 0.0001) return "Sin señal. Revisa el canal y el permiso del micrófono.";
  const peakDb = 20 * Math.log10(peak);
  const noise = Math.sqrt(noisePower / Math.max(1, frames));
  const level = `Pico ${peakDb.toFixed(1)} dBFS`;
  const ambient = noise > 0 && frames >= 5 ? ` · Fondo ≈ ${(20 * Math.log10(noise)).toFixed(0)} dBFS` : "";
  let advice = "Buen margen para los pasajes fuertes.";
  if (peak >= 0.985) advice = "Posible saturación. Baja la ganancia del micro y repite la prueba.";
  else if (peakDb > -6) advice = `Baja la entrada unos ${Math.round(peakDb + 12)} dB para dejar margen.`;
  else if (ambient && peak < noise * 20) advice = "Poca separación del fondo. Reduce el ruido o acerca el micro y repite.";
  else if (peakDb < -22) advice = "Señal baja. Acerca el micro o sube la entrada poco a poco y vuelve a medir.";
  return `${level}${ambient}. ${advice}`;
}

export function InputCheck({ peak, rms }: { peak: number; rms: number }) {
  const reading = useRef<Reading>({ noisePower: 0, frames: 0, peak: 0 });
  const [phase, setPhase] = useState<"idle" | "quiet" | "play" | "done">("idle");
  const running = phase === "quiet" || phase === "play";

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => {
      setPhase(phase === "quiet" ? "play" : "done");
    }, phase === "quiet" ? 2000 : 5000);
    return () => window.clearTimeout(timer);
  }, [phase, running]);

  useEffect(() => {
    const data = reading.current;
    if (phase === "quiet") {
      data.noisePower += rms * rms;
      data.frames++;
    } else if (phase === "play") {
      data.peak = Math.max(data.peak, peak);
    }
  }, [peak, rms, phase]);

  return (
    <>
      <button type="button" className="btn-calibrate-full" onClick={() => {
        reading.current = { noisePower: 0, frames: 0, peak: 0 };
        setPhase(running ? "idle" : "quiet");
      }}>
        {running ? "Cancelar prueba" : "Probar micrófono · 7 s"}
      </button>
      <div role="status" className="input-check">
        {phase === "idle" && "Primero guarda silencio 2 s. Después toca el pasaje más fuerte."}
        {phase === "quiet" && "Silencio… Midiendo el ruido de la sala."}
        {phase === "play" && "Toca ahora el pasaje más fuerte durante 5 s."}
        {phase === "done" && inputAdvice(reading.current)}
      </div>
    </>
  );
}
