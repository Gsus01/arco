import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Film,
  FolderOpen,
  Layers,
  Music,
  Share2,
  X,
} from "lucide-react";
import { api, platformCapabilities } from "../api";
import type {
  ExportProgressEvent,
  ExportSummary,
  IndividualAudioMode,
  Project,
  VideoAspectRatio,
  VideoExportSummary,
  VideoLayoutPreset,
} from "../types";
import { TRACK_COLORS } from "../utils/format";
import {
  getAvailablePresetsForCount,
  resolveVideoPreset,
} from "../utils/videoLayout";
import {
  VideoCollagePreview,
  type PreviewVideoTrack,
} from "./VideoCollagePreview";

type ExportTab = "audio" | "collage" | "individual";

interface ExportModalProps {
  project: Project;
  onClose: () => void;
}

const ASPECT_OPTIONS: Array<{ value: VideoAspectRatio; label: string; hint: string }> = [
  { value: "9:16", label: "9:16", hint: "Reels / Stories" },
  { value: "16:9", label: "16:9", hint: "YouTube" },
  { value: "1:1", label: "1:1", hint: "Cuadrado" },
  { value: "4:5", label: "4:5", hint: "Feed IG" },
];

const BORDER_SWATCHES = [
  { color: "#111215", label: "Carbón" },
  { color: "#000000", label: "Negro" },
  { color: "#27272a", label: "Grafito" },
  { color: "#f4f4f5", label: "Blanco" },
];

function slugifyName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "proyecto";
}

export const ExportModal: React.FC<ExportModalProps> = ({ project, onClose }) => {
  const [tab, setTab] = useState<ExportTab>("audio");
  const [normalize, setNormalize] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgressEvent>({
    progress: 0,
    stage: "",
  });
  const [wavSummary, setWavSummary] = useState<ExportSummary | null>(null);
  const [videoSummary, setVideoSummary] = useState<VideoExportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  // Video collage settings
  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>("9:16");
  const [layoutPreset, setLayoutPreset] = useState<VideoLayoutPreset>("auto");
  const [trackOrder, setTrackOrder] = useState<string[]>([]);
  const [borderWidth, setBorderWidth] = useState(6);
  const [borderColor, setBorderColor] = useState("#111215");
  const [showLabels, setShowLabels] = useState(false);

  // Individual video export settings
  const [individualAudioMode, setIndividualAudioMode] =
    useState<IndividualAudioMode>("trackAudio");
  const [includeMasterWav, setIncludeMasterWav] = useState(true);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api.onExportProgress((ev) => setProgress(ev)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  const anySolo = project.tracks.some((t) => t.solo);
  const activeCount = project.tracks.filter((t) => {
    const audible = anySolo ? t.solo : !t.muted;
    return audible && Boolean(t.activeTakeId);
  }).length;

  const activeVideoTracks = useMemo<PreviewVideoTrack[]>(() => {
    const base: PreviewVideoTrack[] = [];
    project.tracks.forEach((t, idx) => {
      const audible = anySolo ? t.solo : !t.muted;
      if (!audible || !t.activeTakeId) return;
      const take = t.takes.find((tk) => tk.id === t.activeTakeId);
      if (!take?.videoFileName) return;
      base.push({
        id: t.id,
        name: t.name,
        color: TRACK_COLORS[idx % TRACK_COLORS.length],
        mirrored: Boolean(take.videoMirrored),
      });
    });
    return base;
  }, [project.tracks, anySolo]);

  const orderedVideoTracks = useMemo(() => {
    if (trackOrder.length === 0) return activeVideoTracks;
    const rank = new Map(trackOrder.map((id, i) => [id, i]));
    return [...activeVideoTracks].sort(
      (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
    );
  }, [activeVideoTracks, trackOrder]);

  const availablePresets = useMemo(
    () => getAvailablePresetsForCount(orderedVideoTracks.length, aspectRatio),
    [orderedVideoTracks.length, aspectRatio]
  );

  const effectivePreset = resolveVideoPreset(
    orderedVideoTracks.length,
    aspectRatio,
    layoutPreset
  );

  const moveTrack = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= orderedVideoTracks.length) return;
    const ids = orderedVideoTracks.map((t) => t.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIdx, 0, moved);
    setTrackOrder(ids);
  };

  const resetResult = () => {
    setWavSummary(null);
    setVideoSummary(null);
    setError(null);
    setSavedNote(null);
    setProgress({ progress: 0, stage: "" });
  };

  const switchTab = (next: ExportTab) => {
    if (exporting || next === tab) return;
    setTab(next);
    resetResult();
  };

  const handleExportWav = async () => {
    const defaultName = `${slugifyName(project.name)}_mix.wav`;
    const dest = platformCapabilities.canPickDirectories
      ? await api.pickExportWavPath(defaultName)
      : null;
    if (platformCapabilities.canPickDirectories && typeof dest !== "string") return;

    setExporting(true);
    resetResult();
    setProgress({ progress: 0.02, stage: "Iniciando exportación..." });
    try {
      const res = await api.exportProjectWav(dest, normalize);
      setWavSummary(res);
      setProgress({ progress: 1, stage: "Exportación completada" });
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  const handleExportCollage = async () => {
    const defaultName = `${slugifyName(project.name)}_video.mp4`;
    const dest = platformCapabilities.canPickDirectories
      ? await api.pickExportVideoPath(defaultName)
      : null;
    if (platformCapabilities.canPickDirectories && typeof dest !== "string") return;

    setExporting(true);
    resetResult();
    setProgress({ progress: 0.02, stage: "Preparando montaje MP4..." });
    try {
      const res = await api.exportVideoCollage(dest, {
        aspectRatio,
        layout: effectivePreset,
        trackOrder: orderedVideoTracks.map((t) => t.id),
        borderWidth,
        borderColor,
        showLabels,
        normalizeAudio: normalize,
        fps: 30,
      });
      setVideoSummary(res);
      setProgress({ progress: 1, stage: "Montaje MP4 completado" });
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  const handleExportIndividual = async () => {
    const destDir = platformCapabilities.canPickDirectories
      ? await api.pickExportDirectory("Carpeta para las pistas sincronizadas")
      : null;
    if (platformCapabilities.canPickDirectories && typeof destDir !== "string") return;

    setExporting(true);
    resetResult();
    setProgress({ progress: 0.02, stage: "Exportando pistas sincronizadas..." });
    try {
      const res = await api.exportVideoIndividual(destDir, {
        audioMode: individualAudioMode,
        includeMasterWav,
        normalizeAudio: normalize,
        fps: 30,
      });
      setVideoSummary(res);
      setProgress({ progress: 1, stage: "Pistas sincronizadas exportadas" });
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  const handleSaveToDownloads = async () => {
    setError(null);
    try {
      if (wavSummary) {
        const where = await api.saveToDownloads(wavSummary.outputPath);
        setSavedNote(`Guardado en ${where}`);
      } else if (videoSummary) {
        if (videoSummary.outputFiles.length === 1) {
          const where = await api.saveToDownloads(videoSummary.outputFiles[0]);
          setSavedNote(`Guardado en ${where}`);
        } else {
          const subDir = slugifyName(project.name);
          let lastWhere = "";
          for (const file of videoSummary.outputFiles) {
            lastWhere = await api.saveToDownloads(file, subDir);
          }
          setSavedNote(
            `${videoSummary.outputFiles.length} archivos guardados en Descargas/Arco/${subDir}/ (último: ${lastWhere.split("/").pop()})`
          );
        }
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSharePrimary = async () => {
    setError(null);
    const target = wavSummary?.outputPath ?? videoSummary?.outputFiles[0];
    if (!target) return;
    try {
      await api.shareFile(target);
    } catch (e) {
      setError(String(e));
    }
  };

  const hasResult = Boolean(wavSummary || videoSummary);
  const pct = Math.round(Math.max(0, Math.min(1, progress.progress)) * 100);
  const primaryOutputPath = wavSummary?.outputPath ?? videoSummary?.outputPath ?? "";

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!exporting) onClose();
      }}
    >
      <div
        className={`modal-card ${tab !== "audio" ? "export-video-card" : ""}`}
        data-testid="export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Exportar mezcla"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Download size={16} />
            <span>Exportar proyecto</span>
          </div>
          <button
            className="icon-btn"
            onClick={onClose}
            disabled={exporting}
            aria-label="Cerrar"
            title="Cerrar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="export-tabs" role="tablist" aria-label="Tipo de exportación">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audio"}
            className={`export-tab-btn ${tab === "audio" ? "active" : ""}`}
            data-testid="export-tab-audio"
            disabled={exporting}
            onClick={() => switchTab("audio")}
          >
            <Music size={13} />
            <span>Audio WAV</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "collage"}
            className={`export-tab-btn ${tab === "collage" ? "active" : ""}`}
            data-testid="export-tab-collage"
            disabled={exporting}
            onClick={() => switchTab("collage")}
          >
            <Film size={13} />
            <span>Montaje MP4</span>
            {activeVideoTracks.length > 0 && (
              <span className="export-tab-count">{activeVideoTracks.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "individual"}
            className={`export-tab-btn ${tab === "individual" ? "active" : ""}`}
            data-testid="export-tab-individual"
            disabled={exporting}
            onClick={() => switchTab("individual")}
          >
            <Layers size={13} />
            <span>Pistas vídeo</span>
          </button>
        </div>

        <div className="modal-body export-modal-body">
          {tab === "audio" && (
            <>
              <div className="export-meta-grid">
                <div className="export-meta-item">
                  <span className="export-meta-label">Formato</span>
                  <span className="export-meta-val">WAV estéreo · 24-bit · 48 kHz</span>
                </div>
                <div className="export-meta-item">
                  <span className="export-meta-label">Voces incluidas</span>
                  <span className="export-meta-val">
                    {activeCount} {activeCount === 1 ? "voz activa" : "voces activas"}
                  </span>
                </div>
                <div className="export-meta-item">
                  <span className="export-meta-label">FX</span>
                  <span className="export-meta-val">
                    {project.fxBypass &&
                    !project.tracks.some((t) => !t.fx.bypass && t.fx.useCustom)
                      ? "Desactivados (audio original)"
                      : [
                          !project.fxBypass && project.reverb.enabled ? "Reverb" : null,
                          !project.fxBypass && project.denoise.enabled
                            ? "Reducción de ruido"
                            : null,
                          !project.fxBypass && project.masterEq.enabled ? "EQ" : null,
                          !project.fxBypass && project.masterCompressor.enabled
                            ? "Compresor"
                            : null,
                          project.tracks.some((t) => !t.fx.bypass && t.fx.useCustom)
                            ? "FX propios de pista"
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" + ") || "Ninguno"}
                  </span>
                </div>
              </div>

              <div className="popover-row">
                <span>Normalizar volumen final (−1 dBFS)</span>
                <button
                  type="button"
                  className={`switch-pill ${normalize ? "on" : ""}`}
                  disabled={exporting}
                  onClick={() => setNormalize((v) => !v)}
                >
                  {normalize ? "ON" : "OFF"}
                </button>
              </div>
            </>
          )}

          {tab === "collage" && (
            <div className="video-collage-layout">
              <VideoCollagePreview
                tracks={orderedVideoTracks}
                aspectRatio={aspectRatio}
                layout={effectivePreset}
                borderWidth={borderWidth}
                borderColor={borderColor}
                showLabels={showLabels}
              />

              <div className="video-collage-controls">
                <div className="export-control-group">
                  <span className="export-control-label">Formato</span>
                  <div className="export-pill-row">
                    {ASPECT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`export-choice-pill ${
                          aspectRatio === opt.value ? "active" : ""
                        }`}
                        data-testid={`aspect-ratio-${opt.value}`}
                        disabled={exporting}
                        onClick={() => setAspectRatio(opt.value)}
                      >
                        <span className="choice-main">{opt.label}</span>
                        <span className="choice-sub">{opt.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {availablePresets.length > 1 && (
                  <div className="export-control-group">
                    <span className="export-control-label">Disposición</span>
                    <div className="export-pill-row">
                      {availablePresets.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`export-choice-pill compact ${
                            effectivePreset === opt.value ? "active" : ""
                          }`}
                          data-testid={`layout-preset-${opt.value}`}
                          disabled={exporting}
                          onClick={() => setLayoutPreset(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="export-control-group">
                  <div className="popover-row">
                    <span className="export-control-label">
                      Bordes ({borderWidth === 0 ? "Sin bordes" : `${borderWidth} px`})
                    </span>
                    <div className="border-swatches">
                      {BORDER_SWATCHES.map((sw) => (
                        <button
                          key={sw.color}
                          type="button"
                          className={`color-swatch ${
                            borderColor.toLowerCase() === sw.color ? "active" : ""
                          }`}
                          style={{ backgroundColor: sw.color }}
                          disabled={exporting}
                          aria-label={`Color de borde ${sw.label}`}
                          title={sw.label}
                          onClick={() => setBorderColor(sw.color)}
                        />
                      ))}
                    </div>
                  </div>
                  <input
                    type="range"
                    className="studio-fader"
                    data-testid="collage-border-slider"
                    aria-label="Grosor de bordes"
                    min={0}
                    max={20}
                    step={2}
                    value={borderWidth}
                    disabled={exporting}
                    onChange={(e) => setBorderWidth(Number(e.target.value))}
                  />
                </div>

                {orderedVideoTracks.length > 1 && (
                  <div className="export-control-group">
                    <span className="export-control-label">Orden de pistas en cuadrícula</span>
                    <div className="track-order-list" data-testid="collage-track-order">
                      {orderedVideoTracks.map((tr, idx) => (
                        <div key={tr.id} className="track-order-item">
                          <span
                            className="track-order-dot"
                            style={{ backgroundColor: tr.color }}
                          />
                          <span className="track-order-name">
                            {idx + 1}. {tr.name}
                          </span>
                          <div className="track-order-btns">
                            <button
                              type="button"
                              className="icon-btn"
                              data-testid="collage-move-up"
                              disabled={exporting || idx === 0}
                              aria-label={`Subir ${tr.name}`}
                              onClick={() => moveTrack(idx, -1)}
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              data-testid="collage-move-down"
                              disabled={exporting || idx === orderedVideoTracks.length - 1}
                              aria-label={`Bajar ${tr.name}`}
                              onClick={() => moveTrack(idx, 1)}
                            >
                              <ArrowDown size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="popover-row">
                  <span>Etiqueta con nombre de pista</span>
                  <button
                    type="button"
                    className={`switch-pill ${showLabels ? "on" : ""}`}
                    data-testid="collage-labels-switch"
                    disabled={exporting}
                    onClick={() => setShowLabels((v) => !v)}
                  >
                    {showLabels ? "ON" : "OFF"}
                  </button>
                </div>

                <div className="popover-row">
                  <span>Normalizar audio maestro (−1 dBFS)</span>
                  <button
                    type="button"
                    className={`switch-pill ${normalize ? "on" : ""}`}
                    disabled={exporting}
                    onClick={() => setNormalize((v) => !v)}
                  >
                    {normalize ? "ON" : "OFF"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "individual" && (
            <>
              <p className="muted-text">
                Exporta cada pista activa con vídeo como MP4 independiente ya alineado desde{" "}
                <strong>t = 0</strong> (aplicando count-in, latencia y desfase fino), listo para
                arrastrar a DaVinci Resolve, Premiere o CapCut.
              </p>

              <div className="export-meta-grid">
                <div className="export-meta-item">
                  <span className="export-meta-label">Pistas con vídeo activas</span>
                  <span className="export-meta-val" data-testid="individual-video-count">
                    {activeVideoTracks.length}{" "}
                    {activeVideoTracks.length === 1 ? "clip MP4" : "clips MP4"}
                  </span>
                </div>
                <div className="export-meta-item">
                  <span className="export-meta-label">Sincronización</span>
                  <span className="export-meta-val">
                    Alineado a t = 0 · latencia {project.latencyCompensationMs.toFixed(1)} ms
                  </span>
                </div>
              </div>

              <div className="export-control-group">
                <span className="export-control-label">Audio en cada clip MP4</span>
                <div className="export-pill-row">
                  <button
                    type="button"
                    className={`export-choice-pill compact ${
                      individualAudioMode === "trackAudio" ? "active" : ""
                    }`}
                    data-testid="individual-audio-track"
                    disabled={exporting}
                    onClick={() => setIndividualAudioMode("trackAudio")}
                  >
                    Audio procesado de cada pista
                  </button>
                  <button
                    type="button"
                    className={`export-choice-pill compact ${
                      individualAudioMode === "silent" ? "active" : ""
                    }`}
                    data-testid="individual-audio-silent"
                    disabled={exporting}
                    onClick={() => setIndividualAudioMode("silent")}
                  >
                    Sin audio (solo vídeo)
                  </button>
                </div>
              </div>

              <div className="popover-row">
                <span>Incluir WAV estéreo master (24-bit / 48 kHz)</span>
                <button
                  type="button"
                  className={`switch-pill ${includeMasterWav ? "on" : ""}`}
                  data-testid="individual-master-wav-switch"
                  disabled={exporting}
                  onClick={() => setIncludeMasterWav((v) => !v)}
                >
                  {includeMasterWav ? "ON" : "OFF"}
                </button>
              </div>

              {(individualAudioMode === "trackAudio" || includeMasterWav) && (
                <div className="popover-row">
                  <span>Normalizar volumen (−1 dBFS)</span>
                  <button
                    type="button"
                    className={`switch-pill ${normalize ? "on" : ""}`}
                    disabled={exporting}
                    onClick={() => setNormalize((v) => !v)}
                  >
                    {normalize ? "ON" : "OFF"}
                  </button>
                </div>
              )}
            </>
          )}

          {(exporting || hasResult) && (
            <div className="export-progress-box">
              <div className="export-progress-head">
                <span>{progress.stage}</span>
                <span className="export-pct">{pct}%</span>
              </div>
              <div className="export-progress-track">
                <div
                  className={`export-progress-fill ${hasResult ? "done" : ""}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          {error && <div className="alert-error">{error}</div>}

          {wavSummary && (
            <div className="alert-success export-done-card" data-testid="export-done-card">
              <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
              <div className="export-done-info">
                <div className="export-done-title">
                  Guardado ({wavSummary.durationSecs.toFixed(1)} s · pico{" "}
                  {wavSummary.peakDb.toFixed(1)} dBFS)
                </div>
                <div className="export-done-path" title={wavSummary.outputPath}>
                  {wavSummary.outputPath}
                </div>
                {savedNote && <div className="export-done-path">{savedNote}</div>}
              </div>
            </div>
          )}

          {videoSummary && (
            <div className="alert-success export-done-card" data-testid="export-done-card">
              <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
              <div className="export-done-info">
                <div className="export-done-title">
                  {videoSummary.outputFiles.length === 1
                    ? `MP4 guardado (${videoSummary.width}×${videoSummary.height} · ${videoSummary.durationSecs.toFixed(1)} s)`
                    : `${videoSummary.outputFiles.length} archivos sincronizados (${videoSummary.tracksIncluded} pistas)`}
                </div>
                <div className="export-done-path" title={videoSummary.outputPath}>
                  {videoSummary.outputPath}
                </div>
                {savedNote && <div className="export-done-path">{savedNote}</div>}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {hasResult ? (
            <>
              {platformCapabilities.canShareFiles && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="export-save-downloads-btn"
                    onClick={() => void handleSaveToDownloads()}
                  >
                    <Download size={14} />
                    <span>Guardar en Descargas</span>
                  </button>
                  <button
                    type="button"
                    className="btn-accent"
                    data-testid="export-share-btn"
                    onClick={() => void handleSharePrimary()}
                  >
                    <Share2 size={14} />
                    <span>Compartir</span>
                  </button>
                </>
              )}
              {platformCapabilities.canRevealInExplorer && primaryOutputPath && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => api.revealInExplorer(primaryOutputPath)}
                >
                  <FolderOpen size={14} />
                  <span>Mostrar archivo</span>
                </button>
              )}
              <button type="button" className="btn-primary" onClick={onClose}>
                Cerrar
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={onClose}
                disabled={exporting}
              >
                Cancelar
              </button>
              {tab === "audio" && (
                <button
                  type="button"
                  className="btn-accent"
                  data-testid="export-submit-btn"
                  onClick={() => void handleExportWav()}
                  disabled={exporting || activeCount === 0}
                >
                  {exporting
                    ? "Exportando..."
                    : platformCapabilities.canPickDirectories
                    ? "Exportar WAV..."
                    : "Exportar WAV"}
                </button>
              )}
              {tab === "collage" && (
                <button
                  type="button"
                  className="btn-accent"
                  data-testid="export-video-collage-btn"
                  onClick={() => void handleExportCollage()}
                  disabled={exporting || orderedVideoTracks.length === 0}
                >
                  {exporting
                    ? "Renderizando..."
                    : platformCapabilities.canPickDirectories
                    ? "Exportar montaje MP4..."
                    : "Exportar montaje MP4"}
                </button>
              )}
              {tab === "individual" && (
                <button
                  type="button"
                  className="btn-accent"
                  data-testid="export-video-individual-btn"
                  onClick={() => void handleExportIndividual()}
                  disabled={exporting || activeVideoTracks.length === 0}
                >
                  {exporting
                    ? "Exportando..."
                    : platformCapabilities.canPickDirectories
                    ? "Exportar pistas sincronizadas..."
                    : "Exportar pistas sincronizadas"}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
