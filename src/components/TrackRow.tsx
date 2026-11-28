import React, { useEffect, useRef, useState } from "react";
import { Circle, MoreHorizontal, Power, Trash2, Volume2 } from "lucide-react";
import type { Project, Track } from "../types";
import {
  describeTrackFx,
  getTrackFxState,
  projectHasGlobalFx,
} from "./fx/FxInspector";
import { PanKnob } from "./PanKnob";
import { WaveformCanvas } from "./WaveformCanvas";

interface TrackRowProps {
  track: Track;
  project: Project;
  index: number;
  accentColor: string;
  selected: boolean;
  isRecordingThis: boolean;
  isSavingThis: boolean;
  anyRecording: boolean;
  playheadSecs: number;
  visibleDuration: number;
  laneWidthPx: number | null;
  trackHeightPx: number;
  recordingDurationSecs: number;
  recordingPeaks: number[];
  bpm: number;
  beatsPerBar: number;
  onSelect: () => void;
  onOpenTrackFx: () => void;
  onToggleTrackFxBypass: () => void;
  onRecordToggle: () => void;
  onUpdate: (patch: {
    name?: string;
    gain?: number;
    pan?: number;
    muted?: boolean;
    solo?: boolean;
    offsetMs?: number;
    activeTakeId?: string | null;
  }) => void;
  onDeleteTrack: () => void;
  onDeleteTake: (takeId: string) => void;
  onSeek: (secs: number) => void;
}

function gainToDbLabel(gain: number): string {
  if (gain <= 0.005) return "-∞";
  const db = 20 * Math.log10(gain);
  const rounded = Math.round(db * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} dB`;
}

export const TrackRow: React.FC<TrackRowProps> = ({
  track,
  project,
  index,
  accentColor,
  selected,
  isRecordingThis,
  isSavingThis,
  anyRecording,
  playheadSecs,
  visibleDuration,
  laneWidthPx,
  trackHeightPx,
  recordingDurationSecs,
  recordingPeaks,
  bpm,
  beatsPerBar,
  onSelect,
  onOpenTrackFx,
  onToggleTrackFxBypass,
  onRecordToggle,
  onUpdate,
  onDeleteTrack,
  onDeleteTake,
  onSeek,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDelete(false);
      return;
    }
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    return () => window.removeEventListener("mousedown", onOutside);
  }, [menuOpen]);

  const activeTake =
    track.takes.find((t) => t.id === track.activeTakeId) ?? null;

  const fxState = getTrackFxState(track);
  const globalFxOn = projectHasGlobalFx(project);
  const fxTooltip = describeTrackFx(track, project);
  const fxVisualClass = project.fxBypass
    ? "fx-global-muted"
    : fxState === "off"
    ? "fx-off"
    : fxState === "custom"
    ? "fx-custom"
    : globalFxOn
    ? "fx-global-on"
    : "fx-global-idle";
  const fxLabel =
    fxState === "off" ? "Sin FX" : fxState === "custom" ? "Propios" : "Global";

  return (
    <div
      className={`track-row ${selected ? "selected" : ""} ${
        isRecordingThis ? "recording" : ""
      } ${trackHeightPx < 84 ? "compact" : ""}`}
      style={{ height: trackHeightPx }}
      onClick={onSelect}
    >
      <div className="track-header-panel">
        <div
          className="track-color-strip"
          style={{ backgroundColor: accentColor }}
        />

        <div className="track-header-inner">
          <div className="track-top-row">
            <span className="track-index">{index + 1}</span>
            <input
              className="track-name-input"
              value={track.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              onClick={(e) => e.stopPropagation()}
              aria-label="Nombre de la pista"
            />

            <div className="track-toggles" onClick={(e) => e.stopPropagation()}>
              <button
                className={`track-chip rec-chip ${isRecordingThis ? "active" : ""}`}
                onClick={() => {
                  onSelect();
                  onRecordToggle();
                }}
                disabled={anyRecording && !isRecordingThis}
                title={isRecordingThis ? "Parar y guardar" : "Grabar (R)"}
              >
                <Circle size={9} fill="currentColor" />
              </button>
              <button
                className={`track-chip mute-chip ${track.muted ? "active" : ""}`}
                onClick={() => onUpdate({ muted: !track.muted })}
                title="Silenciar (M)"
              >
                M
              </button>
              <button
                className={`track-chip solo-chip ${track.solo ? "active" : ""}`}
                onClick={() => onUpdate({ solo: !track.solo })}
                title="Solo (S)"
              >
                S
              </button>

              <div className="track-menu-anchor" ref={menuRef}>
                <button
                  className={`track-chip more-chip ${menuOpen ? "active" : ""}`}
                  onClick={() => setMenuOpen((v) => !v)}
                  title="Opciones de pista"
                >
                  <MoreHorizontal size={13} />
                </button>
                {menuOpen && (
                  <div className="popover-panel track-popover">
                    <div className="popover-section">
                      <div className="popover-row">
                        <span>Desfase (ms)</span>
                        <div className="num-stepper">
                          <button
                            type="button"
                            className="step-btn"
                            onClick={() =>
                              onUpdate({
                                offsetMs: Math.max(-150, Math.round(track.offsetMs) - 1),
                              })
                            }
                            title="Adelantar 1 ms"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            className="stepper-input"
                            min={-150}
                            max={150}
                            step={1}
                            value={Math.round(track.offsetMs)}
                            onChange={(e) =>
                              onUpdate({
                                offsetMs: parseFloat(e.target.value) || 0,
                              })
                            }
                          />
                          <button
                            type="button"
                            className="step-btn"
                            onClick={() =>
                              onUpdate({
                                offsetMs: Math.min(150, Math.round(track.offsetMs) + 1),
                              })
                            }
                            title="Atrasar 1 ms"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="popover-hint">
                        Alineación fina de la pista (+ atrasa, − adelanta).
                      </div>
                    </div>

                    {activeTake && (
                      <button
                        className="popover-action-btn"
                        disabled={anyRecording}
                        onClick={() => {
                          onDeleteTake(activeTake.id);
                          setMenuOpen(false);
                        }}
                      >
                        <Trash2 size={13} />
                        <span>Borrar {activeTake.name}</span>
                      </button>
                    )}

                    <button
                      className={`popover-action-btn danger ${
                        confirmDelete ? "confirming" : ""
                      }`}
                      disabled={anyRecording}
                      onClick={() => {
                        if (track.takes.length > 0 && !confirmDelete) {
                          setConfirmDelete(true);
                          return;
                        }
                        setMenuOpen(false);
                        onDeleteTrack();
                      }}
                    >
                      <Trash2 size={13} />
                      <span>
                        {confirmDelete
                          ? "¿Seguro? Pulsa de nuevo para eliminar"
                          : "Eliminar pista"}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="track-mixer-row" onClick={(e) => e.stopPropagation()}>
            <div className="fader-group" title={`Volumen: ${gainToDbLabel(track.gain)}`}>
              <Volume2 size={12} className="fader-icon" />
              <input
                type="range"
                className="studio-fader"
                min={0}
                max={1.5}
                step={0.01}
                value={track.gain}
                onDoubleClick={() => onUpdate({ gain: 0.85 })}
                onChange={(e) => onUpdate({ gain: parseFloat(e.target.value) })}
              />
              <span className="fader-readout">{gainToDbLabel(track.gain)}</span>
            </div>

            <PanKnob
              value={track.pan}
              onChange={(pan) => onUpdate({ pan })}
            />
          </div>

          <div className="track-bottom-row" onClick={(e) => e.stopPropagation()}>
            {track.takes.length > 0 ? (
              <select
                className="take-pill-select"
                value={track.activeTakeId ?? ""}
                onChange={(e) =>
                  onUpdate({
                    activeTakeId: e.target.value === "" ? null : e.target.value,
                  })
                }
              >
                {track.takes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {t.durationSecs.toFixed(1)}s
                  </option>
                ))}
              </select>
            ) : (
              <span className="no-takes-hint">Sin tomas</span>
            )}

            {Math.abs(track.offsetMs) >= 0.5 && (
              <span
                className="offset-badge"
                onClick={() => setMenuOpen(true)}
                title="Desfase activo"
              >
                {track.offsetMs > 0 ? "+" : ""}
                {Math.round(track.offsetMs)}ms
              </span>
            )}

            {/* 3-State Split Track FX Pill: Power Toggle + State Label */}
            <div className={`track-fx-split ${fxVisualClass}`} title={fxTooltip}>
              <button
                type="button"
                className="track-fx-power"
                onClick={() => {
                  onSelect();
                  onToggleTrackFxBypass();
                }}
                title={
                  track.fx.bypass
                    ? "Reactivar efectos en esta pista"
                    : "Desactivar efectos en esta pista (escuchar original)"
                }
              >
                <Power size={9.5} />
              </button>
              <button
                type="button"
                className="track-fx-label"
                onClick={() => {
                  onSelect();
                  onOpenTrackFx();
                }}
              >
                {fxLabel}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        className="track-lane"
        style={laneWidthPx ? { width: laneWidthPx, minWidth: laneWidthPx } : undefined}
      >
        <WaveformCanvas
          peaks={activeTake?.peaks ?? []}
          takeLabel={
            activeTake
              ? `${activeTake.name} · ${activeTake.durationSecs.toFixed(1)}s`
              : null
          }
          takeDurationSecs={activeTake?.durationSecs ?? 0}
          visibleDuration={visibleDuration}
          playheadSecs={playheadSecs}
          offsetMs={track.offsetMs}
          bpm={bpm}
          beatsPerBar={beatsPerBar}
          accentColor={accentColor}
          isRecording={isRecordingThis}
          isSaving={isSavingThis}
          recordingDurationSecs={recordingDurationSecs}
          recordingPeaks={recordingPeaks}
          muted={track.muted}
          onSeek={onSeek}
        />
      </div>
    </div>
  );
};
