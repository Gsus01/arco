import React, { useMemo } from "react";
import type { EqSettings } from "../../types";

interface EqCurveSvgProps {
  eq: EqSettings;
  accentColor?: string;
}

function evalBandResponseDb(freq: number, eq: EqSettings): number {
  if (!eq.enabled) return 0;
  // Evaluate the 48 kHz biquads in the bilinear transform's frequency domain.
  const warp = (hz: number) => Math.tan((Math.PI * hz) / 48000);
  const x = warp(freq);
  const bell = (center: number, q: number, db: number) => {
    const r = x / warp(center);
    const d = (q * (r - 1 / r)) ** 2;
    const gain = 10 ** (db / 20);
    return 10 * Math.log10((d + gain) / (d + 1 / gain));
  };
  const shelf = (r: number, db: number) => {
    const a = 10 ** (db / 40);
    const damp = a * r * r * ((a + 1 / a) * (1 / 0.85 - 1) + 2);
    return 10 * Math.log10(a * a * ((a - r * r) ** 2 + damp) / ((1 - a * r * r) ** 2 + damp));
  };
  const hp = -10 * Math.log10(1 + (warp(eq.lowCutHz ?? 0) / x) ** 4);
  return hp + shelf(x / warp(220), eq.lowDb) + shelf(warp(7000) / x, eq.highDb)
    + bell(2500, 1.1, eq.midDb) + bell(eq.bellHz ?? 600, eq.bellQ ?? 2, eq.bellDb ?? 0);
}

export const EqCurveSvg: React.FC<EqCurveSvgProps> = ({
  eq,
  accentColor = "#38bdf8",
}) => {
  const W = 264;
  const H = 68;
  const fMin = 50;
  const fMax = 16000;
  const logSpan = Math.log(fMax / fMin);

  const freqToX = (f: number) => (Math.log(f / fMin) / logSpan) * W;
  const dbToY = (db: number) => H / 2 - (Math.max(-12, Math.min(12, db)) / 12) * (H / 2 - 4);

  const { linePath, fillPath, nodes, deharshPath } = useMemo(() => {
    const steps = 180;
    const pts: Array<[number, number]> = [];
    const deharshPts: Array<[number, number]> = [];
    const deharsh = eq.deharsh ?? 0;
    for (let i = 0; i <= steps; i++) {
      const f = fMin * Math.exp((i / steps) * logSpan);
      const db = evalBandResponseDb(f, eq);
      pts.push([freqToX(f), dbToY(db)]);
      if (eq.enabled && deharsh > 0.01) {
        const r = Math.tan(Math.PI * f / 48000) / Math.tan(Math.PI * (eq.deharshHz ?? 3600) / 48000);
        const d = (1.6 * (r - 1 / r)) ** 2;
        const dip = 10 * Math.log10((d + (1 - 0.47 * deharsh) ** 2) / (d + 1));
        deharshPts.push([freqToX(f), dbToY(db + dip)]);
      }
    }
    const line = pts
      .map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(" ");
    const fill = `${line} L ${W} ${(H / 2).toFixed(1)} L 0 ${(H / 2).toFixed(1)} Z`;
    const dhLine =
      deharshPts.length > 0
        ? deharshPts
            .map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`)
            .join(" ")
        : null;

    const bandFreqs = [220, 2500, 7000];
    if (eq.bellDb) bandFreqs.push(eq.bellHz ?? 600);
    const bandNodes = bandFreqs.map((f) => ({
      x: freqToX(f),
      y: dbToY(evalBandResponseDb(f, eq)),
    }));
    return { linePath: line, fillPath: fill, nodes: bandNodes, deharshPath: dhLine };
  }, [eq, logSpan]);

  const gridFreqs = [
    { f: 100, label: "100" },
    { f: 1000, label: "1k" },
    { f: 10000, label: "10k" },
  ];

  return (
    <div className={`fx-viz-box ${eq.enabled ? "" : "dimmed"}`}>
      <svg role="img" aria-label="Respuesta del ecualizador. La línea discontinua indica el recorte dinámico máximo." viewBox={`0 0 ${W} ${H}`} className="fx-viz-svg" preserveAspectRatio="none">
        {/* Frequency grid */}
        {gridFreqs.map((g) => {
          const x = freqToX(g.f);
          return (
            <g key={g.f}>
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={H}
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="1"
              />
              <text
                x={x + 3}
                y={H - 4}
                fill="rgba(255,255,255,0.28)"
                fontSize="8.5"
                fontFamily="ui-monospace, monospace"
              >
                {g.label}
              </text>
            </g>
          );
        })}

        {/* 0 dB center line */}
        <line
          x1={0}
          y1={H / 2}
          x2={W}
          y2={H / 2}
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />

        {/* Response fill + stroke */}
        <path
          d={fillPath}
          fill={eq.enabled ? accentColor : "#71717a"}
          fillOpacity={eq.enabled ? "0.18" : "0.08"}
        />
        <path
          d={linePath}
          fill="none"
          stroke={eq.enabled ? accentColor : "#71717a"}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        {deharshPath && (
          <path
            d={deharshPath}
            fill="none"
            stroke="#fbbf24"
            strokeOpacity="0.72"
            strokeWidth="1.4"
            strokeDasharray="3 3"
            strokeLinecap="round"
          />
        )}

        {/* Band centers */}
        {eq.enabled &&
          nodes.map((pt, i) => (
            <circle
              key={i}
              cx={pt.x}
              cy={pt.y}
              r="3"
              fill="#f4f4f5"
              stroke={accentColor}
              strokeWidth="1.5"
            />
          ))}
      </svg>
    </div>
  );
};
