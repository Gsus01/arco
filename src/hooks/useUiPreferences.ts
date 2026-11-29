import { useCallback, useEffect, useState } from "react";
import type { FxFloatRect, FxPanelMode } from "../components/fx/fxHelpers";
import { getInitialScenarioFxUi } from "../mockBackend";
import { platformCapabilities } from "../platform/capabilities";
import {
  readJsonPref,
  readNumberPref,
  readStringPref,
  writePref,
} from "../platform/storage";
import { VIDEO_ASPECT_RATIOS } from "../utils/videoLayout";

const FX_MODES = ["floating", "docked", "sheet"] as const;
const VIDEO_LAYOUT_PRESETS = [
  "auto", "single", "grid", "verticalStack", "horizontalSplit", "featuredTop",
] as const;

export type CollagePreferences = ReturnType<typeof useUiPreferences>["collage"];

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
  const parsed = readJsonPref<FxFloatRect>("arco.fxFloatRect");
  if (
    parsed &&
    typeof parsed.x === "number" &&
    typeof parsed.y === "number" &&
    typeof parsed.width === "number" &&
    typeof parsed.height === "number"
  ) {
    return {
      x: parsed.x,
      y: parsed.y,
      width: Math.max(308, Math.min(760, parsed.width)),
      height: Math.max(340, Math.min(860, parsed.height)),
    };
  }
  return defaultFloatRect(scale);
}

export function useUiPreferences() {
  const [fxPanelMode, setFxPanelMode] = useState<FxPanelMode>(
    () =>
      getInitialScenarioFxUi().mode ??
      readStringPref("arco.fxMode", FX_MODES, platformCapabilities.defaultFxMode)
  );
  const [fxDockWidth, setFxDockWidth] = useState<number>(() =>
    readNumberPref("arco.fxDockWidth", 336, 280, 560)
  );
  // Mobile has no Ctrl +/− zoom: the layout adapts with breakpoints instead.
  const [uiScale, setUiScale] = useState<number>(() =>
    platformCapabilities.canScaleUi ? readNumberPref("arco.uiScale", 1.0, 0.85, 1.25) : 1
  );
  const [fxFloatRect, setFxFloatRect] = useState<FxFloatRect>(() =>
    readFloatRectPref(readNumberPref("arco.uiScale", 1.0, 0.85, 1.25))
  );
  const [headerWidth, setHeaderWidth] = useState<number>(() =>
    readNumberPref("arco.headerWidth", 284, 232, 380)
  );
  const [trackHeight, setTrackHeight] = useState<number>(() =>
    readNumberPref("arco.trackHeight", 98, 72, 156)
  );
  const [aspectRatio, setAspectRatio] = useState(() =>
    readStringPref("arco.collage.aspectRatio", VIDEO_ASPECT_RATIOS, "9:16")
  );
  const [layoutPreset, setLayoutPreset] = useState(() =>
    readStringPref("arco.collage.layoutPreset", VIDEO_LAYOUT_PRESETS, "auto")
  );
  const [framingGuideEnabled, setFramingGuideEnabled] = useState(() =>
    readStringPref("arco.camera.framingGuideEnabled", ["0", "1"], "0") === "1"
  );
  const [borderWidth, setBorderWidth] = useState(6);

  useEffect(() => {
    writePref("arco.collage.aspectRatio", aspectRatio);
    writePref("arco.collage.layoutPreset", layoutPreset);
    writePref("arco.camera.framingGuideEnabled", framingGuideEnabled ? "1" : "0");
  }, [aspectRatio, layoutPreset, framingGuideEnabled]);

  useEffect(() => {
    writePref("arco.fxMode", fxPanelMode);
    writePref("arco.fxDockWidth", String(fxDockWidth));
    writePref("arco.fxFloatRect", JSON.stringify(fxFloatRect));
    writePref("arco.headerWidth", String(headerWidth));
    writePref("arco.trackHeight", String(trackHeight));
    writePref("arco.uiScale", String(uiScale));
  }, [fxPanelMode, fxDockWidth, fxFloatRect, headerWidth, trackHeight, uiScale]);

  // Keep floating FX window clamped inside viewport when resizing or scaling UI
  useEffect(() => {
    const clampFloat = () => {
      const vw = Math.max(480, window.innerWidth / uiScale);
      const vh = Math.max(400, window.innerHeight / uiScale);
      setFxFloatRect((prev) => {
        const width = Math.min(prev.width, Math.max(308, Math.round(vw - 24)));
        const height = Math.min(prev.height, Math.max(340, Math.round(vh - 90)));
        const x = Math.max(8, Math.min(Math.round(vw - width - 8), prev.x));
        const y = Math.max(58, Math.min(Math.round(vh - 80), prev.y));
        if (
          x === prev.x &&
          y === prev.y &&
          width === prev.width &&
          height === prev.height
        ) {
          return prev;
        }
        return { x, y, width, height };
      });
    };
    clampFloat();
    window.addEventListener("resize", clampFloat);
    return () => window.removeEventListener("resize", clampFloat);
  }, [uiScale]);

  const adjustUiScale = useCallback((delta: number) => {
    setUiScale((prev) =>
      Math.max(0.85, Math.min(1.25, Math.round((prev + delta) * 20) / 20))
    );
  }, []);

  return {
    fxPanelMode,
    setFxPanelMode,
    fxDockWidth,
    setFxDockWidth,
    fxFloatRect,
    setFxFloatRect,
    headerWidth,
    setHeaderWidth,
    trackHeight,
    setTrackHeight,
    uiScale,
    setUiScale,
    adjustUiScale,
    collage: {
      aspectRatio,
      setAspectRatio,
      layoutPreset,
      setLayoutPreset,
      borderWidth,
      setBorderWidth,
      framingGuideEnabled,
      setFramingGuideEnabled,
    },
  };
}
