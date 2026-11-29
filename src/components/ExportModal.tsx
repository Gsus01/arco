import React, { useEffect, useState } from "react";
import { CheckCircle2, Download, FolderOpen, Share2, X } from "lucide-react";
import { api, platformCapabilities } from "../api";
import type { ExportProgressEvent, ExportSummary, Project } from "../types";

interface ExportModalProps {
  project: Project;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ project, onClose }) => {
  const [normalize, setNormalize] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgressEvent>({
    progress: 0,
    stage: "",
  });
  const [summary, setSummary] = useState<ExportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api.onExportProgress((ev) => setProgress(ev)).then((fn) => {
      // Closed before `listen` resolved: detach immediately instead of leaking it.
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

  const handleExport = async () => {
    const defaultName = `${project.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, "_")}_mix.wav`;
    // Without a save dialog (Android) the backend writes to the app cache for sharing.
    const dest = platformCapabilities.canPickDirectories
      ? await api.pickExportWavPath(defaultName)
      : null;
    if (platformCapabilities.canPickDirectories && typeof dest !== "string") return;

    setExporting(true);
    setError(null);
    setSummary(null);
    setProgress({ progress: 0.02, stage: "Iniciando exportación..." });
    try {
      const res = await api.exportProjectWav(dest, normalize);
      setSummary(res);
      setProgress({ progress: 1, stage: "Exportación completada" });
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  const pct = Math.round(Math.max(0, Math.min(1, progress.progress)) * 100);

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!exporting) onClose();
      }}
    >
      <div
        className="modal-card"
        data-testid="export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Exportar mezcla"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Download size={16} />
            <span>Exportar mezcla</span>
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

        <div className="modal-body">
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
              className={`switch-pill ${normalize ? "on" : ""}`}
              disabled={exporting}
              onClick={() => setNormalize((v) => !v)}
            >
              {normalize ? "ON" : "OFF"}
            </button>
          </div>

          {(exporting || summary) && (
            <div className="export-progress-box">
              <div className="export-progress-head">
                <span>{progress.stage}</span>
                <span className="export-pct">{pct}%</span>
              </div>
              <div className="export-progress-track">
                <div
                  className={`export-progress-fill ${summary ? "done" : ""}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          {error && <div className="alert-error">{error}</div>}

          {summary && (
            <div className="alert-success export-done-card" data-testid="export-done-card">
              <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
              <div className="export-done-info">
                <div className="export-done-title">
                  Guardado ({summary.durationSecs.toFixed(1)} s · pico{" "}
                  {summary.peakDb.toFixed(1)} dBFS)
                </div>
                <div className="export-done-path" title={summary.outputPath}>
                  {summary.outputPath}
                </div>
                {savedNote && <div className="export-done-path">{savedNote}</div>}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {summary ? (
            <>
              {platformCapabilities.canShareFiles && (
                <>
                  <button
                    className="btn-secondary"
                    data-testid="export-save-downloads-btn"
                    onClick={() =>
                      api
                        .saveToDownloads(summary.outputPath)
                        .then((where) => setSavedNote(`Guardado en ${where}`))
                        .catch((e) => setError(String(e)))
                    }
                  >
                    <Download size={14} />
                    <span>Guardar en Descargas</span>
                  </button>
                  <button
                    className="btn-accent"
                    data-testid="export-share-btn"
                    onClick={() =>
                      api.shareFile(summary.outputPath).catch((e) => setError(String(e)))
                    }
                  >
                    <Share2 size={14} />
                    <span>Compartir</span>
                  </button>
                </>
              )}
              {platformCapabilities.canRevealInExplorer && (
                <button
                  className="btn-secondary"
                  onClick={() => api.revealInExplorer(summary.outputPath)}
                >
                  <FolderOpen size={14} />
                  <span>Mostrar archivo</span>
                </button>
              )}
              <button className="btn-primary" onClick={onClose}>
                Cerrar
              </button>
            </>
          ) : (
            <>
              <button
                className="btn-secondary"
                onClick={onClose}
                disabled={exporting}
              >
                Cancelar
              </button>
              <button
                className="btn-accent"
                data-testid="export-submit-btn"
                onClick={handleExport}
                disabled={exporting || activeCount === 0}
              >
                {exporting
                  ? "Exportando..."
                  : platformCapabilities.canPickDirectories
                  ? "Exportar WAV..."
                  : "Exportar WAV"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
