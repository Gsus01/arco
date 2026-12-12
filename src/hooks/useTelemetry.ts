import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { TelemetrySnapshot } from "../types";

export interface SavingTakeState {
  trackId: string;
  durationSecs: number;
  peaks: number[];
}

export const INITIAL_TELEMETRY: TelemetrySnapshot = {
  mode: "stopped",
  playheadSamples: 0,
  playheadSecs: 0,
  bar: 1,
  beat: 1,
  beatFraction: 0,
  preDelayRemainingMs: 0,
  inputActive: false,
  rawActive: false,
  inputPeak: 0,
  inputRms: 0,
  inputClip: false,
  inputClipCount: 0,
  outputPeakL: 0,
  outputPeakR: 0,
  trackGrDb: 0,
  guardGrDb: 0,
  masterGrDb: 0,
  recordingTrackId: null,
  recordingDurationSecs: 0,
  recordingPeaks: [],
  totalDurationSecs: 0,
};

export function useTelemetry() {
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [processingDenoise, setProcessingDenoise] = useState(false);

  const telemetryRef = useRef<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const lastLiveRecRef = useRef<SavingTakeState | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlistenTelemetry: (() => void) | null = null;
    let unlistenFx: (() => void) | null = null;

    api
      .onTelemetry((snap) => {
        if (disposed) return;
        if (snap.mode === "recording" && snap.recordingTrackId) {
          lastLiveRecRef.current = {
            trackId: snap.recordingTrackId,
            durationSecs: snap.recordingDurationSecs,
            peaks: snap.recordingPeaks,
          };
        }
        telemetryRef.current = snap;
        setTelemetry(snap);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenTelemetry = fn;
      });

    api
      .onFxProcessing((ev) => {
        if (!disposed) setProcessingDenoise(ev.busy);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenFx = fn;
      });

    return () => {
      disposed = true;
      if (unlistenTelemetry) unlistenTelemetry();
      if (unlistenFx) unlistenFx();
    };
  }, []);

  const isRecordingSession =
    telemetry.mode === "preDelay" ||
    telemetry.mode === "countingIn" ||
    telemetry.mode === "recording";
  const isPlaying = telemetry.mode === "playing";
  const isMetronomePreviewing = telemetry.mode === "metronomePreview";

  return {
    telemetry,
    telemetryRef,
    processingDenoise,
    lastLiveRecRef,
    isRecordingSession,
    isPlaying,
    isMetronomePreviewing,
  };
}
