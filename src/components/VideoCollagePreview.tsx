import React, { useMemo } from "react";
import { Video } from "lucide-react";
import type { VideoAspectRatio, VideoLayoutPreset } from "../types";
import { computeVideoLayout } from "../utils/videoLayout";

export interface PreviewVideoTrack {
  id: string;
  name: string;
  color: string;
  mirrored: boolean;
}

interface VideoCollagePreviewProps {
  tracks: PreviewVideoTrack[];
  aspectRatio: VideoAspectRatio;
  layout: VideoLayoutPreset;
  borderWidth: number;
  borderColor: string;
  showLabels: boolean;
}

export const VideoCollagePreview: React.FC<VideoCollagePreviewProps> = React.memo(
  ({ tracks, aspectRatio, layout, borderWidth, borderColor, showLabels }) => {
    const { canvas, cells } = useMemo(
      () => computeVideoLayout(tracks.length, aspectRatio, layout, borderWidth),
      [tracks.length, aspectRatio, layout, borderWidth]
    );

    const isPortrait = canvas.height > canvas.width;
    const isSquare = canvas.height === canvas.width;

    return (
      <div className="collage-preview-stage">
        <div
          className={`collage-preview-frame ${
            isPortrait ? "portrait" : isSquare ? "square" : "landscape"
          }`}
          data-testid="video-collage-preview"
          data-aspect-ratio={aspectRatio}
          style={{
            aspectRatio: `${canvas.width} / ${canvas.height}`,
            backgroundColor: borderColor,
          }}
        >
          {tracks.length === 0 ? (
            <div className="collage-preview-empty">
              <Video size={20} />
              <span>Sin pistas activas con vídeo</span>
            </div>
          ) : (
            cells.map((cell, idx) => {
              const tr = tracks[idx];
              if (!tr) return null;
              return (
                <div
                  key={tr.id}
                  className="collage-preview-cell"
                  data-testid="collage-preview-cell"
                  data-track-id={tr.id}
                  style={{
                    left: `${(cell.x / canvas.width) * 100}%`,
                    top: `${(cell.y / canvas.height) * 100}%`,
                    width: `${(cell.width / canvas.width) * 100}%`,
                    height: `${(cell.height / canvas.height) * 100}%`,
                    background: `linear-gradient(155deg, ${tr.color}38 0%, #15171d 100%)`,
                  }}
                >
                  <span className="collage-cell-index" style={{ borderColor: `${tr.color}99` }}>
                    {idx + 1}
                  </span>
                  <span className="collage-cell-hint">{tr.name}</span>
                  {showLabels && (
                    <span
                      className="collage-cell-burned-label"
                      data-testid="collage-burned-label"
                    >
                      {tr.name}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="collage-preview-dims">
          {canvas.width} × {canvas.height} px · 30 fps · H.264 + AAC
        </div>
      </div>
    );
  }
);
