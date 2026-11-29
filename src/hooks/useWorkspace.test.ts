import { describe, expect, it } from "vitest";
import { createMockBackend } from "../mockBackend";
import {
  applySettingsPatch,
  applyTrackPatch,
  findNewlySavedTakeId,
} from "./useWorkspace";

describe("useWorkspace optimistic patch helpers", () => {
  it("merges partial project settings without wiping undefined fields", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    const updated = applySettingsPatch(project, {
      bpm: 118,
      name: undefined,
      denoise: { strength: 0.8, enabled: undefined },
    });

    expect(updated.bpm).toBe(118);
    expect(updated.name).toBe(project.name);
    expect(updated.denoise.strength).toBe(0.8);
    expect(updated.denoise.enabled).toBe(project.denoise.enabled);
    expect(updated.denoise.highPassEnabled).toBe(project.denoise.highPassEnabled);
  });

  it("updates simple track fields and skips fx-only patches", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    const fxOnly = applyTrackPatch(project, "track-1", {
      fx: { bypass: true },
    });
    expect(fxOnly).toBe(project);

    const muted = applyTrackPatch(project, "track-1", {
      muted: true,
      gain: undefined,
    });
    expect(muted.tracks[0].muted).toBe(true);
    expect(muted.tracks[0].gain).toBe(project.tracks[0].gain);
    expect(muted.tracks[1]).toBe(project.tracks[1]);
  });

  it("only returns a newly created take id when stopping recording", async () => {
    const backend = createMockBackend("multitrack");
    const { project } = await backend.getWorkspaceState();
    backend.dispose();

    const track = project.tracks[0];
    expect(track.activeTakeId).toBeTruthy();

    // Aborting during pre-delay/count-in leaves the existing active take unchanged.
    expect(findNewlySavedTakeId(project, project, track.id)).toBeNull();

    // A genuinely new take on the same track is detected so video attaches to it.
    const nextProject = {
      ...project,
      tracks: project.tracks.map((t) =>
        t.id === track.id
          ? {
              ...t,
              activeTakeId: "take-new",
              takes: [
                ...t.takes,
                {
                  id: "take-new",
                  name: "Toma nueva",
                  fileName: "take-new.wav",
                  durationSecs: 4.2,
                  peaks: [0.2, 0.5],
                  createdAt: 1,
                },
              ],
            }
          : t
      ),
    };
    expect(findNewlySavedTakeId(project, nextProject, track.id)).toBe("take-new");
  });
});
