import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Video, X } from "lucide-react";
import { createPortal } from "react-dom";
import type { Take } from "../types";
import { formatTime } from "../utils/format";

interface TakeVideoPreviewModalProps {
  trackName: string;
  take: Take;
  videoUrl: string | null;
  onClose: () => void;
}

export function TakeVideoPreviewModal({ trackName, take, videoUrl, onClose }: TakeVideoPreviewModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [media, setMedia] = useState<{ duration: number; width: number; height: number }>();
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return;
    video.src = videoUrl;
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [videoUrl]);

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
              }}
              onError={() => setFailed(true)}
            />
          ) : (
            <div className="take-video-placeholder">
              <Video size={30} aria-hidden="true" />
              <span>Vista previa simulada</span>
            </div>
          )}
          {failed && <p className="muted-text" role="status">No se pudo reproducir el vídeo.</p>}
          <p className="muted-text">
            {formatTime(duration)}{width && height ? ` · ${width}×${height}` : ""} · Sin audio
          </p>
        </div>
      </div>
    </dialog>,
    document.body
  );
}
