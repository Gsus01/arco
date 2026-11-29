import { isMockBackendEnabled, isTauriRuntime } from "../mockBackend";

export interface PlatformCapabilities {
  readonly isTauri: boolean;
  readonly isMock: boolean;
  readonly canPickDirectories: boolean;
  readonly canRevealInExplorer: boolean;
  readonly supportsFloatingFx: boolean;
  readonly defaultFxMode: "floating" | "docked" | "sheet";
}

export function detectPlatformCapabilities(): PlatformCapabilities {
  const isTauri = isTauriRuntime();
  const isMock = isMockBackendEnabled();
  // Desktop & web preview capabilities; mobile/Android (#5) overrides via this seam.
  return {
    isTauri,
    isMock,
    canPickDirectories: true,
    canRevealInExplorer: isTauri,
    supportsFloatingFx: true,
    defaultFxMode: "floating",
  };
}

export const platformCapabilities: PlatformCapabilities =
  detectPlatformCapabilities();
