import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { createMockBackend } from "../mockBackend";
import { TrackRow } from "./TrackRow";

it("keeps the desktop options in a body portal and dismisses them from outside", async () => {
  const backend = createMockBackend("multitrack");
  const { project } = await backend.getWorkspaceState();
  backend.dispose();
  const track = project.tracks[0];
  const onUpdate = vi.fn();
  const { container } = render(
    <div className="arrangement-scroll">
      <TrackRow
        track={track}
        project={project}
        index={0}
        accentColor="#5ea383"
        selected={false}
        isEditingFx={false}
        isRecordingThis={false}
        isSavingThis={false}
        anyRecording={false}
        playheadSecs={0}
        visibleDuration={30}
        laneWidthPx={null}
        trackHeightPx={98}
        recordingDurationSecs={0}
        recordingPeaks={[]}
        bpm={project.bpm}
        beatsPerBar={project.beatsPerBar}
        onSelect={vi.fn()}
        onOpenTrackFx={vi.fn()}
        onOpenTakeVideo={vi.fn()}
        onToggleTrackFxBypass={vi.fn()}
        onRecordToggle={vi.fn()}
        onUpdate={onUpdate}
        onDeleteTrack={vi.fn()}
        onDeleteTake={vi.fn()}
        onSeek={vi.fn()}
      />
    </div>
  );
  const more = screen.getByTestId("track-more-btn");
  const menu = () => screen.queryByTestId("track-popover");
  const buttonTop = window.innerHeight - 40;
  vi.spyOn(more, "getBoundingClientRect").mockReturnValue(
    new DOMRect(window.innerWidth - 20, buttonTop, 22, 22)
  );
  const measurePopover = vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 244, 120));

  fireEvent.click(more);
  measurePopover.mockRestore();
  const popover = screen.getByTestId("track-popover");
  expect(popover.parentElement).toBe(document.body);
  expect(more.closest(".track-header-panel")).not.toContainElement(popover);
  expect(popover.style.left).toBe(`${window.innerWidth - 244 - 8}px`);
  expect(popover.style.top).toBe(`${buttonTop - 120 - 7}px`);

  const step = screen.getByTitle("Atrasar 1 ms");
  fireEvent.mouseDown(step);
  fireEvent.click(step);
  expect(onUpdate).toHaveBeenCalledWith(track.id, { offsetMs: Math.round(track.offsetMs) + 1 });
  fireEvent.scroll(popover);
  expect(menu()).toBe(popover);

  fireEvent.mouseDown(document.body);
  expect(menu()).not.toBeInTheDocument();

  fireEvent.click(more);
  fireEvent.keyDown(screen.getByLabelText("Desfase en milisegundos"), { key: "Escape" });
  expect(menu()).not.toBeInTheDocument();

  fireEvent.click(more);
  fireEvent.scroll(container.firstElementChild!);
  expect(menu()).not.toBeInTheDocument();

  fireEvent.click(more);
  fireEvent.resize(window);
  expect(menu()).not.toBeInTheDocument();
});
