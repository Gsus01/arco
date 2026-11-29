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
