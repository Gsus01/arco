import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMockBackend,
  generateMusicalPeaks,
  getInitialScenarioFxUi,
  isMockBackendEnabled,
  parseMockScenario,
  type MockBackendHandle,
} from "./mockBackend";
import type { ExportProgressEvent, TelemetrySnapshot } from "./types";

describe("mockBackend helpers", () => {
  it("parses valid scenarios and defaults to multitrack", () => {
    expect(parseMockScenario("")).toBe("multitrack");
    expect(parseMockScenario("?scenario=unknown")).toBe("multitrack");
    expect(parseMockScenario("?scenario=empty")).toBe("empty");
    expect(parseMockScenario("?scenario=recording")).toBe("recording");
    expect(parseMockScenario("?scenario=fx-open")).toBe("fx-open");
    expect(parseMockScenario("?scenario=fx-floating")).toBe("fx-floating");
  });

  it("enables mock backend in browser / jsdom and exposes scenario FX UI defaults", () => {
    expect(isMockBackendEnabled("")).toBe(true);
    expect(isMockBackendEnabled("?mock=1")).toBe(true);
    expect(getInitialScenarioFxUi("?scenario=fx-open")).toEqual({
      target: "global",
      mode: "docked",
    });
    expect(getInitialScenarioFxUi("?scenario=fx-floating")).toEqual({
      target: "global",
      mode: "floating",
    });
    expect(getInitialScenarioFxUi("?scenario=multitrack")).toEqual({
      target: null,
      mode: null,
    });
  });

  it("generates bounded deterministic waveform peaks", () => {
    const a = generateMusicalPeaks(7, 64);
    const b = generateMusicalPeaks(7, 64);
    expect(a).toEqual(b);
    expect(a).toHaveLength(64);
    for (const v of a) {
      expect(v).toBeGreaterThanOrEqual(0.03);
      expect(v).toBeLessThanOrEqual(0.96);
    }
  });
});

describe("createMockBackend", () => {
  const handles: MockBackendHandle[] = [];
  const track = (h: MockBackendHandle) => {
    handles.push(h);
    return h;
  };

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.dispose();
    }
  });

  it("builds distinct empty, multitrack, and recording scenarios", async () => {
    const empty = track(createMockBackend("empty"));
    const wsEmpty = await empty.getWorkspaceState();
    expect(wsEmpty.project.tracks).toHaveLength(4);
    expect(wsEmpty.project.tracks.every((t) => t.takes.length === 0)).toBe(true);

    const multi = track(createMockBackend("multitrack"));
    const wsMulti = await multi.getWorkspaceState();
    expect(wsMulti.project.tracks[0].takes.length).toBeGreaterThan(1);
    expect(wsMulti.project.tracks[1].fx.useCustom).toBe(true);
    expect(wsMulti.project.tracks[3].fx.bypass).toBe(true);

    const rec = track(createMockBackend("recording"));
    const snap = await new Promise<TelemetrySnapshot>((resolve) => {
      void rec.onTelemetry((s) => resolve(s));
    });
    expect(snap.mode).toBe("recording");
    expect(snap.recordingTrackId).toBe("track-1");
    expect(snap.recordingPeaks.length).toBeGreaterThan(0);
  });

  it("handles track CRUD, FX forking, resetAll, and settings clamping", async () => {
    const backend = track(createMockBackend("multitrack"));

    const updatedSettings = await backend.updateProjectSettings({
      bpm: 999,
      beatsPerBar: 3,
      latencyCompensationMs: -10,
    });
    expect(updatedSettings.bpm).toBe(300);
    expect(updatedSettings.beatsPerBar).toBe(3);
    expect(updatedSettings.latencyCompensationMs).toBe(0);

    const added = await backend.addTrack("Contrabajo");
    const newTrack = added.tracks[added.tracks.length - 1];
    expect(newTrack.name).toBe("Contrabajo");
    expect(newTrack.fx.useCustom).toBe(false);

    // Editing a track FX module forks Global FX into custom FX
    const forked = await backend.updateTrack(newTrack.id, {
      fx: { eq: { enabled: true, lowDb: 2, midDb: -1, highDb: 1 } },
    });
    const forkedTrack = forked.tracks.find((t) => t.id === newTrack.id)!;
    expect(forkedTrack.fx.useCustom).toBe(true);
    expect(forkedTrack.fx.eq.lowDb).toBe(2);
    expect(forkedTrack.fx.reverb.enabled).toBe(forked.reverb.enabled);

    const reset = await backend.updateTrack(newTrack.id, {
      fx: { resetAll: true },
    });
    expect(reset.tracks.find((t) => t.id === newTrack.id)!.fx.useCustom).toBe(
      false
    );

    const afterDelete = await backend.deleteTrack(newTrack.id);
    expect(afterDelete.tracks.some((t) => t.id === newTrack.id)).toBe(false);
  });

  it("saves or discards recorded takes and supports noise capture cancel", async () => {
    const backend = track(createMockBackend("multitrack"));
    const before = (await backend.getWorkspaceState()).project.tracks[0].takes.length;

    await backend.startRecord("track-1");
    await expect(backend.captureNoiseProfile(null)).rejects.toThrow(/ocupado/);
    const afterDiscard = await backend.stopRecord(false);
    expect(afterDiscard.tracks[0].takes).toHaveLength(before);

    await backend.startRecord("track-1");
    const afterSave = await backend.stopRecord(true);
    expect(afterSave.tracks[0].takes).toHaveLength(before + 1);

    const capturePromise = backend.captureNoiseProfile(null);
    await expect(backend.startRecord("track-1")).rejects.toThrow(/ocupado/);
    await backend.cancelNoiseCapture();
    await expect(capturePromise).rejects.toThrow(/cancelada/i);

    const captured = await backend.captureNoiseProfile(null);
    expect(captured.denoise.profileMeta?.spectrumBands).toHaveLength(48);
  });

  it("allows Play while a newly saved take is being denoised", async () => {
    vi.useFakeTimers();
    const backend = createMockBackend("recording");
    try {
      await backend.updateProjectSettings({ denoise: { enabled: true } });
      const processing = vi.fn();
      const telemetry = vi.fn();
      await backend.onFxProcessing(processing);
      await backend.onTelemetry(telemetry);
      await backend.stopRecord(true);
      expect(processing).toHaveBeenLastCalledWith({ busy: true });

      await backend.play();
      expect(telemetry).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "playing" }));
      expect(processing).toHaveBeenLastCalledWith({ busy: true });

      await vi.advanceTimersByTimeAsync(90);
      expect(processing).toHaveBeenLastCalledWith({ busy: false });
    } finally {
      backend.dispose();
      vi.useRealTimers();
    }
  });

  it("emits export progress and respects solo filtering", async () => {
    const backend = track(createMockBackend("multitrack"));
    await backend.updateTrack("track-1", { solo: true });

    const progressEvents: ExportProgressEvent[] = [];
    const unlisten = await backend.onExportProgress((ev) =>
      progressEvents.push(ev)
    );

    const summary = await backend.exportProjectWav("/tmp/mix.wav", true);
    unlisten();

    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(summary.outputPath).toBe("/tmp/mix.wav");
    expect(summary.tracksIncluded).toBe(1);
    expect(summary.peakDb).toBe(-1.0);
  });
});

describe("mockBackend project library (mobile project manager)", () => {
  it("preserves an existing project when its folder is selected for creation", async () => {
    const backend = createMockBackend("multitrack");
    try {
      const current = await backend.getWorkspaceState();
      await expect(backend.createProject(current.projectDir, "Otro")).rejects.toThrow("Ya hay");
      expect(await backend.getWorkspaceState()).toEqual(current);
    } finally {
      backend.dispose();
    }
  });

  it("lists, creates, renames and deletes library projects like the Rust commands", async () => {
    const backend = createMockBackend("multitrack");
    try {
      const initial = await backend.listLibraryProjects();
      expect(initial.map((p) => p.name)).toContain("Cuarteto en Re menor");
      expect(initial).toHaveLength(3);

      const ws = await backend.createLibraryProject("Dúo / Re menor");
      expect(ws.project.name).toBe("Dúo / Re menor");
      expect(ws.projectDir).toBe("/Users/demo/ArcoProjects/Dúo___Re_menor");

      const old = initial.find((p) => p.name === "Cuarteto en Re menor")!;
      const renamed = await backend.renameLibraryProject(old.directory, "Cuarteto revisado");
      expect(renamed.find((p) => p.directory === old.directory)?.name).toBe(
        "Cuarteto revisado"
      );

      await expect(backend.deleteLibraryProject(ws.projectDir)).rejects.toThrow(
        /proyecto abierto/
      );
      const afterDelete = await backend.deleteLibraryProject(old.directory);
      expect(afterDelete.some((p) => p.directory === old.directory)).toBe(false);

      await backend.openProject(initial.find((p) => p.name === "Dúo Bach")!.directory);
      // No save dialog on Android: a null path exports into the app cache for sharing.
      const summary = await backend.exportProjectWav(null, true);
      expect(summary.outputPath).toMatch(/cache\/exports\/Dúo_Bach\.wav$/);

      const collage = await backend.exportVideoCollage(null, {
        aspectRatio: "9:16",
        layout: "grid",
        trackOrder: [],
        borderWidth: 6,
        borderColor: "#111215",
        showLabels: false,
        normalizeAudio: true,
        fps: 30,
      });
      expect(collage.width).toBe(1080);
      expect(collage.height).toBe(1920);
      expect(collage.tracksIncluded).toBe(4);
      expect(collage.outputPath).toMatch(/cache\/exports\/Dúo_Bach_video\.mp4$/);

      const individual = await backend.exportVideoIndividual(null, {
        audioMode: "trackAudio",
        includeMasterWav: true,
        normalizeAudio: true,
        fps: 30,
      });
      expect(individual.tracksIncluded).toBe(4);
      expect(individual.outputFiles).toHaveLength(5);
      expect(individual.outputFiles[4]).toMatch(/_master\.wav$/);
      expect(
        await backend.saveToDownloads(individual.outputFiles[0], "Duo_Bach")
      ).toMatch(/^Descargas\/Arco\/Duo_Bach\//);
    } finally {
      backend.dispose();
    }
  });

  it("attaches video capture metadata 1:1 to a recorded take", async () => {
    const backend = createMockBackend("empty");
    try {
      await backend.updateProjectSettings({ preDelaySecs: 0, countInBars: 0 });
      const capId = await backend.beginVideoCapture("mp4");
      await backend.startRecord("track-1");
      const saved = await backend.stopRecord(true);
      const takeId = saved.tracks[0].activeTakeId!;
      const withVideo = await backend.finishVideoCapture({
        captureId: capId,
        trackId: "track-1",
        takeId,
        videoStartOffsetMs: 320.5,
        width: 1280,
        height: 720,
        mirrored: true,
      });
      const take = withVideo.tracks[0].takes.find((t) => t.id === takeId)!;
      expect(take.videoFileName).toMatch(/^take_video_.*\.mp4$/);
      expect(take.videoStartOffsetMs).toBe(320.5);
      expect(take.videoMirrored).toBe(true);
    } finally {
      backend.dispose();
    }
  });
});
