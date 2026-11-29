import { useCallback, useEffect, useRef, useState } from "react";
import { api, platformCapabilities } from "../api";
import { readRawPref, writePref } from "../platform/storage";
import type { CameraDeviceInfo, Project } from "../types";

const CAMERA_DENIED_MESSAGE =
  "Permiso de cámara denegado: actívalo en Ajustes › Aplicaciones › Arco › Permisos para grabar vídeo.";

const STORAGE_KEYS = {
  deviceId: "arco.camera.deviceId",
  mirrored: "arco.camera.mirrored",
};

function mockCameraDevices(): CameraDeviceInfo[] {
  return platformCapabilities.isMobile
    ? [
        { id: "mock-cam-front", label: "Cámara frontal", facing: "user" },
        { id: "mock-cam-back", label: "Cámara trasera", facing: "environment" },
      ]
    : [
        { id: "mock-cam-front", label: "Webcam HD integrada (Mock)", facing: "user" },
        { id: "mock-cam-back", label: "Webcam USB 1080p (Mock)", facing: "environment" },
      ];
}

function pickRecorderMime(): { mimeType: string; extension: "mp4" | "webm" } {
  if (typeof MediaRecorder === "undefined") {
    return { mimeType: "", extension: "webm" };
  }
  const candidates: Array<{ mimeType: string; extension: "mp4" | "webm" }> = [
    { mimeType: "video/mp4;codecs=avc1.42E01E", extension: "mp4" },
    { mimeType: "video/mp4", extension: "mp4" },
    { mimeType: "video/webm;codecs=h264", extension: "webm" },
    { mimeType: "video/webm;codecs=vp8", extension: "webm" },
    { mimeType: "video/webm", extension: "webm" },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: "", extension: "webm" };
}

interface ActiveVideoSession {
  captureId: string;
  recorder: MediaRecorder | null;
  videoStartPerfMs: number;
  audioStartPerfMs: number | null;
  audioSyncSamples: number;
  width: number | null;
  height: number | null;
  mirrored: boolean;
  chunkChain: Promise<void>;
  stopPromise: Promise<void> | null;
}

export interface CameraController {
  enabled: boolean;
  mirrored: boolean;
  showPreview: boolean;
  selectedCameraId: string;
  cameras: CameraDeviceInfo[];
  stream: MediaStream | null;
  isMockCamera: boolean;
  cameraError: string | null;
  toggleEnabled: () => Promise<void>;
  setMirrored: (value: boolean) => void;
  setShowPreview: (value: boolean) => void;
  selectCamera: (cameraId: string) => void;
  refreshCameras: () => Promise<void>;
  beginRecordingSession: () => Promise<void>;
  noteAudioRecordingTick: (recordingDurationSecs: number) => void;
  finishRecordingSession: (trackId: string, takeId: string) => Promise<Project | null>;
  discardRecordingSession: () => Promise<void>;
}

export function useCamera(onStatus: (msg: string) => void): CameraController {
  const isMockCamera = platformCapabilities.isMock;
  const [enabled, setEnabled] = useState(false);
  const [mirrored, setMirroredState] = useState(
    () => readRawPref(STORAGE_KEYS.mirrored) !== "0"
  );
  const [showPreview, setShowPreview] = useState(true);
  const [cameras, setCameras] = useState<CameraDeviceInfo[]>(() =>
    isMockCamera ? mockCameraDevices() : []
  );
  const [selectedCameraId, setSelectedCameraId] = useState<string>(
    () => readRawPref(STORAGE_KEYS.deviceId) ?? (isMockCamera ? "mock-cam-front" : "")
  );
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;
  const streamRef = useRef<MediaStream | null>(null);
  const sessionRef = useRef<ActiveVideoSession | null>(null);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const stopStream = useCallback(() => {
    const cur = streamRef.current;
    if (cur) {
      for (const track of cur.getTracks()) track.stop();
      streamRef.current = null;
      setStream(null);
    }
  }, []);

  const refreshCameras = useCallback(async () => {
    if (isMockCamera) {
      setCameras(mockCameraDevices());
      return;
    }
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const videoInputs: CameraDeviceInfo[] = list
        .filter((d) => d.kind === "videoinput")
        .map((d, idx) => {
          const lower = d.label.toLowerCase();
          const facing =
            lower.includes("back") || lower.includes("rear") || lower.includes("trasera")
              ? "environment"
              : lower.includes("front") || lower.includes("user") || lower.includes("frontal")
              ? "user"
              : undefined;
          return {
            id: d.deviceId,
            label: d.label || `Cámara ${idx + 1}`,
            facing,
          };
        });
      setCameras(videoInputs);
      setSelectedCameraId((cur) =>
        cur && videoInputs.some((c) => c.id === cur) ? cur : videoInputs[0]?.id ?? ""
      );
    } catch {
      // ignore enumeration errors until camera permission is granted
    }
  }, [isMockCamera]);

  const openCameraStream = useCallback(
    async (cameraId: string) => {
      setCameraError(null);
      if (isMockCamera) return true;
      if (!navigator.mediaDevices?.getUserMedia) {
        const msg = "Este entorno no soporta captura de cámara.";
        setCameraError(msg);
        onStatusRef.current(msg);
        return false;
      }

      if (platformCapabilities.needsCameraPermission) {
        try {
          const granted = await api.requestCameraPermission();
          if (!granted) {
            setCameraError(CAMERA_DENIED_MESSAGE);
            onStatusRef.current(CAMERA_DENIED_MESSAGE);
            return false;
          }
        } catch (e) {
          const msg = `Error solicitando permiso de cámara: ${e}`;
          setCameraError(msg);
          onStatusRef.current(msg);
          return false;
        }
      }

      stopStream();
      try {
        // CRITICAL INVARIANT: audio MUST always be false so WASAPI RAW / AAudio is never touched.
        const videoConstraints: MediaTrackConstraints = {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
          ...(cameraId ? { deviceId: { exact: cameraId } } : { facingMode: "user" }),
        };
        const nextStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = nextStream;
        setStream(nextStream);
        await refreshCameras();
        return true;
      } catch (e) {
        const msg = `No se pudo abrir la cámara: ${e instanceof Error ? e.message : String(e)}`;
        setCameraError(msg);
        onStatusRef.current(msg);
        return false;
      }
    },
    [isMockCamera, refreshCameras, stopStream]
  );

  useEffect(() => {
    if (!enabled) {
      stopStream();
      return;
    }
    let cancelled = false;
    void openCameraStream(selectedCameraId).then((ok) => {
      if (!ok && !cancelled) {
        setEnabled(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, selectedCameraId, openCameraStream, stopStream]);

  useEffect(() => {
    return () => {
      stopStream();
    };
  }, [stopStream]);

  const toggleEnabled = useCallback(async () => {
    setCameraError(null);
    if (enabledRef.current) {
      setEnabled(false);
      stopStream();
      return;
    }
    setShowPreview(true);
    setEnabled(true);
  }, [stopStream]);

  const setMirrored = useCallback((value: boolean) => {
    setMirroredState(value);
    writePref(STORAGE_KEYS.mirrored, value ? "1" : "0");
  }, []);

  const selectCamera = useCallback(
    (cameraId: string) => {
      setSelectedCameraId(cameraId);
      writePref(STORAGE_KEYS.deviceId, cameraId);
      const chosen = cameras.find((c) => c.id === cameraId);
      if (chosen?.facing === "environment") {
        setMirrored(false);
      } else if (chosen?.facing === "user") {
        setMirrored(true);
      }
    },
    [cameras, setMirrored]
  );

  const beginRecordingSession = useCallback(async () => {
    if (!enabledRef.current) return;

    const activeStream = streamRef.current;
    const { mimeType, extension } = pickRecorderMime();
    let captureId: string;
    try {
      captureId = await api.beginVideoCapture(extension);
    } catch (e) {
      onStatusRef.current(`No se pudo iniciar grabación de vídeo: ${e}`);
      return;
    }

    const session: ActiveVideoSession = {
      captureId,
      recorder: null,
      videoStartPerfMs: performance.now(),
      audioStartPerfMs: null,
      audioSyncSamples: 0,
      width: 1280,
      height: 720,
      mirrored: mirroredRef.current,
      chunkChain: Promise.resolve(),
      stopPromise: null,
    };

    if (activeStream && typeof MediaRecorder !== "undefined") {
      const settings = activeStream.getVideoTracks()[0]?.getSettings();
      session.width = settings?.width ?? 1280;
      session.height = settings?.height ?? 720;

      try {
        const recorder = new MediaRecorder(
          activeStream,
          mimeType
            ? { mimeType, videoBitsPerSecond: 4_000_000 }
            : { videoBitsPerSecond: 4_000_000 }
        );
        recorder.onstart = () => {
          session.videoStartPerfMs = performance.now();
        };
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            const blob = ev.data;
            session.chunkChain = session.chunkChain
              .then(async () => {
                const buf = await blob.arrayBuffer();
                await api.appendVideoChunk(captureId, new Uint8Array(buf));
              })
              .catch(() => {
                // Keep chain alive so stop can still finalize cleanly.
              });
          }
        };
        session.recorder = recorder;
        session.videoStartPerfMs = performance.now();
        recorder.start(1000);
      } catch (e) {
        onStatusRef.current(`Error iniciando MediaRecorder: ${e}`);
        await api.discardVideoCapture(captureId).catch(() => {});
        return;
      }
    }

    sessionRef.current = session;
  }, []);

  const noteAudioRecordingTick = useCallback((recordingDurationSecs: number) => {
    const session = sessionRef.current;
    if (!session || session.audioSyncSamples >= 8) return;
    const candidateStartMs = performance.now() - recordingDurationSecs * 1000;
    if (session.audioStartPerfMs === null || candidateStartMs < session.audioStartPerfMs) {
      session.audioStartPerfMs = candidateStartMs;
    }
    session.audioSyncSamples += 1;
  }, []);

  const stopRecorder = async (session: ActiveVideoSession) => {
    const rec = session.recorder;
    if (rec && rec.state !== "inactive") {
      await new Promise<void>((resolve) => {
        rec.addEventListener("stop", () => resolve(), { once: true });
        try {
          rec.stop();
        } catch {
          resolve();
        }
      });
    }
    await session.chunkChain;
  };

  const finishRecordingSession = useCallback(
    async (trackId: string, takeId: string): Promise<Project | null> => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session) return null;

      await stopRecorder(session);
      const audioStart = session.audioStartPerfMs ?? session.videoStartPerfMs;
      const offsetMs = Math.max(0, audioStart - session.videoStartPerfMs);

      return api.finishVideoCapture({
        captureId: session.captureId,
        trackId,
        takeId,
        videoStartOffsetMs: Math.round(offsetMs * 10) / 10,
        width: session.width,
        height: session.height,
        mirrored: session.mirrored,
      });
    },
    []
  );

  const discardRecordingSession = useCallback(async () => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session) return;
    await stopRecorder(session);
    await api.discardVideoCapture(session.captureId).catch(() => {});
  }, []);

  return {
    enabled,
    mirrored,
    showPreview,
    selectedCameraId,
    cameras,
    stream,
    isMockCamera,
    cameraError,
    toggleEnabled,
    setMirrored,
    setShowPreview,
    selectCamera,
    refreshCameras,
    beginRecordingSession,
    noteAudioRecordingTick,
    finishRecordingSession,
    discardRecordingSession,
  };
}
