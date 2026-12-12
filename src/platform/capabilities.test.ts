import { describe, expect, it } from "vitest";
import { detectPlatformCapabilities } from "./capabilities";

describe("detectPlatformCapabilities", () => {
  it("switches Android to the in-app library, share sheet and FX bottom sheet", () => {
    const android = detectPlatformCapabilities(
      "Mozilla/5.0 (Linux; Android 14; 23043RP34G) AppleWebKit/537.36 Chrome/131 Safari/537.36"
    );
    expect(android).toMatchObject({
      isMobile: true,
      canPickDirectories: false,
      canRevealInExplorer: false,
      canShareFiles: true,
      needsMicPermission: true,
      needsCameraPermission: true,
      hasKeyboardShortcuts: false,
      canScaleUi: false,
      hasRawInputToggle: false,
      supportsFloatingFx: false,
      defaultFxMode: "sheet",
    });

    expect(detectPlatformCapabilities("X11 Linux x86_64").hasRawInputToggle).toBe(false);
    const desktop = detectPlatformCapabilities(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36"
    );
    expect(desktop).toMatchObject({
      isMobile: false,
      hasRawInputToggle: true,
      canPickDirectories: true,
      canShareFiles: false,
      hasKeyboardShortcuts: true,
      defaultFxMode: "floating",
    });
  });
});
