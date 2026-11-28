import React from "react";
import type { DenoiseSettings } from "../../types";

interface NoiseSpectrumCanvasProps {
  denoise: DenoiseSettings;
  capturing: boolean;
  captureProgress: number; // 0..1 while capturing 2s
  processing?: boolean;
}

function formatAgo(unixSecs: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
  if (diff < 10) return "ahora";
  if (diff < 60) return `hace ${diff}s`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `hace ${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `hace ${hrs}h`;
}

export const NoiseSpectrumCanvas: React.FC<NoiseSpectrumCanvasProps> = ({
  denoise,
  capturing,
  captureProgress,
  processing = false,
}) => {
  const W = 264;
  const H = 68;
  const fMin = 60;
  const fMax = 16000;
  const logSpan = Math.log(fMax / fMin);
  const hpfX = (Math.log(150 / fMin) / logSpan) * W;

  const meta = denoise.profileMeta;
  const hasProfile = Boolean(meta && meta.spectrumBands.length > 0);
  const bands = meta?.spectrumBands ?? [];

  return (
    <div
      className={`fx-viz-box ${denoise.enabled || capturing ? "" : "dimmed"} ${
        processing ? "fx-viz-processing" : ""
      }`}
    >
      {processing && <div className="fx-viz-shimmer" />}
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-viz-svg" preserveAspectRatio="none">
        {/* Shaded High-Pass 150 Hz cut region */}
        {denoise.highPassEnabled && (
          <>
            <rect
              x={0}
              y={0}
              width={hpfX}
              height={H}
              fill="rgba(239, 68, 68, 0.10)"
            />
            <line
              x1={hpfX}
              y1={0}
              x2={hpfX}
              y2={H}
              stroke="rgba(248, 113, 113, 0.45)"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <text
              x={4}
              y={11}
              fill="rgba(252, 165, 165, 0.72)"
              fontSize="8"
              fontFamily="ui-monospace, monospace"
            >
              150Hz
            </text>
          </>
        )}

        {/* Reference grid lines */}
        {[200, 1000, 5000].map((f) => {
          const x = (Math.log(f / fMin) / logSpan) * W;
          return (
            <g key={f}>
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={H}
                stroke="rgba(255,255,255,0.05)"
                strokeWidth="1"
              />
              <text
                x={x + 2}
                y={H - 4}
                fill="rgba(255,255,255,0.24)"
                fontSize="8"
                fontFamily="ui-monospace, monospace"
              >
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          );
        })}

        {/* Captured room noise spectrum bars */}
        {!capturing && hasProfile && (
          <>
            {bands.map((val, idx) => {
              const barW = W / bands.length;
              const x = idx * barW;
              const barH = Math.max(2, val * (H - 18));
              const reducedH = barH * (denoise.enabled ? denoise.strength * 0.85 : 0);
              return (
                <g key={idx}>
                  <rect
                    x={x + 0.6}
                    y={H - barH}
                    width={Math.max(1.5, barW - 1.2)}
                    height={barH}
                    fill={
                      denoise.enabled
                        ? "rgba(230, 162, 60, 0.30)"
                        : "rgba(161, 161, 170, 0.28)"
                    }
                    rx="1"
                  />
                  {denoise.enabled && reducedH > 1 && (
                    <rect
                      x={x + 0.6}
                      y={H - barH}
                      width={Math.max(1.5, barW - 1.2)}
                      height={reducedH}
                      fill="rgba(56, 189, 248, 0.62)"
                      rx="1"
                    />
                  )}
                </g>
              );
            })}
          </>
        )}

        {/* Automatic mode subtle indicator */}
        {!capturing && !hasProfile && (
          <text
            x={W / 2}
            y={H / 2 + 2}
            textAnchor="middle"
            fill="rgba(255,255,255,0.34)"
            fontSize="10"
          >
            Perfil automático (estimado en silencios)
          </text>
        )}

        {/* Live capture scanning bar */}
        {capturing && (
          <>
            <rect
              x={0}
              y={0}
              width={W * captureProgress}
              height={H}
              fill="rgba(56, 189, 248, 0.16)"
            />
            <line
              x1={W * captureProgress}
              y1={0}
              x2={W * captureProgress}
              y2={H}
              stroke="#38bdf8"
              strokeWidth="1.5"
            />
            <text
              x={W / 2}
              y={H / 2 + 3}
              textAnchor="middle"
              fill="#e0f2fe"
              fontSize="10.5"
              fontWeight="600"
            >
              Escuchando silencio... {(captureProgress * 2).toFixed(1)} s
            </text>
          </>
        )}
      </svg>

      {/* Bottom real telemetry readout */}
      <div className="noise-viz-footer">
        {hasProfile && meta ? (
          <>
            <span className="noise-badge-captured">
              Suelo: {meta.noiseFloorDb.toFixed(1)} dBFS
            </span>
            <span className="noise-meta-time">{formatAgo(meta.capturedAt)}</span>
          </>
        ) : (
          <span className="noise-meta-time">
            Sin perfil capturado · captura 2 s de silencio para máxima precisión
          </span>
        )}
      </div>
    </div>
  );
};
