import React, { useEffect, useState } from "react";
import {
  GripHorizontal,
  Loader2,
  PanelRight,
  PictureInPicture2,
  Power,
  RotateCcw,
  X,
} from "lucide-react";
import type { FxFloatRect, FxPanelMode } from "./fxHelpers";

interface FxPanelContainerProps {
  title: string;
  ariaLabel: string;
  trackColor?: string;
  mode: FxPanelMode;
  onModeChange: (mode: FxPanelMode) => void;
  dockWidth: number;
  onDockWidthChange: (width: number) => void;
  floatRect: FxFloatRect;
  onFloatRectChange: (rect: FxFloatRect) => void;
  uiScale: number;
  focusPulseKey: number;
  processing: boolean;
  showResetToGlobal: boolean;
  onResetToGlobal?: () => void;
  isPowerOn: boolean;
  powerColorClass: "off" | "global" | "custom";
  powerLabel: string;
  powerTitle: string;
  onTogglePower: () => void;
  outputPeakL: number;
  outputPeakR: number;
  guardGrDb: number;
  soundControls: React.ReactNode;
  transport: React.ReactNode;
  onClose: () => void;
  /** Tab names for the `sheet` (mobile) mode, one per child module. */
  tabLabels?: readonly string[];
  children: React.ReactNode;
}

export const FxPanelContainer: React.FC<FxPanelContainerProps> = ({
  title,
  ariaLabel,
  trackColor,
  mode,
  onModeChange,
  dockWidth,
  onDockWidthChange,
  floatRect,
  onFloatRectChange,
  uiScale,
  focusPulseKey,
  processing,
  showResetToGlobal,
  onResetToGlobal,
  isPowerOn,
  powerColorClass,
  powerLabel,
  powerTitle,
  onTogglePower,
  outputPeakL,
  outputPeakR,
  guardGrDb,
  soundControls,
  transport,
  onClose,
  tabLabels,
  children,
}) => {
  const [pulsing, setPulsing] = useState(false);
  const [activeTab, setActiveTab] = useState(0);
  const isSheet = mode === "sheet";
  const modules = React.Children.toArray(children);

  useEffect(() => {
    if (focusPulseKey <= 0) return;
    setPulsing(true);
    const id = window.setTimeout(() => setPulsing(false), 620);
    return () => window.clearTimeout(id);
  }, [focusPulseKey]);

  const handleDockResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = dockWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = (startX - ev.clientX) / uiScale;
      const maxW = Math.min(580, Math.floor((window.innerWidth / uiScale) * 0.52));
      onDockWidthChange(Math.round(Math.max(280, Math.min(maxW, startW + dx))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleFloatDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "floating") return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = { ...floatRect };
    const onMove = (ev: PointerEvent) => {
      const vw = window.innerWidth / uiScale;
      const vh = window.innerHeight / uiScale;
      const dx = (ev.clientX - startX) / uiScale;
      const dy = (ev.clientY - startY) / uiScale;
      const nx = Math.max(8, Math.min(vw - 120, origin.x + dx));
      const ny = Math.max(58, Math.min(vh - 70, origin.y + dy));
      onFloatRectChange({ ...origin, x: Math.round(nx), y: Math.round(ny) });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "grabbing";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleFloatResizeStart = (
    e: React.PointerEvent<HTMLDivElement>,
    axes: "both" | "x" | "y"
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = { ...floatRect };
    const onMove = (ev: PointerEvent) => {
      const vw = window.innerWidth / uiScale;
      const vh = window.innerHeight / uiScale;
      const dx = (ev.clientX - startX) / uiScale;
      const dy = (ev.clientY - startY) / uiScale;
      const nextW =
        axes === "y"
          ? origin.width
          : Math.round(
              Math.max(
                308,
                Math.min(Math.min(760, vw - origin.x - 10), origin.width + dx)
              )
            );
      const nextH =
        axes === "x"
          ? origin.height
          : Math.round(
              Math.max(340, Math.min(vh - origin.y - 32, origin.height + dy))
            );
      onFloatRectChange({ ...origin, width: nextW, height: nextH });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor =
      axes === "both" ? "nwse-resize" : axes === "x" ? "ew-resize" : "ns-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const outPctL = Math.min(100, Math.round(Math.pow(outputPeakL, 0.55) * 100));
  const outPctR = Math.min(100, Math.round(Math.pow(outputPeakR, 0.55) * 100));

  const panelStyle: React.CSSProperties | undefined =
    mode === "floating"
      ? {
          left: floatRect.x,
          top: floatRect.y,
          width: floatRect.width,
          height: floatRect.height,
        }
      : mode === "docked"
      ? { width: dockWidth }
      : undefined;

  return (
    <>
      {isSheet && <div className="fx-sheet-backdrop" onClick={onClose} />}
      <aside
        className={`fx-inspector ${mode} ${pulsing ? "fx-pulse" : ""}`}
        data-testid="fx-inspector"
        data-mode={mode}
        aria-label={ariaLabel}
        style={panelStyle}
      >
        {mode === "docked" && (
          <div
            className="fx-dock-resizer"
            onPointerDown={handleDockResizeStart}
            title="Arrastra para redimensionar el panel"
          />
        )}
  
        <div
          className={`fx-inspector-header ${mode === "floating" ? "draggable" : ""}`}
          onPointerDown={handleFloatDragStart}
        >
          <div className="fx-title-wrap">
            {mode === "floating" && (
              <GripHorizontal size={13} className="fx-drag-grip" />
            )}
            {trackColor && (
              <span
                className="scope-track-dot"
                style={{ backgroundColor: trackColor }}
              />
            )}
            <span className="fx-inspector-title" data-testid="fx-inspector-title">
              {title}
            </span>
            {processing && (
              <span className="fx-header-busy" title="Aplicando reducción de ruido">
                <Loader2 size={11} className="spin" />
              </span>
            )}
          </div>
  
          <div className="fx-header-actions">
            {showResetToGlobal && onResetToGlobal && (
              <button
                className="fx-reset-track-btn"
                data-testid="fx-reset-track-btn"
                aria-label="Igualar a global"
                onClick={onResetToGlobal}
                title="Restablecer para igualar a los FX globales"
              >
                <RotateCcw size={11} />
                <span>Igualar a global</span>
              </button>
            )}
  
            <button
              className={`fx-master-power ${powerColorClass}`}
              data-testid="fx-master-power-btn"
              aria-label={powerLabel}
              aria-pressed={isPowerOn}
              onClick={onTogglePower}
              title={powerTitle}
            >
              <Power size={12} />
            </button>
  
            {mode !== "sheet" && (
              <button
                className="icon-btn"
                data-testid="fx-mode-toggle-btn"
                aria-label={
                  mode === "floating"
                    ? "Anclar al lateral derecho"
                    : "Abrir como ventana flotante"
                }
                onClick={() =>
                  onModeChange(mode === "floating" ? "docked" : "floating")
                }
                title={
                  mode === "floating"
                    ? "Anclar al lateral derecho"
                    : "Abrir como ventana flotante"
                }
              >
                {mode === "floating" ? (
                  <PanelRight size={14} />
                ) : (
                  <PictureInPicture2 size={14} />
                )}
              </button>
            )}
  
            <button
              className="icon-btn"
              data-testid="fx-close-btn"
              aria-label="Cerrar panel de FX"
              onClick={onClose}
              title="Cerrar (E)"
            >
              <X size={15} />
            </button>
          </div>
        </div>
  
        {soundControls}
        {isSheet && tabLabels && (
          <div className="fx-sheet-tabs" role="tablist" aria-label="Módulos de FX">
            {tabLabels.map((label, i) => (
              <button
                key={label}
                role="tab"
                className={`fx-sheet-tab ${i === activeTab ? "active" : ""}`}
                data-testid={`fx-tab-${i}`}
                aria-selected={i === activeTab}
                onClick={() => setActiveTab(i)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
  
        <div className="fx-rack-scroll" key={isSheet ? activeTab : "rack"}>
          <div className="fx-cards-grid">
            {isSheet && tabLabels ? modules[activeTab] : children}
          </div>
        </div>
  
        <div className="fx-output-footer">
          {transport}
          <span className="out-meter-label">SALIDA</span>
          {guardGrDb > 0.1 && (
            <span className="fx-guard" title="El limitador está bajando los picos. Reduce la ganancia si actúa constantemente.">
              Lím. −{guardGrDb.toFixed(1)} dB
            </span>
          )}
          <div className="out-meter-bars">
            <div className="out-bar-track">
              <div
                className={`out-bar-fill ${
                  outPctL > 92 ? "hot" : outPctL > 74 ? "warm" : ""
                }`}
                style={{ width: `${outPctL}%` }}
              />
            </div>
            <div className="out-bar-track">
              <div
                className={`out-bar-fill ${
                  outPctR > 92 ? "hot" : outPctR > 74 ? "warm" : ""
                }`}
                style={{ width: `${outPctR}%` }}
              />
            </div>
          </div>
        </div>
  
        {mode === "floating" && (
          <>
            <div
              className="fx-float-edge-x"
              onPointerDown={(e) => handleFloatResizeStart(e, "x")}
            />
            <div
              className="fx-float-edge-y"
              onPointerDown={(e) => handleFloatResizeStart(e, "y")}
            />
            <div
              className="fx-float-corner"
              onPointerDown={(e) => handleFloatResizeStart(e, "both")}
              title="Arrastra para redimensionar"
            />
          </>
        )}
      </aside>
    </>
  );
};
