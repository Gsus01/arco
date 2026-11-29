import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Take } from "../types";
import { TakeVideoPreviewModal } from "./TakeVideoPreviewModal";

const take: Take = {
  id: "take-2",
  name: "Toma 2",
  fileName: "take-2.wav",
  durationSecs: 21.6,
  peaks: [],
  createdAt: 0,
  videoFileName: "take-2.webm",
  videoStartOffsetMs: 1200,
  videoSyncOffsetMs: 0,
  videoMirrored: true,
};

it("plays the mirrored clip, displays its metadata, and releases it on close", () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const onClose = vi.fn();
  const videoUrl = "arco-media://localhost/take-2.webm";
  const { unmount } = render(
    <TakeVideoPreviewModal trackName="Violín I" take={take} videoUrl={videoUrl} onClose={onClose} />
  );
  const video = screen.getByLabelText("Vídeo de Violín I") as HTMLVideoElement;
  expect(video).toHaveAttribute("src", videoUrl);
  expect(video).toHaveClass("take-video-mirrored");
  expect(video.controls && video.autoplay && video.playsInline && video.muted).toBe(true);

  Object.defineProperties(video, {
    duration: { value: 23.5 },
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
  });
  fireEvent.loadedMetadata(video);
  expect(screen.getByText("00:23.5 · 1920×1080 · Sin audio")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
  expect(onClose).toHaveBeenCalledOnce();

  unmount();
  expect(pause).toHaveBeenCalledOnce();
  expect(video).not.toHaveAttribute("src");
  expect(load).toHaveBeenCalledOnce();
  pause.mockRestore();
  load.mockRestore();
});

it("syncs audio playback to video offset and supports adjusting and applying to all takes", () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const onChangeSyncOffset = vi.fn();
  const { baseElement, unmount } = render(
    <TakeVideoPreviewModal
      trackName="Violín I"
      take={{ ...take, videoSyncOffsetMs: 50 }}
      latencyCompensationMs={50}
      videoUrl="arco-media://localhost/take-2.webm"
      audioUrl="arco-media://localhost/take-2.wav"
      hasMultipleVideoTakes
      onChangeSyncOffset={onChangeSyncOffset}
      onClose={() => {}}
    />
  );

  const video = screen.getByLabelText("Vídeo de Violín I") as HTMLVideoElement;
  const audio = baseElement.querySelector("audio") as HTMLAudioElement;
  expect(audio).toHaveAttribute("src", "arco-media://localhost/take-2.wav");

  // videoLeadSecs = (1200 + 50 - 50) / 1000 = 1.2s -> starts video at 1.2s, audio at 0s
  Object.defineProperty(video, "duration", { value: 23.5, configurable: true });
  fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBeCloseTo(1.2, 3);
  expect(audio.currentTime).toBeCloseTo(0, 3);

  fireEvent.click(screen.getByTitle("Atrasar vídeo 10 ms (Shift: 50 ms)"));
  expect(onChangeSyncOffset).toHaveBeenCalledWith(60, false);

  fireEvent.click(screen.getByTestId("take-video-sync-apply-all"));
  expect(onChangeSyncOffset).toHaveBeenCalledWith(50, true);

  fireEvent.click(screen.getByTestId("take-video-sync-reset"));
  expect(onChangeSyncOffset).toHaveBeenCalledWith(0, false);

  unmount();
  pause.mockRestore();
  load.mockRestore();
  play.mockRestore();
});
