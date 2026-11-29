import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw, Video, X } from "lucide-react";
import { createPortal } from "react-dom";
import type { Take } from "../types";
import { formatTime } from "../utils/format";
import { NumberStepper } from "./NumberStepper";

interface TakeVideoPreviewModalProps {
  trackName: string;
  take: Take;
  latencyCompensationMs?: number;
  videoUrl: string | null;
  audioUrl?: string | null;
  hasMultipleVideoTakes?: boolean;
  onChangeSyncOffset?: (offsetMs: number, applyToAll?: boolean) => void;
  onClose: () => void;
}

export function TakeVideoPreviewModal({
  trackName,
  take,
  latencyCompensationMs = 0,
  videoUrl,
  audioUrl = null,
  hasMultipleVideoTakes = false,
  onChangeSyncOffset,
  onClose,
}: TakeVideoPreviewModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const initializedStartRef = useRef(false);
  const [media, setMedia] = useState<{ duration: number; width: number; height: number }>();
  const [failed, setFailed] = useState(false);

  const syncOffsetMs = Math.round(take.videoSyncOffsetMs ?? 0);
  // Matches Rust `compute_video_alignment` relative to the take's aligned WAV (`t = 0`):
  // `+` syncOffsetMs delays video, `-` advances video.
  const videoLeadSecs =
    ((take.videoStartOffsetMs ?? 0) + latencyCompensationMs - syncOffsetMs) / 1000;
  const videoLeadSecsRef = useRef(videoLeadSecs);
  videoLeadSecsRef.current = videoLeadSecs;

  const syncAudioToVideo = useCallback((forceSeek: boolean) => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio || !audioUrl) return;

    const targetAudio = video.currentTime - videoLeadSecsRef.current;
    if (audio.playbackRate !== video.playbackRate) {
      audio.playbackRate = video.playbackRate;
    }

    if (targetAudio < 0) {
      if (!audio.paused) audio.pause();
      if (audio.currentTime > 0.01) audio.currentTime = 0;
      return;
    }

    if (Number.isFinite(audio.duration) && targetAudio >= audio.duration) {
      if (!audio.paused) audio.pause();
      return;
    }

    if (forceSeek || Math.abs(audio.currentTime - targetAudio) > 0.045) {
      audio.currentTime = targetAudio;
    }

    if (video.paused || video.ended) {
      if (!audio.paused) audio.pause();
    } else if (audio.paused) {
      void audio.play().catch(() => {});
    }
  }, [audioUrl]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    initializedStartRef.current = false;
    if (!video || !videoUrl) return;
    video.src = videoUrl;
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [videoUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audioUrl) return;
    audio.src = audioUrl;
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [audioUrl]);

  useEffect(() => {
    syncAudioToVideo(true);
  }, [syncOffsetMs, syncAudioToVideo]);

  const duration = media && Number.isFinite(media.duration) ? media.duration : take.durationSecs;
  const width = media?.width || take.videoWidth;
  const height = media?.height || take.videoHeight;

  return createPortal(
    <dialog
      className="modal-backdrop take-video-dialog"
      ref={dialogRef}
      aria-labelledby={titleId}
      data-testid="take-video-preview-modal"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card take-video-card">
        <div className="modal-header">
          <h2 className="modal-title" id={titleId}>{trackName} · {take.name}</h2>
          <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          {videoUrl ? (
            <video
              ref={videoRef}
              className={take.videoMirrored ? "take-video-mirrored" : undefined}
              aria-label={`Vídeo de ${trackName}`}
              controls
              autoPlay
              playsInline
              muted
              onLoadedMetadata={({ currentTarget: video }) => {
                setMedia({ duration: video.duration, width: video.videoWidth, height: video.videoHeight });
                if (!initializedStartRef.current && videoLeadSecsRef.current > 0) {
                  initializedStartRef.current = true;
                  const startAt = Number.isFinite(video.duration)
                    ? Math.min(video.duration, videoLeadSecsRef.current)
                    : videoLeadSecsRef.current;
                  video.currentTime = startAt;
                }
                syncAudioToVideo(true);
              }}
              onPlay={() => syncAudioToVideo(true)}
              onPause={() => audioRef.current?.pause()}
              onWaiting={() => audioRef.current?.pause()}
              onEnded={() => audioRef.current?.pause()}
              onSeeked={() => syncAudioToVideo(true)}
              onRateChange={() => syncAudioToVideo(true)}
              onTimeUpdate={() => syncAudioToVideo(false)}
              onError={() => setFailed(true)}
            />
          ) : (
            <div className="take-video-placeholder">
              <Video size={30} aria-hidden="true" />
              <span>Vista previa simulada</span>
            </div>
          )}
          {audioUrl && (
            <audio
              ref={audioRef}
              preload="auto"
              onLoadedData={() => syncAudioToVideo(true)}
            />
          )}
          {failed && <p className="muted-text" role="status">No se pudo reproducir el vídeo.</p>}

          {onChangeSyncOffset && (
            <div className="take-video-sync-bar" data-testid="take-video-sync-bar">
              <div className="take-video-sync-label">
                <span>Sincronía vídeo</span>
                <span className="popover-hint">+ atrasa · − adelanta</span>
              </div>
              <div className="take-video-sync-controls">
                <div className="latency-inline">
                  <NumberStepper
                    value={syncOffsetMs}
                    min={-2000}
                    max={2000}
                    step={10}
                    shiftStep={50}
                    ariaLabel="Desfase de vídeo en milisegundos"
                    minusTitle="Adelantar vídeo 10 ms (Shift: 50 ms)"
                    plusTitle="Atrasar vídeo 10 ms (Shift: 50 ms)"
                    onChange={(nextMs) => onChangeSyncOffset(nextMs, false)}
                  />
                  <span className="unit-ms">ms</span>
                </div>
                {syncOffsetMs !== 0 && (
                  <button
                    type="button"
                    className="icon-btn"
                    data-testid="take-video-sync-reset"
                    aria-label="Restablecer sincronía de vídeo"
                    title="Restablecer a 0 ms"
                    onClick={() => onChangeSyncOffset(0, false)}
                  >
                    <RotateCcw size={13} />
                  </button>
                )}
                {hasMultipleVideoTakes && (
                  <button
                    type="button"
                    className="btn-secondary take-video-apply-all"
                    data-testid="take-video-sync-apply-all"
                    onClick={() => onChangeSyncOffset(syncOffsetMs, true)}
                  >
                    Aplicar a todas
                  </button>
                )}
              </div>
            </div>
          )}

          <p className="muted-text">
            {formatTime(duration)}{width && height ? ` · ${width}×${height}` : ""}{audioUrl ? "" : " · Sin audio"}
          </p>
        </div>
      </div>
    </dialog>,
    document.body
  );
}
