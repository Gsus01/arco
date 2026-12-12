import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type ProjectSettingsPatch,
  type TrackFxPatch,
  type TrackPatch,
} from "../api";
import type {
  AudioConfig,
  AudioDeviceList,
  Project,
  ProjectSaveError,
  TelemetrySnapshot,
  WorkspaceState,
} from "../types";
import { platformCapabilities } from "../platform/capabilities";
import type { SavingTakeState } from "./useTelemetry";

const MIC_DENIED_MESSAGE =
  "Permiso de micrófono denegado: actívalo en Ajustes › Aplicaciones › Arco › Permisos para grabar.";

/** Drops keys whose value is `undefined` so a spread never erases existing fields. */
function definedOnly<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(obj) as (keyof T)[]) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return out;
}

export function findNewlySavedTakeId(
  prevProject: Project | null,
  nextProject: Project,
  trackId: string | null
): string | null {
  if (!trackId) return null;
  const nextTrack = nextProject.tracks.find((t) => t.id === trackId);
  const candidateId = nextTrack?.activeTakeId ?? null;
  if (!candidateId) return null;
  const prevTrack = prevProject?.tracks.find((t) => t.id === trackId);
  if (prevTrack?.takes.some((tk) => tk.id === candidateId)) {
    return null;
  }
  return candidateId;
}

export function applySettingsPatch(p: Project, patch: ProjectSettingsPatch): Project {
  const { denoise, ...rest } = patch;
  const next: Project = { ...p, ...definedOnly(rest) };
  if (denoise) {
    next.denoise = { ...p.denoise, ...definedOnly(denoise) };
  }
  return next;
}

/** Optimistic local mirror of the simple (non-FX) fields of `update_track`. */
export function applyTrackPatch(p: Project, trackId: string, patch: TrackPatch): Project {
  const { fx: _fx, ...simple } = patch;
  const fields = definedOnly(simple);
  if (Object.keys(fields).length === 0) return p;
  return {
    ...p,
    tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...fields } : t)),
  };
}

interface UseWorkspaceOptions {
  telemetryRef: React.RefObject<TelemetrySnapshot>;
  lastLiveRecRef: React.MutableRefObject<SavingTakeState | null>;
  onBeforeRecordStart: () => void;
  onStartVideoRecord?: () => Promise<void>;
  onFinishVideoRecord?: (trackId: string, takeId: string) => Promise<Project | null>;
  onDiscardVideoRecord?: () => Promise<void>;
  onProjectReset: () => void;
  onTrackDeleted: (trackId: string) => void;
}

export function useWorkspace({
  telemetryRef,
  lastLiveRecRef,
  onBeforeRecordStart,
  onStartVideoRecord,
  onFinishVideoRecord,
  onDiscardVideoRecord,
  onProjectReset,
  onTrackDeleted,
}: UseWorkspaceOptions) {
  const [projectDir, setProjectDir] = useState<string>("");
  const [project, setProject] = useState<Project | null>(null);
  const [audioConfig, setAudioConfig] = useState<AudioConfig>({
    inputDeviceId: null,
    outputDeviceId: null,
    inputChannelMode: "monoCh1",
    rawInputMode: true,
  });
  const [devices, setDevices] = useState<AudioDeviceList>({
    inputs: [],
    outputs: [],
  });
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [savingTake, setSavingTake] = useState<SavingTakeState | null>(null);
  const [isStartingPlayback, setIsStartingPlayback] = useState(false);
  const playbackStartRef = useRef<Promise<void> | null>(null);
  const recordPendingRef = useRef(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<ProjectSaveError | null>(null);

  const projectRef = useRef<Project | null>(null);
  projectRef.current = project;
  const selectedTrackIdRef = useRef(selectedTrackId);
  selectedTrackIdRef.current = selectedTrackId;
  const savingTakeRef = useRef(savingTake);
  savingTakeRef.current = savingTake;

  const pendingDenoise = useRef<{ timer: number; save: () => Promise<void> } | null>(null);
  const tapTimesRef = useRef<number[]>([]);

  const onBeforeRecordStartRef = useRef(onBeforeRecordStart);
  onBeforeRecordStartRef.current = onBeforeRecordStart;
  const onStartVideoRecordRef = useRef(onStartVideoRecord);
  onStartVideoRecordRef.current = onStartVideoRecord;
  const onFinishVideoRecordRef = useRef(onFinishVideoRecord);
  onFinishVideoRecordRef.current = onFinishVideoRecord;
  const onDiscardVideoRecordRef = useRef(onDiscardVideoRecord);
  onDiscardVideoRecordRef.current = onDiscardVideoRecord;
  const onProjectResetRef = useRef(onProjectReset);
  onProjectResetRef.current = onProjectReset;
  const onTrackDeletedRef = useRef(onTrackDeleted);
  onTrackDeletedRef.current = onTrackDeleted;

  // Per-channel request sequence guard so out-of-order replies never jump controls back.
  const requestSeqRef = useRef<Record<string, number>>({});
  const appliedSeqRef = useRef<Record<string, number>>({});

  const beginRequest = useCallback((channel: string) => {
    const seq = (requestSeqRef.current[channel] ?? 0) + 1;
    requestSeqRef.current[channel] = seq;
    return seq;
  }, []);

  const isLatestRequest = useCallback(
    (channel: string, seq: number) => requestSeqRef.current[channel] === seq,
    []
  );

  const claimReply = useCallback((channel: string, seq: number) => {
    if (seq <= (appliedSeqRef.current[channel] ?? 0)) return false;
    appliedSeqRef.current[channel] = seq;
    return true;
  }, []);

  const flashStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    window.setTimeout(() => {
      setStatusMessage((cur) => (cur === msg ? null : cur));
    }, 3800);
  }, []);

  useEffect(() => {
    const subscription = api.onSaveError(setSaveError);
    return () => { void subscription.then((unlisten) => unlisten()); };
  }, []);

  const retrySave = async () => {
    try {
      await api.retryProjectSave();
      setSaveError((current) => current === saveError ? null : current);
      flashStatus("Proyecto guardado.");
    } catch (error) {
      setSaveError({ projectDir, message: String(error) });
    }
  };

  const resyncProject = useCallback(() => {
    api
      .getWorkspaceState()
      .then((ws) => setProject(ws.project))
      .catch(() => {
        // keep current state
      });
  }, []);

  useEffect(() => {
    // Load project immediately; probe audio devices in parallel without blocking boot.
    (async () => {
      try {
        const ws = await api.getWorkspaceState();
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setAudioConfig(ws.audioConfig);
        if (ws.project.tracks.length > 0) {
          setSelectedTrackId(ws.project.tracks[0].id);
        }
      } catch (e) {
        flashStatus(`Error inicializando: ${e}`);
      }
    })();

    // Ask for the microphone up front on Android so the input meter works from the start.
    if (platformCapabilities.needsMicPermission) {
      api
        .requestMicrophonePermission()
        .then((granted) => {
          if (!granted) flashStatus(MIC_DENIED_MESSAGE);
        })
        .catch((e) => flashStatus(`Error solicitando el micrófono: ${e}`));
    }

    api
      .listDevices()
      .then(setDevices)
      .catch((e) => flashStatus(`Error listando dispositivos: ${e}`));

    return () => {
      if (pendingDenoise.current) window.clearTimeout(pendingDenoise.current.timer);
    };
  }, [flashStatus]);

  useEffect(() => {
    void api.setSelectedTrack(selectedTrackId);
  }, [selectedTrackId]);

  const isRecordingActive = useCallback(() => {
    const m = telemetryRef.current.mode;
    return m === "preDelay" || m === "countingIn" || m === "recording";
  }, [telemetryRef]);

  /** Requests RECORD_AUDIO where needed (no dialog once granted); false = cannot capture. */
  const ensureMicrophone = useCallback(async () => {
    if (!platformCapabilities.needsMicPermission) return true;
    try {
      if (await api.requestMicrophonePermission()) return true;
      flashStatus(MIC_DENIED_MESSAGE);
    } catch (e) {
      flashStatus(`Error solicitando el micrófono: ${e}`);
    }
    return false;
  }, [flashStatus]);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
    } catch (e) {
      flashStatus(`Error listando dispositivos: ${e}`);
    }
  }, [flashStatus]);

  const updateProject = useCallback(
    async (patch: ProjectSettingsPatch) => {
      const seq = beginRequest("settings");
      setProject((prev) => (prev ? applySettingsPatch(prev, patch) : prev));
      try {
        const updated = await api.updateProjectSettings(patch);
        if (isLatestRequest("settings", seq)) setProject(updated);
      } catch (e) {
        flashStatus(`Error guardando ajustes: ${e}`);
        if (isLatestRequest("settings", seq)) resyncProject();
      }
    },
    [flashStatus, beginRequest, isLatestRequest, resyncProject]
  );

  const updateTrackFx = useCallback(
    async (trackId: string, fx: TrackFxPatch) => {
      const channel = `fx:${trackId}`;
      const seq = beginRequest(channel);
      try {
        const updated = await api.updateTrack(trackId, { fx });
        if (claimReply(channel, seq)) setProject(updated);
      } catch (e) {
        flashStatus(`Error actualizando efectos de pista: ${e}`);
      }
    },
    [flashStatus, beginRequest, claimReply]
  );

  const updateTrack = useCallback(
    async (trackId: string, patch: TrackPatch) => {
      const channel = `track:${trackId}`;
      const seq = beginRequest(channel);
      setProject((prev) => (prev ? applyTrackPatch(prev, trackId, patch) : prev));
      try {
        const updated = await api.updateTrack(trackId, patch);
        if (isLatestRequest(channel, seq)) setProject(updated);
      } catch (e) {
        flashStatus(`Error actualizando pista: ${e}`);
        if (isLatestRequest(channel, seq)) resyncProject();
      }
    },
    [flashStatus, beginRequest, isLatestRequest, resyncProject]
  );

  const changeDenoiseStrength = useCallback(
    (strength: number, trackId?: string | null) => {
      setProject((prev) => {
        if (!prev) return prev;
        if (!trackId) {
          return {
            ...prev,
            denoise: { ...prev.denoise, enabled: true, strength },
          };
        }
        return {
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id === trackId
              ? {
                  ...t,
                  fx: {
                    ...(t.fx.useCustom
                      ? t.fx
                      : {
                          bypass: false,
                          useCustom: true,
                          reverb: prev.reverb,
                          eq: prev.masterEq,
                          compressor: prev.masterCompressor,
                          denoise: prev.denoise,
                        }),
                    bypass: false,
                    useCustom: true,
                    denoise: {
                      ...(t.fx.useCustom ? t.fx.denoise : prev.denoise),
                      enabled: true,
                      strength,
                    },
                  },
                }
              : t
          ),
        };
      });
      if (pendingDenoise.current) window.clearTimeout(pendingDenoise.current.timer);
      const denoise = { enabled: true, strength };
      const save = () => trackId
        ? updateTrackFx(trackId, { bypass: false, denoise })
        : updateProject({ denoise });
      const timer = window.setTimeout(() => {
        pendingDenoise.current = null;
        void save();
      }, 150);
      pendingDenoise.current = { timer, save };
    },
    [updateProject, updateTrackFx]
  );

  const tapTempo = useCallback(() => {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length > 0 && now - taps[taps.length - 1] > 2000) {
      taps.length = 0;
    }
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) {
        sum += taps[i] - taps[i - 1];
      }
      const avgMs = sum / (taps.length - 1);
      const bpm = Math.round(Math.max(30, Math.min(240, 60000 / avgMs)));
      void updateProject({ bpm });
    }
  }, [updateProject]);

  const captureNoiseProfile = useCallback(
    async (trackId?: string | null) => {
      if (isRecordingActive()) return;
      if (!(await ensureMicrophone())) return;
      flashStatus("Escuchando silencio (2 s)...");
      try {
        const updated = await api.captureNoiseProfile(trackId ?? null);
        setProject(updated);
        const floor = trackId
          ? updated.tracks.find((t) => t.id === trackId)?.fx.denoise.profileMeta
              ?.noiseFloorDb
          : updated.denoise.profileMeta?.noiseFloorDb;
        flashStatus(
          floor !== undefined
            ? `Perfil de ruido guardado (suelo ${floor.toFixed(1)} dBFS).`
            : "Perfil de ruido guardado."
        );
      } catch (e) {
        const msg = String(e);
        if (msg.toLowerCase().includes("cancelada")) {
          flashStatus("Captura cancelada.");
        } else {
          flashStatus(`Error capturando perfil: ${msg}`);
        }
      }
    },
    [isRecordingActive, flashStatus, ensureMicrophone]
  );

  const cancelNoiseCapture = useCallback(() => {
    void api.cancelNoiseCapture();
  }, []);

  const clearNoiseProfile = useCallback(
    async (trackId?: string | null) => {
      try {
        const updated = await api.clearNoiseProfile(trackId ?? null);
        setProject(updated);
        flashStatus("Perfil restablecido a automático.");
      } catch (e) {
        flashStatus(`Error restableciendo perfil: ${e}`);
      }
    },
    [flashStatus]
  );

  const addTrack = useCallback(async () => {
    if (isRecordingActive()) return;
    try {
      const updated = await api.addTrack();
      setProject(updated);
      const last = updated.tracks[updated.tracks.length - 1];
      if (last) setSelectedTrackId(last.id);
    } catch (e) {
      flashStatus(`Error añadiendo pista: ${e}`);
    }
  }, [isRecordingActive, flashStatus]);

  const changeRecording = useCallback(
    async (trackId?: string) => {
      if (isRecordingActive()) {
        const snapshot = lastLiveRecRef.current;
        const wasRecording =
          telemetryRef.current.mode === "recording" || snapshot !== null;
        const recTrackId =
          telemetryRef.current.recordingTrackId ?? snapshot?.trackId ?? null;
        if (snapshot && telemetryRef.current.mode === "recording") {
          setSavingTake(snapshot);
        }
        try {
          const prevProject = projectRef.current;
          const updated = await api.stopRecord(true);
          let finalProject = updated;
          const savedTakeId = findNewlySavedTakeId(prevProject, updated, recTrackId);
          let videoError: string | null = null;
          if (recTrackId && savedTakeId && onFinishVideoRecordRef.current) {
            try {
              const withVideo = await onFinishVideoRecordRef.current(
                recTrackId,
                savedTakeId
              );
              if (withVideo) finalProject = withVideo;
            } catch (ve) {
              videoError = String(ve);
            }
          } else if (onDiscardVideoRecordRef.current) {
            await onDiscardVideoRecordRef.current();
          }
          setProject(finalProject);
          if (videoError) {
            flashStatus(`Audio guardado. No se pudo guardar el vídeo. ${videoError}`);
          } else if (savedTakeId) {
            const savedTrack = finalProject.tracks.find((t) => t.id === recTrackId);
            const savedTake = savedTrack?.takes.find((tk) => tk.id === savedTakeId);
            const clippedCount = savedTake?.clippedSamples ?? 0;
            if (clippedCount > 0) {
              flashStatus(
                `Toma guardada con saturación (${clippedCount} picos) — actívalo en FX › Ruido › De-clip para repararla.`
              );
            } else {
              flashStatus("Toma guardada.");
            }
          } else if (wasRecording) {
            flashStatus("No se recibió audio del micrófono; no se guardó la toma.");
          }
        } catch (e) {
          if (onDiscardVideoRecordRef.current) {
            await onDiscardVideoRecordRef.current().catch(() => {});
          }
          resyncProject();
          flashStatus(`Error guardando toma: ${e}`);
        } finally {
          setSavingTake(null);
          lastLiveRecRef.current = null;
        }
        return;
      }

      const target =
        trackId ?? selectedTrackIdRef.current ?? projectRef.current?.tracks[0]?.id ?? null;
      if (!target) {
        flashStatus("Añade una pista primero para grabar.");
        return;
      }
      setSelectedTrackId(target);
      onBeforeRecordStartRef.current();
      lastLiveRecRef.current = null;
      if (!(await ensureMicrophone())) return;
      try {
        await onStartVideoRecordRef.current?.();
        await api.startRecord(target);
      } catch (e) {
        if (onDiscardVideoRecordRef.current) {
          await onDiscardVideoRecordRef.current().catch(() => {});
        }
        flashStatus(`No se pudo iniciar la grabación: ${e}`);
      }
    },
    [isRecordingActive, lastLiveRecRef, telemetryRef, flashStatus, ensureMicrophone, resyncProject]
  );

  const startOrStopRecord = useCallback(async (trackId?: string) => {
    if (recordPendingRef.current || savingTakeRef.current || playbackStartRef.current) return;
    recordPendingRef.current = true;
    try {
      await changeRecording(trackId);
    } finally {
      recordPendingRef.current = false;
    }
  }, [changeRecording]);

  const discardRecord = useCallback(async () => {
    if (recordPendingRef.current || !isRecordingActive()) return;
    recordPendingRef.current = true;
    lastLiveRecRef.current = null;
    try {
      const updated = await api.stopRecord(false);
      if (onDiscardVideoRecordRef.current) {
        await onDiscardVideoRecordRef.current().catch(() => {});
      }
      setProject(updated);
      flashStatus("Toma descartada.");
    } catch (e) {
      flashStatus(`Error descartando toma: ${e}`);
    } finally {
      recordPendingRef.current = false;
    }
  }, [isRecordingActive, lastLiveRecRef, flashStatus]);

  const selectTrack = useCallback((trackId: string) => {
    setSelectedTrackId(trackId);
  }, []);

  const toggleTrackFxBypass = useCallback(
    (trackId: string) => {
      const tr = projectRef.current?.tracks.find((t) => t.id === trackId);
      if (!tr) return;
      void updateTrackFx(trackId, { bypass: !tr.fx.bypass });
    },
    [updateTrackFx]
  );

  const deleteTrack = useCallback(
    async (trackId: string) => {
      try {
        const updated = await api.deleteTrack(trackId);
        setProject(updated);
        if (selectedTrackIdRef.current === trackId) {
          setSelectedTrackId(updated.tracks[0]?.id ?? null);
        }
        onTrackDeletedRef.current(trackId);
      } catch (e) {
        flashStatus(`Error eliminando pista: ${e}`);
      }
    },
    [flashStatus]
  );

  const deleteTake = useCallback(
    async (trackId: string, takeId: string) => {
      try {
        const updated = await api.deleteTake(trackId, takeId);
        setProject(updated);
      } catch (e) {
        flashStatus(`Error borrando toma: ${e}`);
      }
    },
    [flashStatus]
  );

  const setTakeVideoSyncOffset = useCallback(
    async (trackId: string, takeId: string, offsetMs: number, applyToAll = false) => {
      const channel = applyToAll ? "videoSync:all" : `videoSync:${takeId}`;
      const seq = beginRequest(channel);
      setProject((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          tracks: prev.tracks.map((tr) => ({
            ...tr,
            takes: tr.takes.map((tk) =>
              applyToAll
                ? tk.videoFileName
                  ? { ...tk, videoSyncOffsetMs: offsetMs }
                  : tk
                : tr.id === trackId && tk.id === takeId
                ? { ...tk, videoSyncOffsetMs: offsetMs }
                : tk
            ),
          })),
        };
      });
      try {
        const updated = await api.setTakeVideoSyncOffset(
          trackId,
          takeId,
          offsetMs,
          applyToAll
        );
        if (isLatestRequest(channel, seq)) setProject(updated);
        if (applyToAll) {
          flashStatus(`Sincronía de vídeo (${offsetMs > 0 ? "+" : ""}${Math.round(offsetMs)} ms) aplicada a todas las tomas.`);
        }
      } catch (e) {
        flashStatus(`Error guardando sincronía de vídeo: ${e}`);
        if (isLatestRequest(channel, seq)) resyncProject();
      }
    },
    [beginRequest, isLatestRequest, flashStatus, resyncProject]
  );

  const seek = useCallback((secs: number) => {
    if (!isRecordingActive()) void api.seek(secs);
  }, [isRecordingActive]);

  const togglePlay = useCallback(async () => {
    if (recordPendingRef.current || playbackStartRef.current || savingTakeRef.current) return;
    if (isRecordingActive()) {
      await startOrStopRecord();
      return;
    }
    const mode = telemetryRef.current.mode;
    try {
      if (mode === "playing" || mode === "metronomePreview") {
        await api.stop();
      } else {
        setIsStartingPlayback(true);
        try {
          playbackStartRef.current = api.play();
          await playbackStartRef.current;
        } finally {
          playbackStartRef.current = null;
          setIsStartingPlayback(false);
        }
      }
    } catch (e) {
      flashStatus(`Error de reproducción: ${e}`);
    }
  }, [flashStatus, isRecordingActive, startOrStopRecord, telemetryRef]);

  const stopTransport = useCallback(() => {
    if (isRecordingActive()) {
      void startOrStopRecord();
    } else if (playbackStartRef.current) {
      void playbackStartRef.current.then(() => api.stop()).catch(() => {});
    } else {
      void api.stop();
    }
  }, [isRecordingActive, startOrStopRecord]);

  const stepBars = useCallback(
    async (deltaBars: number) => {
      const cur = projectRef.current;
      if (!cur || isRecordingActive()) return;
      const secPerBar =
        (60 / Math.max(20, cur.bpm)) * Math.max(1, cur.beatsPerBar);
      const next = Math.max(
        0,
        telemetryRef.current.playheadSecs + deltaBars * secPerBar
      );
      await api.seek(next);
    },
    [isRecordingActive, telemetryRef]
  );

  const changeAudioConfig = useCallback(
    async (next: AudioConfig) => {
      setAudioConfig(next);
      try {
        const confirmed = await api.setAudioConfig(next);
        setAudioConfig(confirmed);
      } catch (e) {
        flashStatus(`Error aplicando dispositivo de audio: ${e}`);
      }
    },
    [flashStatus]
  );

  /** Swaps the workspace to the project returned by an open/create command. */
  const switchWorkspace = useCallback(
    async (load: () => Promise<WorkspaceState>, verb: "abierto" | "creado") => {
      if (recordPendingRef.current || isRecordingActive()) return false;
      try {
        const pending = pendingDenoise.current;
        if (pending) {
          window.clearTimeout(pending.timer);
          pendingDenoise.current = null;
          await pending.save();
        }
        const ws = await load();
        setSaveError((current) => current?.projectDir === ws.projectDir ? current : null);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setSelectedTrackId(ws.project.tracks[0]?.id ?? null);
        onProjectResetRef.current();
        flashStatus(`Proyecto ${verb}: ${ws.project.name}`);
        return true;
      } catch (e) {
        flashStatus(
          `Error ${verb === "abierto" ? "abriendo" : "creando"} proyecto: ${e}`
        );
        return false;
      }
    },
    [flashStatus, isRecordingActive]
  );

  const openProject = useCallback(async () => {
    const chosen = await api.pickProjectDirectory("Abrir proyecto");
    if (typeof chosen === "string") {
      await switchWorkspace(() => api.openProject(chosen), "abierto");
    }
  }, [switchWorkspace]);

  const newProject = useCallback(async () => {
    const chosen = await api.pickProjectDirectory("Carpeta del nuevo proyecto");
    if (typeof chosen === "string") {
      const folderName =
        chosen.split(/[\\/]/).filter(Boolean).pop() ?? "Nuevo proyecto";
      await switchWorkspace(() => api.createProject(chosen, folderName), "creado");
    }
  }, [switchWorkspace]);

  const openLibraryProject = useCallback(
    (directory: string) => switchWorkspace(() => api.openProject(directory), "abierto"),
    [switchWorkspace]
  );

  const createLibraryProject = useCallback(
    (name: string) => switchWorkspace(() => api.createLibraryProject(name), "creado"),
    [switchWorkspace]
  );

  return {
    projectDir,
    project,
    projectRef,
    audioConfig,
    devices,
    selectedTrackId,
    setSelectedTrackId,
    savingTake,
    isStartingPlayback,
    statusMessage,
    saveError: saveError?.projectDir === projectDir ? saveError.message : null,
    retrySave,
    flashStatus,
    refreshDevices,
    updateProject,
    updateTrack,
    updateTrackFx,
    changeDenoiseStrength,
    tapTempo,
    captureNoiseProfile,
    cancelNoiseCapture,
    clearNoiseProfile,
    addTrack,
    startOrStopRecord,
    discardRecord,
    selectTrack,
    toggleTrackFxBypass,
    deleteTrack,
    deleteTake,
    setTakeVideoSyncOffset,
    seek,
    togglePlay,
    stopTransport,
    stepBars,
    changeAudioConfig,
    openProject,
    newProject,
    openLibraryProject,
    createLibraryProject,
  };
}
