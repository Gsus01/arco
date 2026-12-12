import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockBackend } from "../../mockBackend";
import type { TelemetrySnapshot } from "../../types";
import {
  describeTrackFx,
  FxInspector,
  getTrackFxState,
  projectHasGlobalFx,
} from "./FxInspector";

const IDLE_TELEMETRY: TelemetrySnapshot = {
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
  totalDurationSecs: 21.6,
};

describe("FxInspector helpers", () => {
  it("computes global active state and per-track 3-state descriptions", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    expect(projectHasGlobalFx(project)).toBe(true);
    expect(getTrackFxState(project.tracks[0])).toBe("global");
    expect(getTrackFxState(project.tracks[1])).toBe("custom");
    expect(getTrackFxState(project.tracks[3])).toBe("off");

    expect(describeTrackFx(project.tracks[0], project)).toContain("Globales");
    expect(describeTrackFx(project.tracks[1], project)).toContain("Propios");
    expect(describeTrackFx(project.tracks[3], project)).toContain("Desactivados");
  });
});

describe("FxInspector component", () => {
  it("renders track FX with reset button and dispatches updates", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    const onUpdateTrackFx = vi.fn();
    const onModeChange = vi.fn();
    const onClose = vi.fn();

    render(
      <FxInspector
        project={project}
        targetTrack={project.tracks[1]}
        targetTrackColor="#5ea383"
        mode="docked"
        onModeChange={onModeChange}
        dockWidth={340}
        onDockWidthChange={vi.fn()}
        floatRect={{ x: 20, y: 66, width: 368, height: 500 }}
        onFloatRectChange={vi.fn()}
        uiScale={1}
        focusPulseKey={0}
        telemetry={IDLE_TELEMETRY}
        isRecordingSession={false}
        processingDenoise={false}
        onUpdateProject={vi.fn()}
        onDenoiseStrengthChange={vi.fn()}
        onUpdateTrackFx={onUpdateTrackFx}
        onCaptureNoiseProfile={vi.fn().mockResolvedValue(undefined)}
        onCancelNoiseCapture={vi.fn()}
        onClearNoiseProfile={vi.fn().mockResolvedValue(undefined)}
        onTogglePlay={vi.fn()}
        onRewind={vi.fn()}
        onClose={onClose}
      />
    );

    expect(screen.getByTestId("fx-inspector-title")).toHaveTextContent(
      "FX · Violín II"
    );

    fireEvent.click(screen.getByTestId("fx-reset-track-btn"));
    expect(onUpdateTrackFx).toHaveBeenCalledWith("track-2", { resetAll: true });

    fireEvent.click(screen.getByTestId("fx-mode-toggle-btn"));
    expect(onModeChange).toHaveBeenCalledWith("floating");

    fireEvent.click(screen.getByTestId("fx-close-btn"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports bottom-sheet presentation seam without desktop dock toggle", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    render(
      <FxInspector
        project={project}
        targetTrack={null}
        targetTrackColor="#c98a4b"
        mode="sheet"
        onModeChange={vi.fn()}
        dockWidth={340}
        onDockWidthChange={vi.fn()}
        floatRect={{ x: 20, y: 66, width: 368, height: 500 }}
        onFloatRectChange={vi.fn()}
        uiScale={1}
        focusPulseKey={0}
        telemetry={IDLE_TELEMETRY}
        isRecordingSession={false}
        processingDenoise={false}
        onUpdateProject={vi.fn()}
        onDenoiseStrengthChange={vi.fn()}
        onUpdateTrackFx={vi.fn()}
        onCaptureNoiseProfile={vi.fn().mockResolvedValue(undefined)}
        onCancelNoiseCapture={vi.fn()}
        onClearNoiseProfile={vi.fn().mockResolvedValue(undefined)}
        onTogglePlay={vi.fn()}
        onRewind={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const inspector = screen.getByTestId("fx-inspector");
    expect(inspector).toHaveAttribute("data-mode", "sheet");
    expect(screen.queryByTestId("fx-mode-toggle-btn")).not.toBeInTheDocument();
    // Bottom sheet shows one module per tab (EQ / Compresor / Reverb / Ruido).
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "EQ",
      "Compresor",
      "Reverb",
      "Ruido",
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Reverb" }));
    expect(screen.getByTestId("fx-card-reverb")).toBeInTheDocument();
    expect(screen.queryByTestId("fx-card-eq")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "EQ" }));
    expect(screen.getByRole("tab", { name: "EQ" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("fx-card-eq")).toBeInTheDocument();
    expect(screen.queryByTestId("fx-card-reverb")).not.toBeInTheDocument();
    expect(screen.getByTestId("eq-deharsh-slider")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Ruido" }));
    expect(screen.getByTestId("fx-declip-toggle")).toBeEnabled();
  });
});
