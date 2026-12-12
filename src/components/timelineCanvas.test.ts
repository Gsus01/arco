import { expect, it } from "vitest";
import { barStride } from "./timelineCanvas";
import { formatTime } from "../utils/format";

it("keeps long-session ruler labels spaced and aligned with the grid", () => {
  for (const width of [0.05, 0.8, 12, 45, 80]) {
    const stride = barStride(width, 55);
    expect(stride * width).toBeGreaterThanOrEqual(55);
    expect(stride % barStride(width, 10)).toBe(0);
  }
});

it("rounds through the minute boundary without showing 60 seconds", () => {
  expect(formatTime(59.99)).toBe("01:00.0");
  expect(formatTime(-119.98)).toBe("-02:00.0");
});
