import React from "react";
import type { ReverbSettings } from "../../types";

interface ReverbDecaySvgProps {
  reverb: ReverbSettings;
}

export const ReverbDecaySvg: React.FC<ReverbDecaySvgProps> = ({ reverb }) => {
  const W = 264;
  const H = 56;
  const baseY = H - 6;
  const preMs = reverb.preDelayMs || Math.round(6 + reverb.roomSize * 22);
  const preX = Math.round(14 + (preMs / 60) * 32);
  const decayWidth = 50 + reverb.roomSize * 172;
  const peakH = 12 + (reverb.mix / 0.7) * 32;
  const approxRt60 = (0.40 + Math.pow(reverb.roomSize, 1.5) * 3.2).toFixed(1);

  // Build smooth exponential decay polygon
  const pts: string[] = [`M ${preX} ${baseY}`];
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.min(W - 4, preX + t * decayWidth);
    const amp = Math.exp(-t * 3.4) * peakH;
    pts.push(`L ${x.toFixed(1)} ${(baseY - amp).toFixed(1)}`);
  }
  const endX = Math.min(W - 4, preX + decayWidth);
  const fillPath = `${pts.join(" ")} L ${endX.toFixed(1)} ${baseY} Z`;
  const strokePath = pts.join(" ");

  // Warmth shifts color subtly from crisp cyan (bright) to warm amber (damped)
  const isWarm = reverb.damping > 0.52;
  const color = !reverb.enabled ? "#71717a" : isWarm ? "#e6a23c" : "#38bdf8";

  return (
    <div className={`fx-viz-box ${reverb.enabled ? "" : "dimmed"}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-viz-svg" preserveAspectRatio="none">
        <line
          x1={0}
          y1={baseY}
          x2={W}
          y2={baseY}
          stroke="rgba(255,255,255,0.1)"
          strokeWidth="1"
        />
        {/* Direct dry impulse */}
        <line
          x1={10}
          y1={baseY}
          x2={10}
          y2={10}
          stroke={reverb.enabled ? "#f4f4f5" : "#71717a"}
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Exponential reverb tail */}
        <path d={fillPath} fill={color} fillOpacity="0.20" />
        <path d={strokePath} fill="none" stroke={color} strokeWidth="1.6" />

        <text
          x={W - 6}
          y={14}
          textAnchor="end"
          fill="rgba(255,255,255,0.45)"
          fontSize="9"
          fontFamily="ui-monospace, monospace"
        >
          RT60 ~{approxRt60} s · pre {preMs}ms
        </text>
      </svg>
    </div>
  );
};
