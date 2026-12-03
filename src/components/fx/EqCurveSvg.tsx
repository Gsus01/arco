import React, { useMemo } from "react";
import type { EqSettings } from "../../types";

interface EqCurveSvgProps {
  eq: EqSettings;
  accentColor?: string;
}

function evalBandResponseDb(freq: number, eq: EqSettings): number {
  if (!eq.enabled) return 0;
  // Smooth perceptual curve matching the 220 Hz low shelf, 2.5 kHz Q=1.1 bell, 7 kHz high shelf
  const logF = Math.log2(freq);
  const lowWeight = 1 / (1 + Math.pow(freq / 220, 2.2));
  const midDist = (logF - Math.log2(2500)) / 0.82;
  const midWeight = Math.exp(-0.5 * midDist * midDist);
  const highWeight = 1 / (1 + Math.pow(7000 / freq, 2.2));
  return eq.lowDb * lowWeight + eq.midDb * midWeight + eq.highDb * highWeight;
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
  const dbToY = (db: number) => H / 2 - (Math.max(-7, Math.min(7, db)) / 7.5) * (H / 2 - 4);

  const { linePath, fillPath, nodes, deharshPath } = useMemo(() => {
    const steps = 64;
    const pts: Array<[number, number]> = [];
    const deharshPts: Array<[number, number]> = [];
    const deharsh = eq.deharsh ?? 0;
    for (let i = 0; i <= steps; i++) {
      const f = fMin * Math.exp((i / steps) * logSpan);
      const db = evalBandResponseDb(f, eq);
      pts.push([freqToX(f), dbToY(db)]);
      if (eq.enabled && deharsh > 0.01) {
        const dist = (Math.log2(f) - Math.log2(3600)) / 0.52;
        const dip = -5.5 * deharsh * Math.exp(-0.5 * dist * dist);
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
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-viz-svg" preserveAspectRatio="none">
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

        {/* 3 band anchor dots */}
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
