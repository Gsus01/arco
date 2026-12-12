import React from "react";
import { Loader2, Minus, MoveVertical, Plus, ZoomIn, ZoomOut } from "lucide-react";
import { platformCapabilities } from "../platform/capabilities";

interface StatusBarProps {
  projectDir: string;
  selectedTrackName: string;
  compact: boolean;
  statusMessage: string | null;
  processingDenoise: boolean;
  timelineZoom: number;
  trackHeight: number;
  uiScale: number;
  onAdjustTimelineZoom: (factor: number) => void;
  onResetTimelineZoom: () => void;
  onChangeTrackHeight: React.Dispatch<React.SetStateAction<number>>;
  onAdjustUiScale: (delta: number) => void;
  onResetUiScale: () => void;
  onOpenShortcuts: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = React.memo(
  ({
    projectDir,
    selectedTrackName,
    compact,
    statusMessage,
    processingDenoise,
    timelineZoom,
    trackHeight,
    uiScale,
    onAdjustTimelineZoom,
    onResetTimelineZoom,
    onChangeTrackHeight,
    onAdjustUiScale,
    onResetUiScale,
    onOpenShortcuts,
  }) => {
    return (
      <footer className="statusbar" data-testid="status-bar">
        <div className="status-left" title={projectDir}>
          {statusMessage ? (
            <span className="status-toast" aria-live="polite">{statusMessage}</span>
          ) : (
            <span className="status-path">
              {platformCapabilities.canPickDirectories ? projectDir : selectedTrackName}
            </span>
          )}
        </div>

        <div className="status-processing" role="status">
          {processingDenoise && (
            <>
              <Loader2 size={13} className="spin" aria-hidden="true" />
              Procesando reducción de ruido…
            </>
          )}
        </div>

        <div className="status-view-strip">
          {/* Horizontal Timeline Zoom */}
          <div
            className="view-control-group"
            title="Zoom horizontal de pistas (Ctrl + Rueda)"
          >
            <button
              className="view-mini-btn"
              onClick={() => onAdjustTimelineZoom(1 / 1.35)}
              disabled={timelineZoom <= 1.01}
              title="Alejar pistas"
            >
              <ZoomOut size={12} />
            </button>
            <button
              className="view-readout-btn"
              onClick={onResetTimelineZoom}
              title="Ajustar todo a la pantalla (100%)"
            >
              {Math.round(timelineZoom * 100)}%
            </button>
            <button
              className="view-mini-btn"
              onClick={() => onAdjustTimelineZoom(1.35)}
              disabled={timelineZoom >= 11.9}
              title="Acercar pistas"
            >
              <ZoomIn size={12} />
            </button>
          </div>

          {!compact && (
            <>
              <span className="view-sep" />

              {/* Vertical Track Height */}
              <div className="view-control-group" title="Altura de pistas">
                <button
                  className="view-mini-btn"
                  onClick={() => onChangeTrackHeight((h) => Math.max(72, h - 12))}
                  disabled={trackHeight <= 72}
                  title="Pistas más compactas"
                >
                  <Minus size={11} />
                </button>
                <button
                  className="view-readout-btn icon-readout"
                  onClick={() => onChangeTrackHeight(98)}
                  title="Restablecer altura de pistas"
                >
                  <MoveVertical size={11} />
                </button>
                <button
                  className="view-mini-btn"
                  onClick={() => onChangeTrackHeight((h) => Math.min(156, h + 12))}
                  disabled={trackHeight >= 156}
                  title="Pistas más altas"
                >
                  <Plus size={11} />
                </button>
              </div>
            </>
          )}

          {platformCapabilities.canScaleUi && (
            <>
              <span className="view-sep" />

              {/* Global UI Scale */}
              <div
                className="view-control-group"
                title="Tamaño de la interfaz (Ctrl + / Ctrl − / Ctrl 0)"
              >
                <span className="view-tag">UI</span>
                <button
                  className="view-mini-btn"
                  onClick={() => onAdjustUiScale(-0.05)}
                  disabled={uiScale <= 0.86}
                  title="Reducir interfaz (Ctrl −)"
                >
                  <Minus size={11} />
                </button>
                <button
                  className="view-readout-btn"
                  onClick={onResetUiScale}
                  title="Restablecer tamaño (Ctrl 0)"
                >
                  {Math.round(uiScale * 100)}%
                </button>
                <button
                  className="view-mini-btn"
                  onClick={() => onAdjustUiScale(0.05)}
                  disabled={uiScale >= 1.24}
                  title="Aumentar interfaz (Ctrl +)"
                >
                  <Plus size={11} />
                </button>
              </div>
            </>
          )}

          {platformCapabilities.hasKeyboardShortcuts && (
            <>
              <span className="view-sep" />
              <button className="shortcuts-link" onClick={onOpenShortcuts}>
                <kbd>?</kbd> Atajos
              </button>
            </>
          )}
        </div>
      </footer>
    );
  }
);
