import React, { useEffect, useRef, useState } from "react";

interface NumberStepperProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  shiftStep?: number;
  decimals?: number;
  disabled?: boolean;
  ariaLabel?: string;
  minusTitle?: string;
  plusTitle?: string;
  onChange: (next: number) => void;
}

function formatNum(v: number, decimals: number): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(v * factor) / factor;
  return decimals > 0 ? String(rounded) : String(Math.round(rounded));
}

function clampRound(v: number, min: number, max: number, decimals: number): number {
  const clamped = Math.max(min, Math.min(max, v));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

export const NumberStepper: React.FC<NumberStepperProps> = ({
  value,
  min,
  max,
  step = 1,
  shiftStep,
  decimals = 0,
  disabled = false,
  ariaLabel,
  minusTitle,
  plusTitle,
  onChange,
}) => {
  const [draft, setDraft] = useState<string>(() => formatNum(value, decimals));
  const editingRef = useRef(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);

  valueRef.current = value;
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(formatNum(value, decimals));
    }
  }, [value, decimals]);

  // Non-passive wheel listener so mouse wheel adjusts smoothly without scrolling the page
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.shiftKey ? (shiftStep ?? step * 5) : step;
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = clampRound(valueRef.current + dir * delta, min, max, decimals);
      editingRef.current = false;
      setDraft(formatNum(next, decimals));
      // Already at min/max: don't re-send the same value
      if (Math.abs(next - valueRef.current) > 1e-9) onChangeRef.current(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [disabled, min, max, step, shiftStep, decimals]);

  const commitDraft = () => {
    editingRef.current = false;
    const normalized = draft.trim().replace(",", ".");
    const parsed = Number(normalized);
    if (normalized === "" || !Number.isFinite(parsed)) {
      setDraft(formatNum(value, decimals));
      return;
    }
    const next = clampRound(parsed, min, max, decimals);
    setDraft(formatNum(next, decimals));
    if (Math.abs(next - value) > 1e-6) {
      onChange(next);
    }
  };

  const stepBy = (dir: number, useShift = false) => {
    if (disabled) return;
    const delta = useShift ? (shiftStep ?? step * 5) : step;
    const next = clampRound(value + dir * delta, min, max, decimals);
    editingRef.current = false;
    setDraft(formatNum(next, decimals));
    if (Math.abs(next - value) > 1e-9) onChange(next);
  };

  return (
    <div
      className="num-stepper"
      ref={wrapRef}
      title="Escribe un valor o usa la rueda del ratón"
    >
      <button
        type="button"
        className="step-btn"
        disabled={disabled || value <= min}
        onClick={(e) => stepBy(-1, e.shiftKey)}
        title={minusTitle ?? "Disminuir"}
      >
        −
      </button>
      <input
        type="text"
        inputMode={decimals > 0 ? "decimal" : "numeric"}
        className="stepper-input"
        aria-label={ariaLabel}
        disabled={disabled}
        value={draft}
        onFocus={(e) => {
          editingRef.current = true;
          e.currentTarget.select();
        }}
        onChange={(e) => {
          // Allow free typing (digits, optional leading minus, optional decimal) without hijacking the value!
          const raw = e.target.value;
          const allowed = min < 0 ? /^-?\d*[.,]?\d*$/ : /^\d*[.,]?\d*$/;
          if (allowed.test(raw)) {
            setDraft(raw);
          }
        }}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitDraft();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            editingRef.current = false;
            setDraft(formatNum(value, decimals));
            e.currentTarget.blur();
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            stepBy(1, e.shiftKey);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            stepBy(-1, e.shiftKey);
          }
        }}
      />
      <button
        type="button"
        className="step-btn"
        disabled={disabled || value >= max}
        onClick={(e) => stepBy(1, e.shiftKey)}
        title={plusTitle ?? "Aumentar"}
      >
        +
      </button>
    </div>
  );
};
