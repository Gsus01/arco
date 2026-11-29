import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  Circle,
  Download,
  FolderOpen,
  FolderPlus,
  Headphones,
  Keyboard,
  Loader2,
  Mic,
  Minus,
  MoveVertical,
  Play,
  Plus,
  RefreshCw,
  SkipBack,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  api,
  type ProjectSettingsPatch,
  type TrackFxPatch,
  type TrackPatch,
} from "./api";
import { getInitialScenarioFxUi } from "./mockBackend";
import { CalibrationModal } from "./components/CalibrationModal";
import { ExportModal } from "./components/ExportModal";
import {
  FxInspector,
  projectHasGlobalFx,
  type FxFloatRect,
  type FxPanelMode,
} from "./components/fx/FxInspector";
import { NumberStepper } from "./components/NumberStepper";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TimelineRuler } from "./components/TimelineRuler";
import { TrackRow } from "./components/TrackRow";
import type {
  AudioConfig,
  AudioDeviceList,
  InputChannelMode,
  Project,
  TelemetrySnapshot,
} from "./types";

const TRACK_COLORS = [
  "#c98a4b",
  "#5ea383",
  "#5b8ec9",
  "#b86b86",
  "#b5a24a",
  "#8b78c7",
];

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  mode: "stopped",
  playheadSamples: 0,
  playheadSecs: 0,
  bar: 1,
  beat: 1,
  beatFraction: 0,
  preDelayRemainingMs: 0,
  inputPeak: 0,
  inputRms: 0,
  inputClip: false,
  outputPeakL: 0,
  outputPeakR: 0,
  trackGrDb: 0,
  masterGrDb: 0,
  recordingTrackId: null,
  recordingDurationSecs: 0,
  recordingPeaks: [],
  totalDurationSecs: 0,
};

const NO_PEAKS: number[] = [];

/** Drops keys whose value is `undefined` so a spread never erases existing fields. */
function definedOnly<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(obj) as (keyof T)[]) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return out;
}

/** Optimistic local mirror of `update_project_settings` (the backend reply stays authoritative). */
function applySettingsPatch(p: Project, patch: ProjectSettingsPatch): Project {
  const { denoise, ...rest } = patch;
  const next: Project = { ...p, ...definedOnly(rest) };
  if (denoise) {
    next.denoise = { ...p.denoise, ...definedOnly(denoise) };
  }
  return next;
}

/** Optimistic local mirror of the simple (non-FX) fields of `update_track`. */
function applyTrackPatch(p: Project, trackId: string, patch: TrackPatch): Project {
  const { fx: _fx, ...simple } = patch;
  const fields = definedOnly(simple);
  if (Object.keys(fields).length === 0) return p;
  return {
    ...p,
    tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...fields } : t)),
  };
}

function readNumberPref(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(min, Math.min(max, n));
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function readModePref(): FxPanelMode {
  try {
    const raw = window.localStorage.getItem("arco.fxMode");
    if (raw === "docked" || raw === "floating") return raw;
  } catch {
    // ignore
  }
  return "floating";
}

function defaultFloatRect(scale: number): FxFloatRect {
  const vw = Math.max(800, window.innerWidth / scale);
  const vh = Math.max(520, window.innerHeight / scale);
  const width = 368;
  const height = Math.max(380, Math.min(620, Math.round(vh - 110)));
  return {
    x: Math.max(24, Math.round(vw - width - 20)),
    y: 66,
    width,
    height,
  };
}

function readFloatRectPref(scale: number): FxFloatRect {
  try {
    const raw = window.localStorage.getItem("arco.fxFloatRect");
    if (raw) {
      const p = JSON.parse(raw) as Partial<FxFloatRect>;
      if (
        typeof p.x === "number" &&
        typeof p.y === "number" &&
        typeof p.width === "number" &&
        typeof p.height === "number"
      ) {
        return {
          x: p.x,
          y: p.y,
          width: Math.max(308, Math.min(760, p.width)),
          height: Math.max(340, Math.min(860, p.height)),
        };
      }
    }
  } catch {
    // ignore
  }
  return defaultFloatRect(scale);
}

function formatTime(secs: number): string {
  const neg = secs < 0;
  const abs = Math.abs(secs);
  const mins = Math.floor(abs / 60);
  const rem = abs - mins * 60;
  return `${neg ? "-" : ""}${String(mins).padStart(2, "0")}:${rem
    .toFixed(1)
    .padStart(4, "0")}`;
}

function MetronomeIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5.5 20.5 9.2 4.8A1.8 1.8 0 0 1 11 3.4h2a1.8 1.8 0 0 1 1.8 1.4l3.7 15.7a1 1 0 0 1-1 1.2H6.5a1 1 0 0 1-1-1.2Z" />
      <path d="M12 16.5 17.5 6.5" />
      <circle cx="15.3" cy="10.5" r="1.4" fill="currentColor" stroke="none" />
      <path d="M8.2 16.5h7.6" />
    </svg>
  );
}

type OpenPopover = "metronome" | "audio" | null;
type FxTarget = "global" | string | null;

interface SavingTakeState {
  trackId: string;
  durationSecs: number;
  peaks: number[];
}

export default function App() {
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
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [fxTarget, setFxTarget] = useState<FxTarget>(
    () => getInitialScenarioFxUi().target
  );
  const lastFxTargetRef = useRef<"global" | string>("global");

  const [fxPanelMode, setFxPanelMode] = useState<FxPanelMode>(
    () => getInitialScenarioFxUi().mode ?? readModePref()
  );
  const [fxDockWidth, setFxDockWidth] = useState<number>(() =>
    readNumberPref("arco.fxDockWidth", 336, 280, 560)
  );
  const [uiScale, setUiScale] = useState<number>(() =>
    readNumberPref("arco.uiScale", 1.0, 0.85, 1.25)
  );
  const [fxFloatRect, setFxFloatRect] = useState<FxFloatRect>(() =>
    readFloatRectPref(readNumberPref("arco.uiScale", 1.0, 0.85, 1.25))
  );
  const [fxFocusPulse, setFxFocusPulse] = useState(0);

  // Workspace view & resizing state
  const [headerWidth, setHeaderWidth] = useState<number>(() =>
    readNumberPref("arco.headerWidth", 284, 232, 380)
  );
  const [trackHeight, setTrackHeight] = useState<number>(() =>
    readNumberPref("arco.trackHeight", 98, 72, 156)
  );
  const [timelineZoom, setTimelineZoom] = useState<number>(1.0);
  const [stageWidth, setStageWidth] = useState<number>(960);

  const [processingDenoise, setProcessingDenoise] = useState(false);
  const [savingTake, setSavingTake] = useState<SavingTakeState | null>(null);
  const [showCalibration, setShowCalibration] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const metroAnchorRef = useRef<HTMLDivElement | null>(null);
  const audioAnchorRef = useRef<HTMLDivElement | null>(null);
  const arrangementScrollRef = useRef<HTMLDivElement | null>(null);
  const lcdBpmRef = useRef<HTMLDivElement | null>(null);
  const projectRef = useRef<Project | null>(null);
  const denoiseTimerRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const lastLiveRecRef = useRef<SavingTakeState | null>(null);

  projectRef.current = project;
  const selectedTrackIdRef = useRef(selectedTrackId);
  selectedTrackIdRef.current = selectedTrackId;
  const fxTargetRef = useRef(fxTarget);
  fxTargetRef.current = fxTarget;

  // Per-channel request counters: when several edits of the same thing (a fader drag, a
  // name being typed) are in flight, only the reply to the newest one is applied, so an
  // out-of-order older reply can't make the control jump back.
  const requestSeqRef = useRef<Record<string, number>>({});
  const beginRequest = useCallback((channel: string) => {
    const seq = (requestSeqRef.current[channel] ?? 0) + 1;
    requestSeqRef.current[channel] = seq;
    return seq;
  }, []);
  const isLatestRequest = useCallback(
    (channel: string, seq: number) => requestSeqRef.current[channel] === seq,
    []
  );
  const appliedSeqRef = useRef<Record<string, number>>({});
  const claimReply = useCallback((channel: string, seq: number) => {
    if (seq <= (appliedSeqRef.current[channel] ?? 0)) return false;
    appliedSeqRef.current[channel] = seq;
    return true;
  }, []);
  // After a failed optimistic edit, reload the authoritative project from the backend.
  const resyncProject = useCallback(() => {
    api
      .getWorkspaceState()
      .then((ws) => setProject(ws.project))
      .catch(() => {
        // keep current state
      });
  }, []);

  useEffect(() => {
    if (fxTarget !== null) {
      lastFxTargetRef.current = fxTarget;
    }
  }, [fxTarget]);

  // Persist layout preferences
  useEffect(() => {
    try {
      window.localStorage.setItem("arco.fxMode", fxPanelMode);
      window.localStorage.setItem("arco.fxDockWidth", String(fxDockWidth));
      window.localStorage.setItem("arco.fxFloatRect", JSON.stringify(fxFloatRect));
      window.localStorage.setItem("arco.headerWidth", String(headerWidth));
      window.localStorage.setItem("arco.trackHeight", String(trackHeight));
      window.localStorage.setItem("arco.uiScale", String(uiScale));
    } catch {
      // ignore storage errors
    }
  }, [fxPanelMode, fxDockWidth, fxFloatRect, headerWidth, trackHeight, uiScale]);

  // Keep floating FX window clamped inside viewport when resizing window or changing UI scale
  useEffect(() => {
    const clampFloat = () => {
      const vw = Math.max(480, window.innerWidth / uiScale);
      const vh = Math.max(400, window.innerHeight / uiScale);
      setFxFloatRect((prev) => {
        const width = Math.min(prev.width, Math.max(308, Math.round(vw - 24)));
        const height = Math.min(prev.height, Math.max(340, Math.round(vh - 90)));
        const x = Math.max(8, Math.min(Math.round(vw - width - 8), prev.x));
        const y = Math.max(58, Math.min(Math.round(vh - 80), prev.y));
        if (x === prev.x && y === prev.y && width === prev.width && height === prev.height) {
          return prev;
        }
        return { x, y, width, height };
      });
    };
    clampFloat();
    window.addEventListener("resize", clampFloat);
    return () => window.removeEventListener("resize", clampFloat);
  }, [uiScale]);

  // Observe arrangement scroll container width for exact 1:1 horizontal zoom sizing
  useEffect(() => {
    const el = arrangementScrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setStageWidth(el.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project !== null]);

  useEffect(() => {
    void api.setSelectedTrack(selectedTrackId);
  }, [selectedTrackId]);

  const flashStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    window.setTimeout(() => {
      setStatusMessage((cur) => (cur === msg ? null : cur));
    }, 3800);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
    } catch (e) {
      flashStatus(`Error listando dispositivos: ${e}`);
    }
  }, [flashStatus]);

  const closePopovers = useCallback(() => {
    setOpenPopover((cur) => {
      if (cur === "metronome") {
        void api.metronomePreviewStop();
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!openPopover) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        openPopover === "metronome" &&
        metroAnchorRef.current &&
        !metroAnchorRef.current.contains(target)
      ) {
        closePopovers();
      }
      if (
        openPopover === "audio" &&
        audioAnchorRef.current &&
        !audioAnchorRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [openPopover, closePopovers]);

  useEffect(() => {
    // Show the project as soon as it is available; device enumeration can be slow
    // (it probes every endpoint) and only feeds the Audio popover.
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
    api
      .listDevices()
      .then(setDevices)
      .catch((e) => flashStatus(`Error listando dispositivos: ${e}`));

    let disposed = false;
    let unlistenTelemetry: (() => void) | null = null;
    let unlistenFx: (() => void) | null = null;

    api.onTelemetry((snap) => {
      if (snap.mode === "recording" && snap.recordingTrackId) {
        lastLiveRecRef.current = {
          trackId: snap.recordingTrackId,
          durationSecs: snap.recordingDurationSecs,
          peaks: snap.recordingPeaks,
        };
      }
      setTelemetry(snap);
    }).then((fn) => {
      // If the effect was cleaned up before `listen` resolved, detach right away
      // (otherwise the listener leaks and every event is handled twice).
      if (disposed) fn();
      else unlistenTelemetry = fn;
    });

    api.onFxProcessing((ev) => {
      setProcessingDenoise(ev.busy);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenFx = fn;
    });

    return () => {
      disposed = true;
      if (unlistenTelemetry) unlistenTelemetry();
      if (unlistenFx) unlistenFx();
    };
  }, [flashStatus]);

  const isRecordingSession =
    telemetry.mode === "preDelay" ||
    telemetry.mode === "countingIn" ||
    telemetry.mode === "recording";
  const isPlaying = telemetry.mode === "playing";
  const isMetronomePreviewing = telemetry.mode === "metronomePreview";

  const visibleDuration = useMemo(() => {
    const maxTake =
      project?.tracks.reduce((acc, tr) => {
        const active = tr.takes.find((t) => t.id === tr.activeTakeId);
        return Math.max(acc, active?.durationSecs ?? 0);
      }, 0) ?? 0;
    const raw = Math.max(
      telemetry.totalDurationSecs,
      maxTake,
      telemetry.recordingDurationSecs,
      savingTake?.durationSecs ?? 0,
      16
    );
    return raw > 16 ? raw * 1.12 : 16;
  }, [
    project,
    telemetry.totalDurationSecs,
    telemetry.recordingDurationSecs,
    savingTake,
  ]);

  const baseLaneWidth = Math.max(260, stageWidth - headerWidth);
  const laneWidthPx = Math.round(baseLaneWidth * timelineZoom);

  // Mouse-anchored Ctrl+Wheel timeline zoom & Shift+Wheel horizontal scroll
  useEffect(() => {
    const el = arrangementScrollRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const cursorX = (e.clientX - rect.left) / uiScale;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;

        setTimelineZoom((prev) => {
          const next = Math.max(1, Math.min(12, Math.round(prev * factor * 100) / 100));
          const oldLane = Math.max(260, el.clientWidth - headerWidth) * prev;
          const newLane = Math.max(260, el.clientWidth - headerWidth) * next;
          const laneCursor = Math.max(0, cursorX - headerWidth);
          const frac = oldLane > 0 ? (el.scrollLeft + laneCursor) / oldLane : 0;
          window.requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, frac * newLane - laneCursor);
          });
          return next;
        });
      } else if (e.shiftKey && timelineZoom > 1) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [headerWidth, timelineZoom, uiScale, project !== null]);

  // Drag vertical splitter to resize track header column
  const handleHeaderResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = headerWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / uiScale;
      setHeaderWidth(Math.round(Math.max(232, Math.min(380, startW + dx))));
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

  const adjustTimelineZoom = useCallback(
    (factor: number) => {
      const el = arrangementScrollRef.current;
      setTimelineZoom((prev) => {
        const next = Math.max(1, Math.min(12, Math.round(prev * factor * 100) / 100));
        if (el) {
          const base = Math.max(260, el.clientWidth - headerWidth);
          const centerOffset = base * 0.5;
          const frac = (el.scrollLeft + centerOffset) / (base * prev);
          window.requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, frac * (base * next) - centerOffset);
          });
        }
        return next;
      });
    },
    [headerWidth]
  );

  const adjustUiScale = useCallback((delta: number) => {
    setUiScale((prev) =>
      Math.max(0.85, Math.min(1.25, Math.round((prev + delta) * 20) / 20))
    );
  }, []);

  const handleUpdateProject = useCallback(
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

  // Mouse wheel directly on the LCD BPM readout adjusts tempo effortlessly
  useEffect(() => {
    const el = lcdBpmRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const cur = projectRef.current;
      if (!cur) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 5 : 1;
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = Math.max(30, Math.min(240, Math.round(cur.bpm) + dir * step));
      if (next !== Math.round(cur.bpm)) {
        void handleUpdateProject({ bpm: next });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [handleUpdateProject, project !== null]);

  const handleUpdateTrackFx = useCallback(
    async (trackId: string, fx: TrackFxPatch) => {
      // FX edits aren't mirrored locally, so every in-order reply is applied (the slider
      // follows the drag); only a reply older than one already applied is dropped.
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

  const handleTrackUpdate = useCallback(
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

  const handleDenoiseStrengthChange = useCallback(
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
      if (denoiseTimerRef.current !== null) {
        window.clearTimeout(denoiseTimerRef.current);
      }
      denoiseTimerRef.current = window.setTimeout(() => {
        denoiseTimerRef.current = null;
        if (trackId) {
          void handleUpdateTrackFx(trackId, {
            bypass: false,
            denoise: { enabled: true, strength },
          });
        } else {
          void handleUpdateProject({
            denoise: { enabled: true, strength },
          });
        }
      }, 150);
    },
    [handleUpdateProject, handleUpdateTrackFx]
  );

  const handleTapTempo = useCallback(() => {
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
      void handleUpdateProject({ bpm });
    }
  }, [handleUpdateProject]);

  const handleCaptureNoiseProfile = useCallback(
    async (trackId?: string | null) => {
      if (isRecordingSession) return;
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
    [isRecordingSession, flashStatus]
  );

  const handleCancelNoiseCapture = useCallback(() => {
    void api.cancelNoiseCapture();
  }, []);

  const handleClearNoiseProfile = useCallback(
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

  const handleAddTrack = useCallback(async () => {
    if (isRecordingSession) return;
    try {
      const updated = await api.addTrack();
      setProject(updated);
      const last = updated.tracks[updated.tracks.length - 1];
      if (last) setSelectedTrackId(last.id);
    } catch (e) {
      flashStatus(`Error añadiendo pista: ${e}`);
    }
  }, [isRecordingSession, flashStatus]);

  const handleStartOrStopRecord = useCallback(
    async (trackId?: string) => {
      if (savingTake) return;

      if (isRecordingSession) {
        const snapshot = lastLiveRecRef.current;
        if (snapshot && telemetry.mode === "recording") {
          setSavingTake(snapshot);
        }
        try {
          const updated = await api.stopRecord(true);
          setProject(updated);
          if (snapshot) {
            flashStatus("Toma guardada.");
          }
        } catch (e) {
          flashStatus(`Error guardando toma: ${e}`);
        } finally {
          setSavingTake(null);
          lastLiveRecRef.current = null;
        }
        return;
      }

      const target =
        trackId ?? selectedTrackId ?? project?.tracks[0]?.id ?? null;
      if (!target) {
        flashStatus("Añade una pista primero para grabar.");
        return;
      }
      setSelectedTrackId(target);
      closePopovers();
      lastLiveRecRef.current = null;
      try {
        await api.startRecord(target);
      } catch (e) {
        flashStatus(`No se pudo iniciar la grabación: ${e}`);
      }
    },
    [
      savingTake,
      isRecordingSession,
      telemetry.mode,
      selectedTrackId,
      project,
      closePopovers,
      flashStatus,
    ]
  );

  const handleDiscardRecord = useCallback(async () => {
    if (!isRecordingSession) return;
    lastLiveRecRef.current = null;
    try {
      const updated = await api.stopRecord(false);
      setProject(updated);
      flashStatus("Toma descartada.");
    } catch (e) {
      flashStatus(`Error descartando toma: ${e}`);
    }
  }, [isRecordingSession, flashStatus]);

  // Stable, id-keyed handlers for <TrackRow> (memoized): they read the latest state
  // through refs so their identity never changes between renders.
  const startOrStopRecordRef = useRef(handleStartOrStopRecord);
  startOrStopRecordRef.current = handleStartOrStopRecord;

  const handleSelectTrack = useCallback((trackId: string) => {
    setSelectedTrackId(trackId);
  }, []);

  const handleOpenTrackFx = useCallback((trackId: string) => {
    setSelectedTrackId(trackId);
    if (fxTargetRef.current === trackId) {
      setFxTarget(null);
    } else {
      setFxTarget(trackId);
      setFxFocusPulse((k) => k + 1);
    }
  }, []);

  const handleToggleTrackFxBypass = useCallback(
    (trackId: string) => {
      const tr = projectRef.current?.tracks.find((t) => t.id === trackId);
      if (!tr) return;
      void handleUpdateTrackFx(trackId, { bypass: !tr.fx.bypass });
    },
    [handleUpdateTrackFx]
  );

  const handleTrackRecordToggle = useCallback((trackId: string) => {
    void startOrStopRecordRef.current(trackId);
  }, []);

  const handleDeleteTrack = useCallback(
    async (trackId: string) => {
      try {
        const updated = await api.deleteTrack(trackId);
        setProject(updated);
        if (selectedTrackIdRef.current === trackId) {
          setSelectedTrackId(updated.tracks[0]?.id ?? null);
        }
        if (fxTargetRef.current === trackId) {
          setFxTarget(null);
        }
      } catch (e) {
        flashStatus(`Error eliminando pista: ${e}`);
      }
    },
    [flashStatus]
  );

  const handleDeleteTake = useCallback(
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

  const handleSeek = useCallback((secs: number) => {
    void api.seek(secs);
  }, []);

  const handleTogglePlay = useCallback(async () => {
    if (isRecordingSession) {
      await handleStartOrStopRecord();
      return;
    }
    if (isPlaying || isMetronomePreviewing) {
      await api.stop();
    } else {
      await api.play();
    }
  }, [isRecordingSession, isPlaying, isMetronomePreviewing, handleStartOrStopRecord]);

  const handleStepBars = useCallback(
    async (deltaBars: number) => {
      if (!project || isRecordingSession) return;
      const secPerBar =
        (60 / Math.max(20, project.bpm)) * Math.max(1, project.beatsPerBar);
      const next = Math.max(0, telemetry.playheadSecs + deltaBars * secPerBar);
      await api.seek(next);
    },
    [project, isRecordingSession, telemetry.playheadSecs]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Global UI scale shortcuts (Ctrl + +, Ctrl + -, Ctrl + 0)
      if (e.ctrlKey && !e.altKey) {
        if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          adjustUiScale(0.05);
          return;
        }
        if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          adjustUiScale(-0.05);
          return;
        }
        if (e.key === "0") {
          e.preventDefault();
          setUiScale(1.0);
          return;
        }
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (showCalibration || showExport) return;

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (isRecordingSession) {
          void handleDiscardRecord();
        } else if (showShortcuts) {
          setShowShortcuts(false);
        } else if (openPopover) {
          closePopovers();
        } else if (fxTarget !== null && fxPanelMode === "floating") {
          setFxTarget(null);
        }
        return;
      }
      if (showShortcuts) return;

      if (e.code === "Space") {
        e.preventDefault();
        void handleTogglePlay();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        void handleStartOrStopRecord();
      } else if (
        (e.key === "Enter" || e.key === "0" || e.key === "Home") &&
        !e.ctrlKey
      ) {
        if (!isRecordingSession) {
          e.preventDefault();
          void api.seek(0);
        }
      } else if (e.key === "ArrowLeft" || e.key === ",") {
        e.preventDefault();
        void handleStepBars(e.shiftKey ? -4 : -1);
      } else if (e.key === "ArrowRight" || e.key === ".") {
        e.preventDefault();
        void handleStepBars(e.shiftKey ? 4 : 1);
      } else if (e.key === "ArrowUp" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx = idx <= 0 ? 0 : idx - 1;
        setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (e.key === "ArrowDown" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx =
          idx < 0 ? 0 : Math.min(project.tracks.length - 1, idx + 1);
        setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && project) {
        const idx = Number(e.key) - 1;
        if (idx < project.tracks.length) {
          e.preventDefault();
          setSelectedTrackId(project.tracks[idx].id);
        }
      } else if ((e.key === "k" || e.key === "K") && !e.ctrlKey && project) {
        e.preventDefault();
        void handleUpdateProject({
          metronomeEnabled: !project.metronomeEnabled,
        });
      } else if ((e.key === "m" || e.key === "M") && !e.ctrlKey && project && selectedTrackId) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void handleTrackUpdate(tr.id, { muted: !tr.muted });
        }
      } else if (
        (e.key === "s" || e.key === "S") &&
        !e.ctrlKey &&
        project &&
        selectedTrackId
      ) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void handleTrackUpdate(tr.id, { solo: !tr.solo });
        }
      } else if ((e.key === "e" || e.key === "E") && !e.ctrlKey) {
        e.preventDefault();
        setFxTarget((cur) => (cur !== null ? null : lastFxTargetRef.current));
      } else if ((e.key === "b" || e.key === "B") && !e.ctrlKey && project) {
        e.preventDefault();
        void handleUpdateProject({ fxBypass: !project.fxBypass });
      } else if ((e.key === "n" || e.key === "N") && !e.ctrlKey) {
        e.preventDefault();
        void handleAddTrack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    showCalibration,
    showExport,
    showShortcuts,
    fxTarget,
    fxPanelMode,
    openPopover,
    isRecordingSession,
    project,
    selectedTrackId,
    closePopovers,
    adjustUiScale,
    handleTogglePlay,
    handleStartOrStopRecord,
    handleDiscardRecord,
    handleStepBars,
    handleUpdateProject,
    handleTrackUpdate,
    handleAddTrack,
  ]);

  const handleAudioConfigChange = async (next: AudioConfig) => {
    setAudioConfig(next);
    try {
      const confirmed = await api.setAudioConfig(next);
      setAudioConfig(confirmed);
    } catch (e) {
      flashStatus(`Error aplicando dispositivo de audio: ${e}`);
    }
  };

  const handleOpenProject = async () => {
    const chosen = await api.pickProjectDirectory("Abrir proyecto");
    if (typeof chosen === "string") {
      try {
        const ws = await api.openProject(chosen);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setSelectedTrackId(ws.project.tracks[0]?.id ?? null);
        setFxTarget(null);
        flashStatus(`Proyecto abierto: ${ws.project.name}`);
      } catch (e) {
        flashStatus(`Error abriendo proyecto: ${e}`);
      }
    }
  };

  const handleNewProject = async () => {
    const chosen = await api.pickProjectDirectory("Carpeta del nuevo proyecto");
    if (typeof chosen === "string") {
      const folderName =
        chosen.split(/[\\/]/).filter(Boolean).pop() ?? "Nuevo proyecto";
      try {
        const ws = await api.createProject(chosen, folderName);
        setProjectDir(ws.projectDir);
        setProject(ws.project);
        setSelectedTrackId(ws.project.tracks[0]?.id ?? null);
        setFxTarget(null);
        flashStatus(`Proyecto creado: ${ws.project.name}`);
      } catch (e) {
        flashStatus(`Error creando proyecto: ${e}`);
      }
    }
  };

  if (!project) {
    return (
      <div className="loading-screen">
        <span>Iniciando Arco...</span>
      </div>
    );
  }

  const meterPct = Math.min(
    100,
    Math.round(Math.pow(telemetry.inputPeak, 0.55) * 100)
  );
  const beatDots = Array.from({ length: project.beatsPerBar }, (_, i) => i + 1);
  const beatFlashActive =
    (isPlaying ||
      isMetronomePreviewing ||
      telemetry.mode === "countingIn" ||
      telemetry.mode === "recording") &&
    telemetry.beatFraction < 0.28;

  const activeInputName =
    devices.inputs.find((d) => d.id === audioConfig.inputDeviceId)?.name ??
    devices.inputs.find((d) => d.isDefault)?.name ??
    "Predeterminada";

  const globalFxOn = projectHasGlobalFx(project);
  const topFxClass = project.fxBypass
    ? "fx-off"
    : globalFxOn
    ? "fx-global-on"
    : "";

  const shellStyle = {
    "--header-width": `${headerWidth}px`,
    "--ui-scale": String(uiScale),
  } as React.CSSProperties;

  return (
    <div className="app-shell" style={shellStyle}>
      {/* Unified Top Control Bar */}
      <header className="control-bar">
        <div className="cb-left">
          <div className="cb-project-group">
            <input
              className="project-title-input"
              data-testid="project-name-input"
              value={project.name}
              onChange={(e) => handleUpdateProject({ name: e.target.value })}
              aria-label="Nombre del proyecto"
              title={projectDir}
            />
          </div>

          <div className="segmented-group">
            <button
              className="seg-btn"
              data-testid="btn-new-project"
              onClick={handleNewProject}
              disabled={isRecordingSession}
              aria-label="Nuevo proyecto"
              title="Nuevo proyecto"
            >
              <FolderPlus size={14} />
            </button>
            <button
              className="seg-btn"
              data-testid="btn-open-project"
              onClick={handleOpenProject}
              disabled={isRecordingSession}
              aria-label="Abrir proyecto"
              title="Abrir proyecto"
            >
              <FolderOpen size={14} />
            </button>
            <button
              className="seg-btn"
              data-testid="btn-export"
              onClick={() => {
                closePopovers();
                setShowExport(true);
              }}
              disabled={isRecordingSession}
              aria-label="Exportar mezcla WAV"
              title="Exportar mezcla WAV"
            >
              <Download size={14} />
            </button>
          </div>
        </div>

        {/* Center: Transport + Studio LCD + Metronome */}
        <div className="cb-center">
          <div className="segmented-group transport-group" role="group" aria-label="Transporte">
            <button
              className="seg-btn"
              data-testid="transport-rewind"
              onClick={() => api.seek(0)}
              disabled={isRecordingSession}
              aria-label="Volver al inicio"
              title="Volver al inicio (Enter / 0)"
            >
              <SkipBack size={15} />
            </button>
            <button
              className="seg-btn"
              data-testid="transport-stop"
              onClick={() => {
                if (isRecordingSession) {
                  void handleStartOrStopRecord();
                } else {
                  void api.stop();
                }
              }}
              aria-label="Parar"
              title="Parar"
            >
              <Square size={13} fill="currentColor" />
            </button>
            <button
              className={`seg-btn play-seg ${isPlaying ? "active" : ""}`}
              data-testid="transport-play"
              onClick={handleTogglePlay}
              aria-label="Reproducir"
              aria-pressed={isPlaying}
              title="Reproducir / Parar (Espacio)"
            >
              <Play size={14} fill="currentColor" />
            </button>
            <button
              className={`seg-btn rec-seg ${isRecordingSession ? "active" : ""}`}
              data-testid="transport-record"
              onClick={() => handleStartOrStopRecord()}
              disabled={Boolean(savingTake)}
              aria-label="Grabar"
              aria-pressed={isRecordingSession}
              title="Grabar (R)"
            >
              <Circle size={13} fill="currentColor" />
            </button>
          </div>

          <div
            className={`studio-lcd ${isRecordingSession ? "lcd-rec" : ""} ${
              isMetronomePreviewing ? "lcd-preview" : ""
            }`}
            data-testid="studio-lcd"
            onClick={() => {
              if (openPopover === "metronome") {
                closePopovers();
              } else {
                setOpenPopover("metronome");
              }
            }}
            title="Tempo, compás y metrónomo"
          >
            <div className="lcd-col lcd-primary">
              <div className="lcd-val-bar" data-testid="lcd-bar-beat">
                <span>
                  {telemetry.bar < 0
                    ? `-${Math.abs(telemetry.bar)}`
                    : String(telemetry.bar).padStart(2, "0")}
                </span>
                <span className="lcd-dot">.</span>
                <span className="lcd-beat">{telemetry.beat}</span>
              </div>
              <div className="lcd-sub" data-testid="lcd-time">
                {formatTime(telemetry.playheadSecs)}
              </div>
            </div>

            <div className="lcd-divider" />

            <div
              className="lcd-col lcd-meta lcd-bpm-wheel"
              ref={lcdBpmRef}
              title="Tempo (usa la rueda del ratón para subir/bajar BPM)"
            >
              <div className="lcd-val-small" data-testid="lcd-bpm">
                {Math.round(project.bpm)}
              </div>
              <div className="lcd-sub">BPM</div>
            </div>

            <div className="lcd-divider" />

            <div className="lcd-col lcd-meta">
              <div className="lcd-val-small">
                {project.beatsPerBar}/{project.beatUnit}
              </div>
              <div className="lcd-sub">COMPÁS</div>
            </div>

            <div className="lcd-beat-strip">
              {beatDots.map((b) => {
                const lit = beatFlashActive && telemetry.beat === b;
                return (
                  <span
                    key={b}
                    className={`lcd-led ${b === 1 ? "first" : ""} ${lit ? "lit" : ""}`}
                  />
                );
              })}
            </div>
          </div>

          {/* Metronome Split Control */}
          <div className="popover-anchor" ref={metroAnchorRef}>
            <div className="segmented-group">
              <button
                className={`seg-btn metro-seg ${
                  project.metronomeEnabled || isMetronomePreviewing ? "active" : ""
                }`}
                data-testid="metronome-toggle"
                onClick={() =>
                  handleUpdateProject({
                    metronomeEnabled: !project.metronomeEnabled,
                  })
                }
                aria-label="Metrónomo"
                aria-pressed={project.metronomeEnabled}
                title="Metrónomo (K)"
              >
                <MetronomeIcon size={15} />
              </button>
              <button
                className={`seg-btn metro-caret ${
                  openPopover === "metronome" ? "open" : ""
                }`}
                data-testid="metronome-menu-btn"
                onClick={() => {
                  if (openPopover === "metronome") {
                    closePopovers();
                  } else {
                    setOpenPopover("metronome");
                  }
                }}
                aria-label="Ajustes de metrónomo y tempo"
                aria-expanded={openPopover === "metronome"}
                title="Ajustes de metrónomo y tempo"
              >
                <ChevronDown size={13} />
              </button>
            </div>

            {openPopover === "metronome" && (
              <div className="popover-panel metro-popover" data-testid="metronome-popover">
                <div className="popover-title-row">
                  <span>Metrónomo</span>
                  <button
                    className={`preview-click-btn ${
                      isMetronomePreviewing ? "active" : ""
                    }`}
                    disabled={isRecordingSession}
                    onClick={() => {
                      if (isMetronomePreviewing) {
                        void api.metronomePreviewStop();
                      } else {
                        void api.metronomePreviewStart();
                      }
                    }}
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
                        handleUpdateProject({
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
                          handleUpdateProject({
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
                        onClick={handleTapTempo}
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
                        onChange={(bpm) => handleUpdateProject({ bpm })}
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
                        handleUpdateProject({ beatsPerBar: bpb, beatUnit: bu });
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
                        handleUpdateProject({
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
                        handleUpdateProject({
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
            )}
          </div>
        </div>

        {/* Right: Global FX Toggle (ALWAYS says "FX", color-coded) + Mic VU & Audio + Shortcuts */}
        <div className="cb-right">
          <button
            className={`fx-trigger-btn ${topFxClass} ${
              fxTarget === "global" ? "open" : ""
            }`}
            data-testid="global-fx-btn"
            aria-label="FX globales"
            aria-pressed={fxTarget === "global"}
            onClick={() => {
              if (fxTarget === "global") {
                setFxTarget(null);
              } else {
                setFxTarget("global");
                setFxFocusPulse((k) => k + 1);
              }
            }}
            title={
              project.fxBypass
                ? "FX globales desactivados · Clic para abrir (E)"
                : globalFxOn
                ? "FX globales activos · Clic para abrir (E)"
                : "FX globales (E)"
            }
          >
            {processingDenoise ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Sparkles size={13} />
            )}
            <span>FX</span>
          </button>

          <div className="popover-anchor" ref={audioAnchorRef}>
            <div className="audio-pill">
              <div
                className="mini-vu"
                onClick={() => api.resetInputClip()}
                title={`Entrada: ${activeInputName}`}
              >
                <Mic size={12} className="mini-vu-icon" />
                <div className="mini-vu-bar">
                  <div
                    className={`mini-vu-fill ${
                      meterPct > 90 ? "hot" : meterPct > 72 ? "warm" : ""
                    }`}
                    style={{ width: `${meterPct}%` }}
                  />
                </div>
                <span
                  className={`mini-clip-dot ${telemetry.inputClip ? "lit" : ""}`}
                />
              </div>

              <button
                className={`audio-config-btn ${
                  openPopover === "audio" ? "open" : ""
                }`}
                data-testid="audio-config-btn"
                aria-label="Ajustes de audio"
                aria-expanded={openPopover === "audio"}
                onClick={() => {
                  if (openPopover === "audio") {
                    setOpenPopover(null);
                  } else {
                    closePopovers();
                    setOpenPopover("audio");
                  }
                }}
                title="Ajustes de audio"
              >
                <SlidersHorizontal size={13} />
                <span>Audio</span>
              </button>
            </div>

            {openPopover === "audio" && (
              <div className="popover-panel audio-popover" data-testid="audio-popover">
                <div className="popover-title-row">
                  <span>Audio</span>
                  <button
                    className="icon-btn"
                    onClick={refreshDevices}
                    title="Actualizar dispositivos"
                  >
                    <RefreshCw size={13} />
                  </button>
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
                        handleAudioConfigChange({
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
                        handleAudioConfigChange({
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

                  <div className="popover-row">
                    <span>Captura RAW</span>
                    <button
                      className={`switch-pill ${audioConfig.rawInputMode ? "on" : ""}`}
                      disabled={isRecordingSession}
                      onClick={() =>
                        handleAudioConfigChange({
                          ...audioConfig,
                          rawInputMode: !audioConfig.rawInputMode,
                        })
                      }
                    >
                      {audioConfig.rawInputMode ? "ON" : "OFF"}
                    </button>
                  </div>
                  <div className="popover-hint">
                    Omite el procesado automático de micrófono del sistema.
                  </div>

                  <label className="popover-stack">
                    <span className="popover-label">
                      <Headphones size={12} /> Salida
                    </span>
                    <select
                      className="popover-select full"
                      value={audioConfig.outputDeviceId ?? ""}
                      onChange={(e) =>
                        handleAudioConfigChange({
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
                        value={project.latencyCompensationMs}
                        min={0}
                        max={250}
                        step={1}
                        shiftStep={5}
                        decimals={1}
                        ariaLabel="Compensación de latencia en milisegundos"
                        onChange={(latencyCompensationMs) =>
                          handleUpdateProject({ latencyCompensationMs })
                        }
                      />
                      <span className="unit-ms">ms</span>
                    </div>
                  </div>
                  <button
                    className="btn-calibrate-full"
                    disabled={isRecordingSession}
                    onClick={() => {
                      setOpenPopover(null);
                      setShowCalibration(true);
                    }}
                  >
                    <Activity size={14} />
                    <span>Calibrar latencia...</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            className="seg-btn standalone-btn"
            data-testid="shortcuts-btn"
            aria-label="Atajos de teclado"
            onClick={() => setShowShortcuts(true)}
            title="Atajos de teclado (?)"
          >
            <Keyboard size={14} />
          </button>
        </div>
      </header>

      {/* Main Workspace Body: Zoomable/Scrollable Arrangement + Docked or Floating FX Window */}
      <div className="workspace-body">
        <div className="workspace-stage">
          {/* Full-height draggable column splitter between Track Headers and Waveforms */}
          <div
            className="header-col-resizer"
            style={{ left: headerWidth - 2 }}
            onPointerDown={handleHeaderResizeStart}
            title="Arrastra para ajustar el ancho de las cabeceras de pista"
          />

          {/* Single Scroll Container: Sticky Top Ruler + Sticky Left Headers + Synchronized Horizontal Zoom */}
          <div className="arrangement-scroll" ref={arrangementScrollRef}>
            <div
              className="arrangement-content"
              style={{ width: headerWidth + laneWidthPx }}
            >
              <div className="timeline-header-row">
                <div className="tracks-sidebar-head">
                  <span className="sidebar-count" data-testid="track-count">
                    {project.tracks.length}{" "}
                    {project.tracks.length === 1 ? "pista" : "pistas"}
                  </span>
                  {timelineZoom > 1.02 && (
                    <button
                      className="zoom-reset-chip"
                      onClick={() => setTimelineZoom(1)}
                      title="Ajustar toda la línea de tiempo a la ventana"
                    >
                      {Math.round(timelineZoom * 100)}%
                    </button>
                  )}
                </div>
                <div
                  className="timeline-ruler-wrap"
                  style={{ width: laneWidthPx, minWidth: laneWidthPx }}
                >
                  <TimelineRuler
                    visibleDuration={visibleDuration}
                    playheadSecs={telemetry.playheadSecs}
                    bpm={project.bpm}
                    beatsPerBar={project.beatsPerBar}
                    isRecording={isRecordingSession}
                    onSeek={handleSeek}
                  />
                </div>
              </div>

              <main className="arrangement-area">
                {project.tracks.map((track, idx) => {
                  const isRecordingThis =
                    isRecordingSession && telemetry.recordingTrackId === track.id;
                  const isSavingThis = savingTake?.trackId === track.id;
                  return (
                    <TrackRow
                      key={track.id}
                      track={track}
                      project={project}
                      index={idx}
                      accentColor={TRACK_COLORS[idx % TRACK_COLORS.length]}
                      selected={selectedTrackId === track.id}
                      isEditingFx={fxTarget === track.id}
                      isRecordingThis={isRecordingThis}
                      isSavingThis={isSavingThis}
                      anyRecording={isRecordingSession || Boolean(savingTake)}
                      playheadSecs={telemetry.playheadSecs}
                      visibleDuration={visibleDuration}
                      laneWidthPx={laneWidthPx}
                      trackHeightPx={trackHeight}
                      recordingDurationSecs={
                        isSavingThis
                          ? savingTake.durationSecs
                          : isRecordingThis
                          ? telemetry.recordingDurationSecs
                          : 0
                      }
                      recordingPeaks={
                        isSavingThis
                          ? savingTake.peaks
                          : isRecordingThis
                          ? telemetry.recordingPeaks
                          : NO_PEAKS
                      }
                      bpm={project.bpm}
                      beatsPerBar={project.beatsPerBar}
                      onSelect={handleSelectTrack}
                      onOpenTrackFx={handleOpenTrackFx}
                      onToggleTrackFxBypass={handleToggleTrackFxBypass}
                      onRecordToggle={handleTrackRecordToggle}
                      onUpdate={handleTrackUpdate}
                      onDeleteTrack={handleDeleteTrack}
                      onDeleteTake={handleDeleteTake}
                      onSeek={handleSeek}
                    />
                  );
                })}

                {/* Natural docked Add Track row right below the tracks */}
                <div className="add-track-row">
                  <button
                    className="add-track-dock-btn"
                    data-testid="add-track-btn"
                    onClick={handleAddTrack}
                    disabled={isRecordingSession}
                    title="Añadir pista (N)"
                  >
                    <Plus size={14} />
                    <span>Añadir pista</span>
                  </button>
                  <div
                    className="add-track-spacer"
                    style={{ width: laneWidthPx, minWidth: laneWidthPx }}
                  />
                </div>
              </main>
            </div>
          </div>

          {/* Non-shifting Floating Recording HUD */}
          {isRecordingSession && (
            <div
              className={`rec-hud mode-${telemetry.mode}`}
              data-testid="rec-hud"
              role="status"
              aria-live="polite"
            >
              <div className="rec-hud-status">
                {telemetry.mode === "preDelay" && (
                  <>
                    <span className="rec-hud-tag">PREPÁRATE</span>
                    <span className="rec-hud-val">
                      {Math.ceil(telemetry.preDelayRemainingMs / 1000)} s
                    </span>
                  </>
                )}
                {telemetry.mode === "countingIn" && (
                  <>
                    <span className="rec-hud-tag">CUENTA ATRÁS</span>
                    <span className="rec-hud-val">
                      {telemetry.beat} / {project.beatsPerBar}
                    </span>
                  </>
                )}
                {telemetry.mode === "recording" && (
                  <>
                    <span className="rec-hud-dot" />
                    <span className="rec-hud-tag">GRABANDO</span>
                    <span className="rec-hud-val">
                      {telemetry.bar}.{telemetry.beat} ·{" "}
                      {formatTime(telemetry.recordingDurationSecs)}
                    </span>
                  </>
                )}
              </div>

              <div className="rec-hud-actions">
                <button
                  className="btn-save-take"
                  data-testid="rec-hud-save"
                  onClick={() => handleStartOrStopRecord()}
                >
                  <Square size={11} fill="currentColor" />
                  <span>Guardar</span>
                </button>
                <button
                  className="btn-discard-take"
                  data-testid="rec-hud-discard"
                  onClick={handleDiscardRecord}
                >
                  <Trash2 size={12} />
                  <span>Descartar</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {fxTarget !== null && (() => {
          const isGlobal = fxTarget === "global";
          const targetIdx = isGlobal
            ? -1
            : project.tracks.findIndex((t) => t.id === fxTarget);
          const targetTrack = targetIdx >= 0 ? project.tracks[targetIdx] : null;
          const targetColor =
            targetIdx >= 0
              ? TRACK_COLORS[targetIdx % TRACK_COLORS.length]
              : TRACK_COLORS[0];

          return (
            <FxInspector
              project={project}
              targetTrack={targetTrack}
              targetTrackColor={targetColor}
              mode={fxPanelMode}
              onModeChange={setFxPanelMode}
              dockWidth={fxDockWidth}
              onDockWidthChange={setFxDockWidth}
              floatRect={fxFloatRect}
              onFloatRectChange={setFxFloatRect}
              uiScale={uiScale}
              focusPulseKey={fxFocusPulse}
              telemetry={telemetry}
              isRecordingSession={isRecordingSession}
              processingDenoise={processingDenoise}
              onUpdateProject={handleUpdateProject}
              onDenoiseStrengthChange={handleDenoiseStrengthChange}
              onUpdateTrackFx={handleUpdateTrackFx}
              onCaptureNoiseProfile={handleCaptureNoiseProfile}
              onCancelNoiseCapture={handleCancelNoiseCapture}
              onClearNoiseProfile={handleClearNoiseProfile}
              onClose={() => setFxTarget(null)}
            />
          );
        })()}
      </div>

      {/* Bottom Status Bar with Compact Studio Zoom & Scale Strip */}
      <footer className="statusbar" data-testid="status-bar">
        <div className="status-left" title={projectDir}>
          {statusMessage ? (
            <span className="status-toast">{statusMessage}</span>
          ) : (
            <span className="status-path">{projectDir}</span>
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
              onClick={() => adjustTimelineZoom(1 / 1.35)}
              disabled={timelineZoom <= 1.01}
              title="Alejar pistas"
            >
              <ZoomOut size={12} />
            </button>
            <button
              className="view-readout-btn"
              onClick={() => setTimelineZoom(1)}
              title="Ajustar todo a la pantalla (100%)"
            >
              {Math.round(timelineZoom * 100)}%
            </button>
            <button
              className="view-mini-btn"
              onClick={() => adjustTimelineZoom(1.35)}
              disabled={timelineZoom >= 11.9}
              title="Acercar pistas"
            >
              <ZoomIn size={12} />
            </button>
          </div>

          <span className="view-sep" />

          {/* Vertical Track Height */}
          <div className="view-control-group" title="Altura de pistas">
            <button
              className="view-mini-btn"
              onClick={() => setTrackHeight((h) => Math.max(72, h - 12))}
              disabled={trackHeight <= 72}
              title="Pistas más compactas"
            >
              <Minus size={11} />
            </button>
            <button
              className="view-readout-btn icon-readout"
              onClick={() => setTrackHeight(98)}
              title="Restablecer altura de pistas"
            >
              <MoveVertical size={11} />
            </button>
            <button
              className="view-mini-btn"
              onClick={() => setTrackHeight((h) => Math.min(156, h + 12))}
              disabled={trackHeight >= 156}
              title="Pistas más altas"
            >
              <Plus size={11} />
            </button>
          </div>

          <span className="view-sep" />

          {/* Global UI Scale */}
          <div
            className="view-control-group"
            title="Tamaño de la interfaz (Ctrl + / Ctrl − / Ctrl 0)"
          >
            <span className="view-tag">UI</span>
            <button
              className="view-mini-btn"
              onClick={() => adjustUiScale(-0.05)}
              disabled={uiScale <= 0.86}
              title="Reducir interfaz (Ctrl −)"
            >
              <Minus size={11} />
            </button>
            <button
              className="view-readout-btn"
              onClick={() => setUiScale(1)}
              title="Restablecer tamaño (Ctrl 0)"
            >
              {Math.round(uiScale * 100)}%
            </button>
            <button
              className="view-mini-btn"
              onClick={() => adjustUiScale(0.05)}
              disabled={uiScale >= 1.24}
              title="Aumentar interfaz (Ctrl +)"
            >
              <Plus size={11} />
            </button>
          </div>

          <span className="view-sep" />

          <button className="shortcuts-link" onClick={() => setShowShortcuts(true)}>
            <kbd>?</kbd> Atajos
          </button>
        </div>
      </footer>

      {showCalibration && (
        <CalibrationModal
          currentLatencyMs={project.latencyCompensationMs}
          onApply={(ms) => handleUpdateProject({ latencyCompensationMs: ms })}
          onClose={() => setShowCalibration(false)}
        />
      )}

      {showExport && (
        <ExportModal project={project} onClose={() => setShowExport(false)} />
      )}

      {showShortcuts && (
        <ShortcutsModal onClose={() => setShowShortcuts(false)} />
      )}
    </div>
  );
}
