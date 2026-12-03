import type {
  CompressorSettings,
  DenoiseSettings,
  EqSettings,
  Project,
  ReverbSettings,
  Track,
} from "../../types";

export type FxPanelMode = "floating" | "docked" | "sheet";
export type TrackFxState = "off" | "global" | "custom";

export interface FxFloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function trackHasCustomFx(track: Track): boolean {
  return track.fx.useCustom;
}

export function projectHasGlobalFx(project: Project): boolean {
  return (
    project.reverb.enabled ||
    project.denoise.enabled ||
    Boolean(project.denoise.declipEnabled) ||
    project.masterEq.enabled ||
    project.masterCompressor.enabled
  );
}

export function getTrackFxState(track: Track): TrackFxState {
  if (track.fx.bypass) return "off";
  if (track.fx.useCustom) return "custom";
  return "global";
}

function listEnabledModules(
  reverb: ReverbSettings,
  denoise: DenoiseSettings,
  eq: EqSettings,
  comp: CompressorSettings
): string[] {
  const parts: string[] = [];
  if (reverb.enabled) parts.push("Reverb");
  if (denoise.declipEnabled) parts.push("De-clip");
  if (denoise.enabled) parts.push("Ruido");
  if (eq.enabled) parts.push("EQ");
  if (comp.enabled) parts.push("Compresor");
  return parts;
}

export function describeTrackFx(track: Track, project: Project): string {
  if (track.fx.bypass) {
    return `FX de ${track.name}: Desactivados · Clic para abrir`;
  }
  if (track.fx.useCustom) {
    const active = listEnabledModules(
      track.fx.reverb,
      track.fx.denoise,
      track.fx.eq,
      track.fx.compressor
    );
    return active.length > 0
      ? `FX de ${track.name}: Propios (${active.join(" · ")}) · Clic para editar`
      : `FX de ${track.name}: Propios (ninguno activo) · Clic para editar`;
  }
  if (project.fxBypass) {
    return `FX de ${track.name}: Globales (apagados) · Clic para editar`;
  }
  const globals = listEnabledModules(
    project.reverb,
    project.denoise,
    project.masterEq,
    project.masterCompressor
  );
  return globals.length > 0
    ? `FX de ${track.name}: Globales (${globals.join(" · ")}) · Clic para personalizar`
    : `FX de ${track.name}: Globales · Clic para editar`;
}
