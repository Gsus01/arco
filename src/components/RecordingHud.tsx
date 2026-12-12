import React from "react";
import { Square, Trash2 } from "lucide-react";
import type { TransportMode } from "../types";
import { formatDbfs, formatTime, linearToDb } from "../utils/format";

interface RecordingHudProps {
  mode: TransportMode;
  preDelayRemainingMs: number;
  bar: number;
  beat: number;
  beatsPerBar: number;
  recordingDurationSecs: number;
  inputPeak: number;
  inputClip: boolean;
  confirmDiscard: boolean;
  onSave: () => void;
  onDiscard: () => void;
}

export const RecordingHud: React.FC<RecordingHudProps> = React.memo(
  ({
    mode,
    preDelayRemainingMs,
    bar,
    beat,
    beatsPerBar,
    recordingDurationSecs,
    inputPeak,
    inputClip,
    confirmDiscard,
    onSave,
    onDiscard,
  }) => {
    const peakDb = linearToDb(inputPeak);
    const levelClass = inputClip || peakDb > -2 ? "hot" : peakDb > -6 ? "warm" : "ok";

    return (
      <div
        className={`rec-hud mode-${mode}`}
        data-testid="rec-hud"
        role="group"
        aria-label="Grabación"
      >
        <div className="rec-hud-status">
          {mode === "preDelay" && (
            <>
              <span className="rec-hud-tag">PREPÁRATE</span>
              <span className="rec-hud-val">
                {Math.ceil(preDelayRemainingMs / 1000)} s
              </span>
            </>
          )}
          {mode === "countingIn" && (
            <>
              <span className="rec-hud-tag">CUENTA ATRÁS</span>
              <span className="rec-hud-val">
                {beat} / {beatsPerBar}
              </span>
            </>
          )}
          {mode === "recording" && (
            <>
              <span className="rec-hud-dot" />
              <span className="rec-hud-tag">GRABANDO</span>
              <span className="rec-hud-val">
                {bar}.{beat} · {formatTime(recordingDurationSecs)}
              </span>
              <span className={`rec-hud-level ${levelClass}`}>
                {inputClip ? "SAT" : formatDbfs(inputPeak)}
              </span>
            </>
          )}
        </div>

        <div className="rec-hud-actions">
          <button
            className="btn-save-take"
            data-testid="rec-hud-save"
            onClick={onSave}
          >
            <Square size={11} fill="currentColor" />
            <span>Guardar</span>
          </button>
          <button
            className={confirmDiscard ? "btn-discard-take confirming" : "btn-discard-take"}
            data-testid="rec-hud-discard"
            onClick={onDiscard}
          >
            <Trash2 size={12} />
            <span aria-live="polite">{confirmDiscard ? "Confirmar descarte" : "Descartar"}</span>
          </button>
        </div>
      </div>
    );
  }
);
