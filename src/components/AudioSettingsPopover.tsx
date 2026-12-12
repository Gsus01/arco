import React from "react";
import { Activity, Headphones, Mic, RefreshCw } from "lucide-react";
import { platformCapabilities, type ProjectSettingsPatch } from "../api";
import type { AudioConfig, AudioDeviceList, InputChannelMode } from "../types";
import { formatDbfs, linearToDb } from "../utils/format";
import { InputCheck } from "./InputCheck";
import { NumberStepper } from "./NumberStepper";

interface AudioSettingsPopoverProps {
  audioConfig: AudioConfig;
  devices: AudioDeviceList;
  latencyCompensationMs: number;
  inputActive: boolean;
  rawActive: boolean;
  stopped: boolean;
  inputPeak: number;
  inputRms: number;
  inputClip: boolean;
  inputClipCount: number;
  isRecordingSession: boolean;
  onRefreshDevices: () => void;
  onAudioConfigChange: (config: AudioConfig) => void;
  onUpdateProject: (patch: ProjectSettingsPatch) => void;
  onResetInputClip: () => void;
  onOpenCalibration: () => void;
}

export const AudioSettingsPopover: React.FC<AudioSettingsPopoverProps> = React.memo(
  ({
    audioConfig,
    devices,
    latencyCompensationMs,
    inputActive,
    rawActive,
    stopped,
    inputPeak,
    inputRms,
    inputClip,
    inputClipCount,
    isRecordingSession,
    onRefreshDevices,
    onAudioConfigChange,
    onUpdateProject,
    onResetInputClip,
    onOpenCalibration,
  }) => {
    const peakDb = linearToDb(inputPeak);
    const dbToPct = (db: number) =>
      Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    const peakPct = dbToPct(peakDb);
    const rmsPct = dbToPct(linearToDb(inputRms));
    const hotLevel = inputClip || peakDb > -3;

    return (
      <div className="popover-panel audio-popover" data-testid="audio-popover">
        <div className="popover-title-row">
          <span>Audio</span>
          <button
            className="icon-btn"
            onClick={onRefreshDevices}
            title="Actualizar dispositivos"
          >
            <RefreshCw size={13} />
          </button>
        </div>

        <div className="popover-section">
          <div className="popover-row">
            <span className="popover-label">Nivel de entrada</span>
            <div className="headroom-readout">
              <span>{formatDbfs(inputPeak)}</span>
              {(inputClip || inputClipCount > 0) && (
                <button
                  type="button"
                  className="clip-reset-pill"
                  onClick={onResetInputClip}
                  title="Reiniciar indicador de saturación"
                >
                  SAT{inputClipCount > 0 ? ` (${inputClipCount})` : ""} · Reiniciar
                </button>
              )}
            </div>
          </div>
          <div className="headroom-meter" aria-label="Medidor de nivel de entrada">
            {/* Ideal acoustic violin recording sweet spot (-18 a -6 dBFS) */}
            <div className="headroom-sweet-spot" title="Zona ideal violín: -18 a -6 dBFS" />
            <div className="headroom-rms" style={{ width: `${rmsPct}%` }} />
            <div
              className={`headroom-peak ${
                hotLevel ? "hot" : peakDb > -6 ? "warm" : ""
              }`}
              style={{ width: `${peakPct}%` }}
            />
          </div>
          <div className={`popover-hint ${hotLevel ? "headroom-warn" : ""}`}>
            {!inputActive ? "Entrada inactiva. Comprueba el dispositivo y los permisos." : inputClip
              ? "El micrófono está saturando: baja la ganancia de entrada o aléjate un poco (apunta a -12 dBFS)."
              : peakDb > -3
              ? "Muy cerca de 0 dBFS: conviene bajar un poco la ganancia para los fortísimos."
              : "Objetivo de pico al tocar fuerte · −18 a −6 dBFS"}
          </div>
          {inputActive && stopped && (
            <InputCheck key={JSON.stringify(audioConfig)} peak={inputPeak} rms={inputRms} />
          )}
        </div>

        <div className="popover-section">
          <label className="popover-stack">
            <span className="popover-label">
              <Mic size={12} /> Entrada
            </span>
            <select
              className="popover-select full"
              value={audioConfig.inputDeviceId ?? ""}
              onChange={(e) =>
                onAudioConfigChange({
                  ...audioConfig,
                  inputDeviceId: e.target.value || null,
                })
              }
              disabled={isRecordingSession}
            >
              <option value="">Predeterminada del sistema</option>
              {devices.inputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.channels}ch · {Math.round(d.sampleRate / 1000)}kHz)
                </option>
              ))}
            </select>
          </label>

          <label className="popover-stack">
            <span className="popover-label">Canal</span>
            <select
              className="popover-select full"
              value={audioConfig.inputChannelMode}
              onChange={(e) =>
                onAudioConfigChange({
                  ...audioConfig,
                  inputChannelMode: e.target.value as InputChannelMode,
                })
              }
              disabled={isRecordingSession}
            >
              <option value="monoCh1">Canal 1 (Mono)</option>
              <option value="monoCh2">Canal 2 (Mono)</option>
              <option value="stereoMix">Estéreo (suma mono)</option>
            </select>
          </label>

          {platformCapabilities.hasRawInputToggle ? (
            <>
              <div className="popover-row">
                <span>Captura RAW</span>
                <button
                  className={`switch-pill ${audioConfig.rawInputMode ? "on" : ""}`}
                  disabled={isRecordingSession}
                  onClick={() =>
                    onAudioConfigChange({
                      ...audioConfig,
                      rawInputMode: !audioConfig.rawInputMode,
                    })
                  }
                >
                  {audioConfig.rawInputMode ? "ON" : "OFF"}
                </button>
              </div>
              <div className="popover-hint">
                {audioConfig.rawInputMode && inputActive
                  ? rawActive ? "WASAPI RAW activo." : "El dispositivo no aceptó RAW. Se usa la entrada estándar."
                  : "Solicita al sistema una señal sin efectos de voz."}
              </div>
            </>
          ) : platformCapabilities.isMobile && (
            <div className="popover-hint" data-testid="android-audio-hint">
              AAudio en modo baja latencia, sin el procesado de voz del sistema. Los
              auriculares Bluetooth añaden mucha latencia: usa cable o USB-C para grabar.
            </div>
          )}

          <label className="popover-stack">
            <span className="popover-label">
              <Headphones size={12} /> Salida
            </span>
            <select
              className="popover-select full"
              value={audioConfig.outputDeviceId ?? ""}
              onChange={(e) =>
                onAudioConfigChange({
                  ...audioConfig,
                  outputDeviceId: e.target.value || null,
                })
              }
              disabled={isRecordingSession}
            >
              <option value="">Predeterminada del sistema</option>
              {devices.outputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({Math.round(d.sampleRate / 1000)}kHz)
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="popover-section">
          <div className="popover-row">
            <span>Compensación de latencia</span>
            <div className="latency-inline">
              <NumberStepper
                value={latencyCompensationMs}
                min={0}
                max={250}
                step={1}
                shiftStep={5}
                decimals={1}
                ariaLabel="Compensación de latencia en milisegundos"
                onChange={(nextMs) =>
                  onUpdateProject({ latencyCompensationMs: nextMs })
                }
              />
              <span className="unit-ms">ms</span>
            </div>
          </div>
          <button
            className="btn-calibrate-full"
            disabled={isRecordingSession}
            onClick={onOpenCalibration}
          >
            <Activity size={14} />
            <span>Calibrar latencia...</span>
          </button>
        </div>
      </div>
    );
  }
);
