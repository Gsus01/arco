import { isMockBackendEnabled, isTauriRuntime } from "../mockBackend";

export interface PlatformCapabilities {
  readonly isTauri: boolean;
  readonly isMock: boolean;
  /** Touch-first mobile OS (Android). */
  readonly isMobile: boolean;
  /** Native folder / save-file dialogs (desktop only; Android uses the in-app library). */
  readonly canPickDirectories: boolean;
  readonly canRevealInExplorer: boolean;
  /** Share sheet + "save to Downloads" for exported WAVs. */
  readonly canShareFiles: boolean;
  /** RECORD_AUDIO must be granted at runtime before capturing. */
  readonly needsMicPermission: boolean;
  /** CAMERA must be granted at runtime before opening the camera preview. */
  readonly needsCameraPermission: boolean;
  readonly hasKeyboardShortcuts: boolean;
  /** Ctrl +/− interface zoom. */
  readonly canScaleUi: boolean;
  /** WASAPI RAW toggle (desktop capture path). */
  readonly hasRawInputToggle: boolean;
  readonly supportsFloatingFx: boolean;
  readonly defaultFxMode: "floating" | "docked" | "sheet";
}

/** Android WebView (or an Android UA in the browser preview, e.g. Playwright "Pixel 7"). */
export function isAndroidUserAgent(userAgent: string): boolean {
  return /Android/i.test(userAgent);
}

export function detectPlatformCapabilities(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : ""
): PlatformCapabilities {
  const isTauri = isTauriRuntime();
  const isMock = isMockBackendEnabled();
  const isMobile = isAndroidUserAgent(userAgent);
  return {
    isTauri,
    isMock,
    isMobile,
    canPickDirectories: !isMobile,
    canRevealInExplorer: isTauri && !isMobile,
    canShareFiles: isMobile,
    needsMicPermission: isMobile,
    needsCameraPermission: isMobile,
    hasKeyboardShortcuts: !isMobile,
    canScaleUi: !isMobile,
    hasRawInputToggle: /Windows NT/i.test(userAgent),
    supportsFloatingFx: !isMobile,
    defaultFxMode: isMobile ? "sheet" : "floating",
  };
}

export const platformCapabilities: PlatformCapabilities =
  detectPlatformCapabilities();
