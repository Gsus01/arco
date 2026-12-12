import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "./App";
import { api } from "./api";
import type { FxProcessingEvent, ProjectSaveError } from "./types";

describe("App integration (mock backend)", () => {
  it("keeps a failed autosave visible until a successful retry", async () => {
    const { projectDir } = await api.getWorkspaceState();
    let report = (_error: ProjectSaveError) => {};
    const listener = vi.spyOn(api, "onSaveError").mockImplementation(async (cb) => {
      report = cb;
      return () => {};
    });
    const retry = vi.spyOn(api, "retryProjectSave").mockRejectedValueOnce("Sin espacio");
    try {
      render(<App />);
      await screen.findByTestId("track-count");
      act(() => report({ projectDir: "otro", message: "Otro proyecto" }));
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => report({ projectDir, message: "Error de disco" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Error de disco");
      fireEvent.click(screen.getByText("Reintentar"));
      await screen.findByText(/Sin espacio/);
      fireEvent.click(screen.getByText("Reintentar"));
      await screen.findByText("Proyecto guardado.");
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      listener.mockRestore();
      retry.mockRestore();
    }
  });

  it("boots with multitrack demo, adds a track, and toggles Global FX", async () => {
    render(<App />);

    expect(await screen.findByTestId("project-name-input")).toHaveValue(
      "Cuarteto en Re menor"
    );
    expect(screen.getByTestId("track-count")).toHaveTextContent("4 pistas");

    fireEvent.click(screen.getByTestId("add-track-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("track-count")).toHaveTextContent("5 pistas");
    });

    fireEvent.click(screen.getByTestId("global-fx-btn"));
    expect(screen.getByTestId("fx-inspector")).toBeInTheDocument();
    expect(screen.getByTestId("fx-inspector-title")).toHaveTextContent(
      "FX · Global"
    );

    fireEvent.click(screen.getByTestId("fx-close-btn"));
    expect(screen.queryByTestId("fx-inspector")).not.toBeInTheDocument();
  });

  it("shows denoise with FX closed and marks Play busy only while it starts", async () => {
    let reportProcessing: (event: FxProcessingEvent) => void = () => {};
    const onFxProcessing = vi.spyOn(api, "onFxProcessing").mockImplementation(async (listener) => {
      reportProcessing = listener;
      return () => {};
    });
    const startPlayback = api.play;
    let finishPlayback = () => {};
    const pending = new Promise<void>((resolve) => {
      finishPlayback = resolve;
    });
    const play = vi.spyOn(api, "play").mockImplementation(async () => {
      await pending;
      await startPlayback();
    });
    try {
      render(<App />);
      const playButton = await screen.findByRole("button", { name: "Reproducir" });
      const processing = within(screen.getByTestId("status-bar")).getByRole("status");
      act(() => reportProcessing({ busy: true }));
      expect(processing).toHaveTextContent("Procesando reducción de ruido…");
      expect(screen.queryByTestId("fx-inspector")).not.toBeInTheDocument();
      expect(playButton).toBeEnabled();

      fireEvent.click(playButton);
      expect(playButton).toHaveAttribute("aria-busy", "true");
      expect(playButton).toHaveAttribute("title", "Iniciando reproducción…");
      expect(playButton).toBeDisabled();
      expect(play).toHaveBeenCalledTimes(1);

      await act(async () => finishPlayback());
      expect(playButton).toHaveAttribute("aria-pressed", "true");
      expect(playButton).toHaveAttribute("aria-busy", "false");
      expect(processing).toHaveTextContent("Procesando reducción de ruido…");

      act(() => reportProcessing({ busy: false }));
      expect(processing).toBeEmptyDOMElement();
      await act(async () => api.stop());
    } finally {
      play.mockRestore();
      onFxProcessing.mockRestore();
    }
  });
});
