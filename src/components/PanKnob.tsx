import React, { useRef } from "react";

interface PanKnobProps {
  value: number; // -1.0 .. +1.0
  onChange: (next: number) => void;
}

export function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.04) return "C";
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `L${pct}` : `R${pct}`;
}

export const PanKnob: React.FC<PanKnobProps> = ({ value, onChange }) => {
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startVal: number;
    lastSent: number;
  } | null>(null);

  const clampPan = (v: number) => {
    const clamped = Math.max(-1, Math.min(1, v));
    // Gentle magnetic snap to center
    if (Math.abs(clamped) < 0.04) return 0;
    return Math.round(clamped * 20) / 20;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, startVal: value, lastSent: value };
  };

  // Values snap to 5% steps: most pointer/wheel events map to the current value, and
  // re-sending it would cost a backend update + disk save each time.
  const emit = (next: number) => {
    if (next !== value) onChange(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    // Up or right turns clockwise, so a thumb can drag along either axis.
    const { startX, startY } = dragRef.current;
    const travel = startY - e.clientY + (e.clientX - startX);
    // Compare against the last value sent during this drag (the prop may not have
    // re-rendered yet between two quick pointer moves).
    const next = clampPan(dragRef.current.startVal + travel / 70);
    if (next !== dragRef.current.lastSent) {
      dragRef.current.lastSent = next;
      onChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragRef.current = null;
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    emit(clampPan(value + step));
  };

  // Sweep from -135 deg to +135 deg
  const angleDeg = value * 135;
  const cx = 14;
  const cy = 14;
  const r = 10.5;

  const polar = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const startPt = polar(0);
  const endPt = polar(angleDeg);
  const sweepFlag = angleDeg >= 0 ? 1 : 0;
  const arcPath =
    Math.abs(angleDeg) > 1
      ? `M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)} A ${r} ${r} 0 0 ${sweepFlag} ${endPt.x.toFixed(2)} ${endPt.y.toFixed(2)}`
      : "";

  const indEnd = (() => {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + 7.5 * Math.cos(rad), y: cy + 7.5 * Math.sin(rad) };
  })();

  return (
    <div
      className="pan-knob-wrap"
      tabIndex={0}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 0.2 : 0.05;
        switch (e.key) {
          case "ArrowUp":
          case "ArrowRight": emit(clampPan(value + step)); break;
          case "ArrowDown":
          case "ArrowLeft": emit(clampPan(value - step)); break;
          case "Home": emit(-1); break;
          case "End": emit(1); break;
          case "0": emit(0); break;
          default: return;
        }
        e.preventDefault();
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        emit(0);
      }}
      onWheel={handleWheel}
      onClick={(e) => e.stopPropagation()}
      title={`Paneo: ${formatPan(value)} (arrastra, rueda o doble toque para centrar)`}
      role="slider"
      aria-label="Paneo estéreo"
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={formatPan(value)}
    >
      <svg width="28" height="28" viewBox="0 0 28 28" className="pan-knob-svg">
        {/* Outer subtle track ring */}
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="2"
        />
        {/* Active pan arc from center */}
        {arcPath && (
          <path
            d={arcPath}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        )}
        {/* Knob dial body */}
        <circle
          cx={cx}
          cy={cy}
          r="7.8"
          fill="#2d2e33"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1"
        />
        {/* Pointer line */}
        <line
          x1={cx}
          y1={cy}
          x2={indEnd.x}
          y2={indEnd.y}
          stroke="#f3f4f6"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span className="pan-knob-val">{formatPan(value)}</span>
    </div>
  );
};
