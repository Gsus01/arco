import { useEffect, useRef } from "react";
import type { ProjectSettingsPatch, TrackPatch } from "../api";
import type { FxPanelMode } from "../components/fx/fxHelpers";
import type { OpenPopover } from "../components/TopBar";
import type { Project } from "../types";

export interface KeyboardShortcutsConfig {
  showProjects: boolean;
  onCloseProjects: () => void;
  showCalibration: boolean;
  showExport: boolean;
  showTakeVideoPreview: boolean;
  showShortcuts: boolean;
  setShowShortcuts: React.Dispatch<React.SetStateAction<boolean>>;
  fxTarget: "global" | string | null;
  setFxTarget: React.Dispatch<React.SetStateAction<"global" | string | null>>;
  lastFxTargetRef: React.RefObject<"global" | string>;
  fxPanelMode: FxPanelMode;
  openPopover: OpenPopover;
  closePopovers: () => void;
  isRecordingSession: boolean;
  project: Project | null;
  selectedTrackId: string | null;
  setSelectedTrackId: (id: string | null) => void;
  adjustUiScale: (delta: number) => void;
  setUiScale: (scale: number) => void;
  onTogglePlay: () => Promise<void>;
  onStartOrStopRecord: () => Promise<void>;
  onDiscardRecord: () => void;
  onSeekZero: () => void;
  onStepBars: (deltaBars: number) => Promise<void>;
  onUpdateProject: (patch: ProjectSettingsPatch) => Promise<void>;
  onUpdateTrack: (trackId: string, patch: TrackPatch) => Promise<void>;
  onAddTrack: () => Promise<void>;
}

/**
 * Registers the single global DAW keyboard listener once, reading latest state
 * through a ref so 30 fps telemetry ticks never churn window listeners.
 */
export function useKeyboardShortcuts(config: KeyboardShortcutsConfig) {
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const c = configRef.current;
      if (e.defaultPrevented || e.isComposing || c.showTakeVideoPreview) return;
      if (c.showProjects) {
        if (e.key === "Escape") c.onCloseProjects();
        return;
      }

      // Global UI scale shortcuts (Ctrl + +, Ctrl + -, Ctrl + 0)
      if (e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          c.adjustUiScale(0.05);
          return;
        }
        if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          c.adjustUiScale(-0.05);
          return;
        }
        if (e.key === "0") {
          e.preventDefault();
          c.setUiScale(1.0);
          return;
        }
      }

      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, summary, [contenteditable=true], [role=slider]")) return;
      if (e.repeat && !e.key.startsWith("Arrow")) {
        e.preventDefault();
        return;
      }
      if (c.showCalibration || c.showExport) return;
      if (e.key === "Enter" && target?.closest?.("button")) return;

      if (e.key === "?") {
        e.preventDefault();
        c.setShowShortcuts((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (c.showShortcuts) {
          c.setShowShortcuts(false);
        } else if (c.openPopover) {
          c.closePopovers();
        } else if (c.fxTarget !== null && c.fxPanelMode !== "docked") {
          c.setFxTarget(null);
        } else if (c.isRecordingSession) {
          c.onDiscardRecord();
        }
        return;
      }
      if (c.showShortcuts) return;

      const { project, selectedTrackId } = c;

      if (e.code === "Space") {
        e.preventDefault();
        void c.onTogglePlay();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        void c.onStartOrStopRecord();
      } else if (e.key === "Enter" || e.key === "0" || e.key === "Home") {
        if (!c.isRecordingSession) {
          e.preventDefault();
          c.onSeekZero();
        }
      } else if (e.key === "ArrowLeft" || e.key === ",") {
        e.preventDefault();
        void c.onStepBars(e.shiftKey ? -4 : -1);
      } else if (e.key === "ArrowRight" || e.key === ".") {
        e.preventDefault();
        void c.onStepBars(e.shiftKey ? 4 : 1);
      } else if (e.key === "ArrowUp" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx = idx <= 0 ? 0 : idx - 1;
        c.setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (e.key === "ArrowDown" && project && project.tracks.length > 0) {
        e.preventDefault();
        const idx = project.tracks.findIndex((t) => t.id === selectedTrackId);
        const nextIdx =
          idx < 0 ? 0 : Math.min(project.tracks.length - 1, idx + 1);
        c.setSelectedTrackId(project.tracks[nextIdx].id);
      } else if (/^[1-9]$/.test(e.key) && project) {
        const idx = Number(e.key) - 1;
        if (idx < project.tracks.length) {
          e.preventDefault();
          c.setSelectedTrackId(project.tracks[idx].id);
        }
      } else if ((e.key === "k" || e.key === "K") && project) {
        e.preventDefault();
        void c.onUpdateProject({
          metronomeEnabled: !project.metronomeEnabled,
        });
      } else if (
        (e.key === "m" || e.key === "M") &&
        project &&
        selectedTrackId
      ) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void c.onUpdateTrack(tr.id, { muted: !tr.muted });
        }
      } else if (
        (e.key === "s" || e.key === "S") &&
        project &&
        selectedTrackId
      ) {
        const tr = project.tracks.find((t) => t.id === selectedTrackId);
        if (tr) {
          e.preventDefault();
          void c.onUpdateTrack(tr.id, { solo: !tr.solo });
        }
      } else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        c.setFxTarget((cur) => (cur !== null ? null : c.lastFxTargetRef.current));
      } else if ((e.key === "b" || e.key === "B") && project) {
        e.preventDefault();
        void c.onUpdateProject({ fxBypass: !project.fxBypass });
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        void c.onAddTrack();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
