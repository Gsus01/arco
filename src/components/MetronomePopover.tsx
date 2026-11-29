import React from "react";
import { Play, Square } from "lucide-react";
import type { ProjectSettingsPatch } from "../api";
import type { Project } from "../types";
import { NumberStepper } from "./NumberStepper";

interface MetronomePopoverProps {
  project: Project;
  isRecordingSession: boolean;
  isMetronomePreviewing: boolean;
  onUpdateProject: (patch: ProjectSettingsPatch) => void;
  onToggleMetronomePreview: () => void;
  onTapTempo: () => void;
}

export const MetronomePopover: React.FC<MetronomePopoverProps> = React.memo(
  ({
    project,
    isRecordingSession,
    isMetronomePreviewing,
    onUpdateProject,
    onToggleMetronomePreview,
    onTapTempo,
  }) => {
    return (
      <div className="popover-panel metro-popover" data-testid="metronome-popover">
        <div className="popover-title-row">
          <span>Metrónomo</span>
          <button
            className={`preview-click-btn ${isMetronomePreviewing ? "active" : ""}`}
            disabled={isRecordingSession}
            onClick={onToggleMetronomePreview}
            title="Escuchar el pulso actual antes de grabar"
          >
            {isMetronomePreviewing ? (
              <>
                <Square size={10} fill="currentColor" />
                <span>Detener</span>
              </>
            ) : (
              <>
                <Play size={10} fill="currentColor" />
                <span>Probar pulso</span>
              </>
            )}
          </button>
        </div>

        <div className="popover-section">
          <div className="popover-row">
            <span>Click activo</span>
            <button
              className={`switch-pill ${project.metronomeEnabled ? "on" : ""}`}
              onClick={() =>
                onUpdateProject({
                  metronomeEnabled: !project.metronomeEnabled,
                })
              }
            >
              {project.metronomeEnabled ? "ON" : "OFF"}
            </button>
          </div>

          <label className="popover-row">
            <span>Volumen</span>
            <div className="popover-slider-wrap">
              <input
                type="range"
                className="studio-fader"
                min={0}
                max={1.2}
                step={0.05}
                value={project.metronomeVolume}
                onChange={(e) =>
                  onUpdateProject({
                    metronomeVolume: parseFloat(e.target.value),
                  })
                }
              />
              <span className="popover-val">
                {Math.round(project.metronomeVolume * 100)}%
              </span>
            </div>
          </label>
        </div>

        <div className="popover-section">
          <div className="popover-row">
            <span>Tempo</span>
            <div className="tempo-inline">
              <button
                type="button"
                className="tap-btn"
                onClick={onTapTempo}
                title="Pulsa al ritmo deseado para fijar el BPM"
              >
                Tap
              </button>
              <NumberStepper
                value={Math.round(project.bpm)}
                min={30}
                max={240}
                step={1}
                shiftStep={5}
                ariaLabel="Tempo en BPM"
                minusTitle="Bajar 1 BPM (+Shift: 5)"
                plusTitle="Subir 1 BPM (+Shift: 5)"
                onChange={(bpm) => onUpdateProject({ bpm })}
              />
            </div>
          </div>

          <label className="popover-row">
            <span>Compás</span>
            <select
              className="popover-select"
              value={`${project.beatsPerBar}/${project.beatUnit}`}
              onChange={(e) => {
                const [bpb, bu] = e.target.value.split("/").map(Number);
                onUpdateProject({ beatsPerBar: bpb, beatUnit: bu });
              }}
            >
              <option value="2/4">2/4</option>
              <option value="3/4">3/4</option>
              <option value="4/4">4/4</option>
              <option value="6/8">6/8</option>
              <option value="5/4">5/4</option>
            </select>
          </label>
        </div>

        <div className="popover-section">
          <label className="popover-row">
            <span>Espera previa</span>
            <select
              className="popover-select"
              value={project.preDelaySecs}
              onChange={(e) =>
                onUpdateProject({
                  preDelaySecs: Number(e.target.value),
                })
              }
            >
              <option value={0}>0 s</option>
              <option value={2}>2 s</option>
              <option value={3}>3 s</option>
              <option value={5}>5 s</option>
            </select>
          </label>

          <label className="popover-row">
            <span>Cuenta atrás</span>
            <select
              className="popover-select"
              value={project.countInBars}
              onChange={(e) =>
                onUpdateProject({
                  countInBars: Number(e.target.value),
                })
              }
            >
              <option value={0}>Desactivada</option>
              <option value={1}>1 compás</option>
              <option value={2}>2 compases</option>
            </select>
          </label>
        </div>
      </div>
    );
  }
);
