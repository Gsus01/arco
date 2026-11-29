import type { VideoAspectRatio, VideoLayoutPreset } from "../types";

export const VIDEO_ASPECT_RATIOS = ["9:16", "16:9", "1:1", "4:5"] as const;

export interface CanvasSize {
  width: number;
  height: number;
}

export interface CellRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutPresetOption {
  value: VideoLayoutPreset;
  label: string;
}

/** Center cover-crop, expressed as percentages of the uncropped video. */
export function computeSafeFrame(sourceAspect: number, cellAspect: number) {
  const widthPct = 100 * Math.min(1, cellAspect / sourceAspect);
  const heightPct = 100 * Math.min(1, sourceAspect / cellAspect);
  return {
    widthPct,
    heightPct,
    leftPct: (100 - widthPct) / 2,
    topPct: (100 - heightPct) / 2,
  };
}

export function getCanvasSize(ratio: VideoAspectRatio): CanvasSize {
  switch (ratio) {
    case "9:16":
      return { width: 1080, height: 1920 };
    case "16:9":
      return { width: 1920, height: 1080 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "4:5":
      return { width: 1080, height: 1350 };
  }
}

function evenFloor(v: number): number {
  const floored = Math.floor(v) & ~1;
  return floored < 2 ? 2 : floored;
}

function splitAxis(total: number, count: number, gap: number): Array<[number, number]> {
  if (count <= 0) return [];
  const gapsTotal = gap * (count + 1);
  const avail = Math.max(0, total - gapsTotal);
  const base = evenFloor(avail / count);
  const used = base * count + gapsTotal;
  let extraPairs = Math.floor(Math.max(0, total - used) / 2);

  const out: Array<[number, number]> = [];
  let cursor = gap;
  for (let i = 0; i < count; i++) {
    let span = base;
    if (extraPairs > 0) {
      span += 2;
      extraPairs -= 1;
    }
    out.push([cursor, span]);
    cursor += span + gap;
  }
  return out;
}

/** Mirrors Rust `video::layout::resolve_preset` so preview matches rendered MP4 pixel-for-pixel. */
export function resolveVideoPreset(
  count: number,
  ratio: VideoAspectRatio,
  preset: VideoLayoutPreset
): VideoLayoutPreset {
  if (count <= 1) return "single";
  if (count === 2) {
    if (preset === "verticalStack" || preset === "horizontalSplit") return preset;
    return ratio === "16:9" ? "horizontalSplit" : "verticalStack";
  }
  if (count === 3) {
    if (
      preset === "featuredTop" ||
      preset === "verticalStack" ||
      preset === "horizontalSplit"
    ) {
      return preset;
    }
    return "featuredTop";
  }
  if (count === 4) {
    if (
      preset === "grid" ||
      preset === "verticalStack" ||
      preset === "horizontalSplit"
    ) {
      return preset;
    }
    return "grid";
  }
  return "grid";
}

export function getAvailablePresetsForCount(
  count: number,
  ratio: VideoAspectRatio
): LayoutPresetOption[] {
  if (count <= 1) {
    return [{ value: "single", label: "Pantalla completa" }];
  }
  if (count === 2) {
    return [
      { value: "verticalStack", label: "Arriba / Abajo" },
      { value: "horizontalSplit", label: "Lado a lado" },
    ];
  }
  if (count === 3) {
    return [
      {
        value: "featuredTop",
        label: ratio === "16:9" ? "1 principal + 2" : "1 arriba + 2 abajo",
      },
      { value: "verticalStack", label: "3 filas" },
      { value: "horizontalSplit", label: "3 columnas" },
    ];
  }
  if (count === 4) {
    return [
      { value: "grid", label: "Cuadrícula 2×2" },
      { value: "verticalStack", label: "4 filas" },
      { value: "horizontalSplit", label: "4 columnas" },
    ];
  }
  return [{ value: "grid", label: "Rejilla equilibrada" }];
}

/** Exact TS mirror of Rust `video::layout::compute_layout`. */
export function computeVideoLayout(
  count: number,
  ratio: VideoAspectRatio,
  preset: VideoLayoutPreset,
  borderWidth: number
): { canvas: CanvasSize; cells: CellRect[] } {
  const canvas = getCanvasSize(ratio);
  if (count <= 0) return { canvas, cells: [] };
  const gap = Math.min(24, Math.max(0, Math.floor(borderWidth))) & ~1;
  const resolved = resolveVideoPreset(count, ratio, preset);

  if (count === 1) {
    const xs = splitAxis(canvas.width, 1, gap);
    const ys = splitAxis(canvas.height, 1, gap);
    return {
      canvas,
      cells: [{ x: xs[0][0], y: ys[0][0], width: xs[0][1], height: ys[0][1] }],
    };
  }

  if (resolved === "verticalStack") {
    const xs = splitAxis(canvas.width, 1, gap);
    const ys = splitAxis(canvas.height, count, gap);
    return {
      canvas,
      cells: ys.map(([y, height]) => ({
        x: xs[0][0],
        y,
        width: xs[0][1],
        height,
      })),
    };
  }

  if (resolved === "horizontalSplit") {
    const xs = splitAxis(canvas.width, count, gap);
    const ys = splitAxis(canvas.height, 1, gap);
    return {
      canvas,
      cells: xs.map(([x, width]) => ({
        x,
        y: ys[0][0],
        width,
        height: ys[0][1],
      })),
    };
  }

  if (count === 3 && resolved === "featuredTop") {
    if (ratio === "16:9") {
      const cols = splitAxis(canvas.width, 2, gap);
      const fullY = splitAxis(canvas.height, 1, gap);
      const rightYs = splitAxis(canvas.height, 2, gap);
      return {
        canvas,
        cells: [
          { x: cols[0][0], y: fullY[0][0], width: cols[0][1], height: fullY[0][1] },
          { x: cols[1][0], y: rightYs[0][0], width: cols[1][1], height: rightYs[0][1] },
          { x: cols[1][0], y: rightYs[1][0], width: cols[1][1], height: rightYs[1][1] },
        ],
      };
    }
    const rows = splitAxis(canvas.height, 2, gap);
    const fullX = splitAxis(canvas.width, 1, gap);
    const bottomXs = splitAxis(canvas.width, 2, gap);
    return {
      canvas,
      cells: [
        { x: fullX[0][0], y: rows[0][0], width: fullX[0][1], height: rows[0][1] },
        { x: bottomXs[0][0], y: rows[1][0], width: bottomXs[0][1], height: rows[1][1] },
        { x: bottomXs[1][0], y: rows[1][0], width: bottomXs[1][1], height: rows[1][1] },
      ],
    };
  }

  const isPortrait = ratio === "9:16" || ratio === "4:5";
  const cols =
    count === 4
      ? 2
      : isPortrait
      ? count <= 6
        ? 2
        : 3
      : ratio === "16:9"
      ? Math.min(4, Math.ceil(count / 2))
      : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const ys = splitAxis(canvas.height, rows, gap);

  const cells: CellRect[] = [];
  let remaining = count;
  for (const [y, height] of ys) {
    const rowCols = Math.min(remaining, cols);
    const xs = splitAxis(canvas.width, rowCols, gap);
    for (const [x, width] of xs) {
      cells.push({ x, y, width, height });
    }
    remaining -= rowCols;
  }
  return { canvas, cells };
}
