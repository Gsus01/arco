import { describe, expect, it } from "vitest";
import type { VideoAspectRatio, VideoLayoutPreset } from "../types";
import { computeSafeFrame, computeVideoLayout, getAvailablePresetsForCount } from "./videoLayout";

const RATIOS: VideoAspectRatio[] = ["9:16", "16:9", "1:1", "4:5"];
const PRESETS: VideoLayoutPreset[] = [
  "auto",
  "single",
  "verticalStack",
  "horizontalSplit",
  "featuredTop",
  "grid",
];

describe("computeVideoLayout", () => {
  it("produces even, bounded, non-overlapping cells for 1..6 tracks across all aspect ratios", () => {
    for (let count = 1; count <= 6; count++) {
      for (const ratio of RATIOS) {
        for (const preset of PRESETS) {
          for (const border of [0, 6, 12, 20]) {
            const { canvas, cells } = computeVideoLayout(count, ratio, preset, border);
            expect(canvas.width % 2).toBe(0);
            expect(canvas.height % 2).toBe(0);
            expect(cells).toHaveLength(count);

            for (let i = 0; i < cells.length; i++) {
              const c = cells[i];
              expect(c.width).toBeGreaterThanOrEqual(2);
              expect(c.height).toBeGreaterThanOrEqual(2);
              expect(c.width % 2).toBe(0);
              expect(c.height % 2).toBe(0);
              expect(c.x + c.width).toBeLessThanOrEqual(canvas.width);
              expect(c.y + c.height).toBeLessThanOrEqual(canvas.height);

              for (let j = i + 1; j < cells.length; j++) {
                const o = cells[j];
                const overlaps =
                  c.x < o.x + o.width &&
                  o.x < c.x + c.width &&
                  c.y < o.y + o.height &&
                  o.y < c.y + c.height;
                expect(overlaps).toBe(false);
              }
            }
          }
        }
      }
    }
  });

  it("offers layout choices tailored to the active track count", () => {
    expect(getAvailablePresetsForCount(1, "9:16")).toHaveLength(1);
    expect(getAvailablePresetsForCount(2, "9:16").map((p) => p.value)).toEqual([
      "verticalStack",
      "horizontalSplit",
    ]);
    expect(getAvailablePresetsForCount(3, "9:16").map((p) => p.value)).toEqual([
      "featuredTop",
      "verticalStack",
      "horizontalSplit",
    ]);
    expect(getAvailablePresetsForCount(4, "9:16").map((p) => p.value)).toEqual([
      "grid",
      "verticalStack",
      "horizontalSplit",
    ]);
  });
});

describe("computeSafeFrame", () => {
  it("dims the sides for a portrait cell", () => {
    expect(computeSafeFrame(16 / 9, 9 / 16)).toEqual({
      widthPct: 31.640625,
      heightPct: 100,
      leftPct: 34.1796875,
      topPct: 0,
    });
  });

  it("dims the top and bottom for a wide strip", () => {
    expect(computeSafeFrame(16 / 9, 64 / 9)).toEqual({
      widthPct: 100,
      heightPct: 25,
      leftPct: 0,
      topPct: 37.5,
    });
  });

  it("keeps the full frame when the aspects match", () => {
    expect(computeSafeFrame(16 / 9, 16 / 9)).toEqual({
      widthPct: 100,
      heightPct: 100,
      leftPct: 0,
      topPct: 0,
    });
  });

  it("uses the selected track's cell in a three-track featured layout", () => {
    const { cells } = computeVideoLayout(3, "9:16", "featuredTop", 6);
    const widths = cells.map(({ width, height }) => computeSafeFrame(16 / 9, width / height).widthPct);
    expect(widths[0]).toBeCloseTo(100 * (1068 / 952) / (16 / 9));
    expect(widths[1]).toBeCloseTo(100 * (532 / 950) / (16 / 9));
    expect(widths[2]).toBeCloseTo(100 * (530 / 950) / (16 / 9));
  });
});
