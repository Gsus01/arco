import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Circle, MoreHorizontal, Power, Trash2, Video, Volume2 } from "lucide-react";
import type { Project, Track } from "../types";
import {
  describeTrackFx,
  getTrackFxState,
  projectHasGlobalFx,
} from "./fx/FxInspector";
import { NumberStepper } from "./NumberStepper";
import { PanKnob } from "./PanKnob";
import { WaveformCanvas } from "./WaveformCanvas";

interface TrackRowProps {
  track: Track;
  project: Project;
  index: number;
  accentColor: string;
  selected: boolean;
  isEditingFx: boolean;
  isRecordingThis: boolean;
  isSavingThis: boolean;
  anyRecording: boolean;
  playheadSecs: number;
  visibleDuration: number;
  laneWidthPx: number | null;
  trackHeightPx: number;
  /** Phone layout: Rec/Mute/Solo/FX chips only; mixer + takes move to a bottom sheet. */
  compact?: boolean;
  recordingDurationSecs: number;
  recordingPeaks: number[];
  bpm: number;
  beatsPerBar: number;
  onSelect: (trackId: string) => void;
  onOpenTrackFx: (trackId: string) => void;
  onOpenTakeVideo: (trackId: string) => void;
  onToggleTrackFxBypass: (trackId: string) => void;
  onRecordToggle: (trackId: string) => void;
  onUpdate: (trackId: string, patch: {
    name?: string;
    gain?: number;
    pan?: number;
    muted?: boolean;
    solo?: boolean;
    offsetMs?: number;
    activeTakeId?: string | null;
  }) => void;
  onDeleteTrack: (trackId: string) => void;
  onDeleteTake: (trackId: string, takeId: string) => void;
  onSeek: (secs: number) => void;
}

const NO_PEAKS: number[] = [];

function gainToDbLabel(gain: number): string {
  if (gain <= 0.005) return "-∞";
  const db = 20 * Math.log10(gain);
  const rounded = Math.round(db * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} dB`;
}

const TrackRowImpl: React.FC<TrackRowProps> = ({
  track,
  project,
  index,
  accentColor,
  selected,
  isEditingFx,
  isRecordingThis,
  isSavingThis,
  anyRecording,
  playheadSecs,
  visibleDuration,
  laneWidthPx,
  trackHeightPx,
  compact = false,
  recordingDurationSecs,
  recordingPeaks,
  bpm,
  beatsPerBar,
  onSelect: onSelectTrack,
  onOpenTrackFx: onOpenTrackFxFor,
  onOpenTakeVideo,
  onToggleTrackFxBypass: onToggleTrackFxBypassFor,
  onRecordToggle: onRecordToggleFor,
  onUpdate: onUpdateTrack,
  onDeleteTrack: onDeleteTrackById,
  onDeleteTake: onDeleteTakeOf,
  onSeek,
}) => {
  // Parent callbacks are stable and keyed by track id so React.memo can skip this row
  // when only unrelated telemetry changes.
  const trackId = track.id;
  const onSelect = () => onSelectTrack(trackId);
  const onOpenTrackFx = () => onOpenTrackFxFor(trackId);
  const onToggleTrackFxBypass = () => onToggleTrackFxBypassFor(trackId);
  const onRecordToggle = () => onRecordToggleFor(trackId);
  const onUpdate = (patch: Parameters<TrackRowProps["onUpdate"]>[1]) =>
    onUpdateTrack(trackId, patch);
  const onDeleteTrack = () => onDeleteTrackById(trackId);
  const onDeleteTake = (takeId: string) => onDeleteTakeOf(trackId, takeId);

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const activeTake =
    track.takes.find((t) => t.id === track.activeTakeId) ?? null;

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    const button = moreButtonRef.current;
    if (!menuOpen || compact || !popover || !button) return;

    const rect = button.getBoundingClientRect();
    const { width, height } = popover.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const below = rect.bottom + 7;
    const top =
      below + height <= window.innerHeight - 8
        ? below
        : Math.max(8, rect.top - height - 7);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  }, [menuOpen, compact, activeTake?.name, confirmDelete]);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDelete(false);
      return;
    }
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    if (compact) return () => window.removeEventListener("mousedown", onOutside);

    const close = () => setMenuOpen(false);
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node) || !popoverRef.current?.contains(e.target)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menuOpen, compact]);

  const fxState = getTrackFxState(track);
  const globalFxOn = projectHasGlobalFx(project);
  const fxTooltip = describeTrackFx(track, project);

  // Pure 3-state color language — label ALWAYS reads "FX"!
  // Gray = Off · Violet = Global · Cyan = Custom
  const fxVisualClass =
    fxState === "off"
      ? "fx-off"
      : fxState === "custom"
      ? "fx-custom"
      : project.fxBypass
      ? "fx-off"
      : globalFxOn
      ? "fx-global-on"
      : "fx-global-idle";

  const recChip = (
    <button
      className={`track-chip rec-chip ${isRecordingThis ? "active" : ""}`}
      data-testid="track-record-btn"
      aria-label={isRecordingThis ? `Parar grabación en ${track.name}` : `Grabar ${track.name}`}
      aria-pressed={isRecordingThis}
      onClick={() => {
        onSelect();
        onRecordToggle();
      }}
      disabled={anyRecording && !isRecordingThis}
      title={isRecordingThis ? "Parar y guardar" : "Grabar (R)"}
    >
      <Circle size={9} fill="currentColor" />
    </button>
  );

  const muteChip = (
    <button
      className={`track-chip mute-chip ${track.muted ? "active" : ""}`}
      data-testid="track-mute-btn"
      aria-label={`Silenciar ${track.name}`}
      aria-pressed={track.muted}
      onClick={() => onUpdate({ muted: !track.muted })}
      title="Silenciar (M)"
    >
      M
    </button>
  );

  const soloChip = (
    <button
      className={`track-chip solo-chip ${track.solo ? "active" : ""}`}
      data-testid="track-solo-btn"
      aria-label={`Solo ${track.name}`}
      aria-pressed={track.solo}
      onClick={() => onUpdate({ solo: !track.solo })}
      title="Solo (S)"
    >
      S
    </button>
  );

  const mixerControls = (
    <>
      <div className="fader-group" title={`Volumen: ${gainToDbLabel(track.gain)}`}>
        <Volume2 size={12} className="fader-icon" />
        <input
          type="range"
          className="studio-fader"
          data-testid="track-gain-slider"
          aria-label={`Volumen de ${track.name}`}
          min={0}
          max={1.5}
          step={0.01}
          value={track.gain}
          onDoubleClick={() => onUpdate({ gain: 0.85 })}
          onChange={(e) => onUpdate({ gain: parseFloat(e.target.value) })}
        />
        <span className="fader-readout">{gainToDbLabel(track.gain)}</span>
      </div>

      <PanKnob value={track.pan} onChange={(pan) => onUpdate({ pan })} />
    </>
  );

  const takeSelect =
    track.takes.length > 0 ? (
      <select
        className="take-pill-select"
        data-testid="track-take-select"
        aria-label={`Toma activa de ${track.name}`}
        value={track.activeTakeId ?? ""}
        onChange={(e) =>
          onUpdate({
            activeTakeId: e.target.value === "" ? null : e.target.value,
          })
        }
      >
        {track.takes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name} · {t.durationSecs.toFixed(1)}s{t.videoFileName ? " · Vídeo" : ""}
          </option>
        ))}
      </select>
    ) : (
      <span className="no-takes-hint">Sin tomas</span>
    );

  // Color-coded 3-state FX button: ALWAYS reads "FX"
  const fxSplit = (
    <div
      className={`track-fx-split ${fxVisualClass} ${isEditingFx ? "editing" : ""}`}
      title={fxTooltip}
    >
      <button
        type="button"
        className="track-fx-power"
        data-testid="track-fx-power-btn"
        aria-label={
          track.fx.bypass ? `Activar FX en ${track.name}` : `Desactivar FX en ${track.name}`
        }
        aria-pressed={!track.fx.bypass}
        onClick={() => {
          onSelect();
          onToggleTrackFxBypass();
        }}
        title={
          track.fx.bypass ? `Activar FX en ${track.name}` : `Desactivar FX en ${track.name}`
        }
      >
        <Power size={9.5} />
      </button>
      <button
        type="button"
        className="track-fx-label"
        data-testid="track-fx-btn"
        data-fx-state={fxState}
        aria-label={`Abrir FX de ${track.name}`}
        aria-pressed={isEditingFx}
        onClick={() => {
          onSelect();
          onOpenTrackFx();
        }}
      >
        FX
      </button>
    </div>
  );

  const menuSections = (
    <>
      {compact && (
        <div className="popover-section track-sheet-mixer">
          <div className="popover-title">{track.name}</div>
          <div className="track-mixer-row">{mixerControls}</div>
          {takeSelect}
          {activeTake?.videoFileName && (
            <button
              type="button"
              className="popover-action-btn"
              aria-haspopup="dialog"
              onClick={() => {
                moreButtonRef.current?.focus();
                setMenuOpen(false);
                onOpenTakeVideo(trackId);
              }}
            >
              <Video size={14} />
              <span>Ver vídeo</span>
            </button>
          )}
        </div>
      )}
      <div className="popover-section">
        <div className="popover-row">
          <span>Desfase (ms)</span>
          <NumberStepper
            value={Math.round(track.offsetMs)}
            min={-150}
            max={150}
            step={1}
            shiftStep={5}
            ariaLabel="Desfase en milisegundos"
            minusTitle="Adelantar 1 ms"
            plusTitle="Atrasar 1 ms"
            onChange={(offsetMs) => onUpdate({ offsetMs })}
          />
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
        className={`popover-action-btn danger ${confirmDelete ? "confirming" : ""}`}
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
          {confirmDelete ? "¿Seguro? Pulsa de nuevo para eliminar" : "Eliminar pista"}
        </span>
      </button>
    </>
  );

  const moreMenu = (
    <div className="track-menu-anchor" ref={menuRef}>
      <button
        className={`track-chip more-chip ${menuOpen ? "active" : ""}`}
        data-testid="track-more-btn"
        ref={moreButtonRef}
        aria-label={`Opciones de ${track.name}`}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
        title="Opciones de pista"
      >
        <MoreHorizontal size={13} />
      </button>
      {menuOpen &&
        createPortal(
          compact ? (
            <div className="track-sheet-backdrop" onClick={() => setMenuOpen(false)}>
              <div
                className="popover-panel track-popover track-sheet"
                data-testid="track-popover"
                ref={popoverRef}
                role="dialog"
                aria-label={`Opciones de ${track.name}`}
                onClick={(e) => e.stopPropagation()}
              >
                {menuSections}
              </div>
            </div>
          ) : (
            <div
              className="popover-panel track-popover track-popover-desktop"
              data-testid="track-popover"
              ref={popoverRef}
            >
              {menuSections}
            </div>
          ),
          document.body
        )}
    </div>
  );

  return (
    <div
      className={`track-row ${selected ? "selected" : ""} ${
        isRecordingThis ? "recording" : ""
      } ${trackHeightPx < 84 ? "compact" : ""}`}
      data-testid="track-row"
      data-track-id={track.id}
      style={{ height: trackHeightPx }}
      onClick={onSelect}
    >
      <div className="track-header-panel">
        <div className="track-color-strip" style={{ backgroundColor: accentColor }} />

        <div className="track-header-inner">
          <div className="track-top-row">
            <span className="track-index">{index + 1}</span>
            <input
              className="track-name-input"
              data-testid="track-name-input"
              value={track.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              onClick={(e) => e.stopPropagation()}
              aria-label="Nombre de la pista"
            />

            <div className="track-toggles" onClick={(e) => e.stopPropagation()}>
              {!compact && recChip}
              {!compact && muteChip}
              {!compact && soloChip}
              {moreMenu}
            </div>
          </div>

          {compact ? (
            <div
              className="track-bottom-row track-chip-row"
              onClick={(e) => e.stopPropagation()}
            >
              {recChip}
              {muteChip}
              {soloChip}
              {fxSplit}
            </div>
          ) : (
            <>
              <div className="track-mixer-row" onClick={(e) => e.stopPropagation()}>
                {mixerControls}
              </div>

              <div className="track-bottom-row" onClick={(e) => e.stopPropagation()}>
                {takeSelect}

                {activeTake?.videoFileName && (
                  <button
                    type="button"
                    className="track-video-badge"
                    data-testid="track-video-badge"
                    aria-label={`Ver vídeo de ${track.name}`}
                    aria-haspopup="dialog"
                    title={`Ver vídeo de ${activeTake.name}`}
                    onClick={() => onOpenTakeVideo(trackId)}
                  >
                    <Video size={13} />
                  </button>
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

                {fxSplit}
              </div>
            </>
          )}
        </div>
      </div>

      <div
        className="track-lane"
        style={laneWidthPx ? { width: laneWidthPx, minWidth: laneWidthPx } : undefined}
      >
        <WaveformCanvas
          peaks={activeTake?.peaks ?? NO_PEAKS}
          takeLabel={
            activeTake ? `${activeTake.name} · ${activeTake.durationSecs.toFixed(1)}s` : null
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

export const TrackRow = React.memo(TrackRowImpl);
