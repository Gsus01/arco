import { describe, expect, it } from "vitest";
import { createMockBackend } from "../mockBackend";
import { applySettingsPatch, applyTrackPatch } from "./useWorkspace";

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
});
