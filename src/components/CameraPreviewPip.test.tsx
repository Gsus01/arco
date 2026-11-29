import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CameraController } from "../hooks/useCamera";
import { CameraPreviewPip } from "./CameraPreviewPip";

const widthPref = "arco.cameraPipWidth";
const camera: CameraController = {
  enabled: true,
  mirrored: true,
  showPreview: true,
  selectedCameraId: "",
  cameras: [],
  stream: null,
  isMockCamera: true,
  cameraError: null,
  toggleEnabled: async () => {},
  setMirrored: () => {},
  setShowPreview: () => {},
  selectCamera: () => {},
  refreshCameras: async () => {},
  beginRecordingSession: async () => {},
  noteAudioRecordingTick: () => {},
  finishRecordingSession: async () => null,
  discardRecordingSession: async () => {},
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(widthPref);
});

it("reattaches and plays the same stream after minimizing and restoring", () => {
  const stream = {} as MediaStream;
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  function Preview() {
    const [showPreview, setShowPreview] = useState(true);
    return (
      <CameraPreviewPip
        camera={{ ...camera, stream, showPreview, setShowPreview }}
        isRecordingSession={false}
        uiScale={1}
      />
    );
  }

  const { container } = render(<Preview />);
  const firstVideo = container.querySelector("video");
  expect(firstVideo?.srcObject).toBe(stream);
  expect(play).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("camera-pip-mirror")).not.toBeInTheDocument();
  expect(firstVideo).toHaveClass("mirrored");

  fireEvent.click(screen.getByRole("button", { name: "Ocultar vista previa" }));
  expect(container.querySelector("video")).toBeNull();
  expect(firstVideo?.srcObject).toBeNull();

  fireEvent.click(screen.getByTestId("camera-preview-restore"));
  const restoredVideo = container.querySelector("video");
  expect(restoredVideo).not.toBe(firstVideo);
  expect(restoredVideo?.srcObject).toBe(stream);
  expect(play).toHaveBeenCalledTimes(2);
});

it("draws the framing mask only when enabled and updates it from the live video dimensions", () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const liveCamera = { ...camera, stream: {} as MediaStream };
  const { container, rerender } = render(
    <CameraPreviewPip camera={liveCamera} isRecordingSession={false} uiScale={1} />
  );
  expect(screen.queryByTestId("camera-framing-mask")).not.toBeInTheDocument();

  const video = container.querySelector("video")!;
  rerender(
    <CameraPreviewPip camera={liveCamera} isRecordingSession={false} uiScale={1} framingAspect={1} />
  );
  const mask = screen.getByTestId("camera-framing-mask");
  expect(mask).toHaveStyle({ width: "56.25%", height: "100%", left: "21.875%", top: "0%" });

  const width = vi.spyOn(video, "videoWidth", "get").mockReturnValue(640);
  vi.spyOn(video, "videoHeight", "get").mockReturnValue(480);
  fireEvent.loadedMetadata(video);
  expect(mask).toHaveStyle({ width: "75%", height: "100%", left: "12.5%", top: "0%" });

  width.mockReturnValue(480);
  fireEvent(video, new Event("resize"));
  expect(mask).toHaveStyle({ width: "100%", height: "100%", left: "0%", top: "0%" });

  rerender(<CameraPreviewPip camera={liveCamera} isRecordingSession={false} uiScale={1} />);
  expect(mask).not.toBeInTheDocument();
  expect(container.querySelector("video")).toBe(video);
});

it("resizes at the UI scale, clamps to the stage, and saves only on release", () => {
  const stage = document.createElement("div");
  stage.className = "workspace-stage";
  Object.defineProperties(stage, {
    clientWidth: { value: 500 },
    clientHeight: { value: 249, configurable: true },
  });
  document.body.append(stage);
  const { unmount } = render(
    <CameraPreviewPip camera={camera} isRecordingSession={false} uiScale={1.25} />,
    { container: stage }
  );
  const card = screen.getByTestId("camera-preview");
  const handle = screen.getByTestId("camera-pip-resize");
  handle.setPointerCapture = vi.fn();

  try {
    expect(card.style.width).toBe("");
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100, clientY: 144 });
    expect(card.style.width).toBe("300px");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500, clientY: 400 });
    expect(card.style.width).toBe("140px");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -500, clientY: -400 });
    expect(card.style.width).toBe("400px");
    expect(localStorage.getItem(widthPref)).toBeNull();
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(localStorage.getItem(widthPref)).toBe("400");

    Object.defineProperty(stage, "clientHeight", { value: 159 });
    fireEvent(window, new Event("resize"));
    expect(card.style.width).toBe("240px");
    expect(localStorage.getItem(widthPref)).toBe("400");
  } finally {
    unmount();
    stage.remove();
  }
});
