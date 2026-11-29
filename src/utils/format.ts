export const TRACK_COLORS = [
  "#c98a4b",
  "#5ea383",
  "#5b8ec9",
  "#b86b86",
  "#b5a24a",
  "#8b78c7",
] as const;

export function formatTime(secs: number): string {
  const neg = secs < 0;
  const abs = Math.abs(secs);
  const mins = Math.floor(abs / 60);
  const rem = abs - mins * 60;
  return `${neg ? "-" : ""}${String(mins).padStart(2, "0")}:${rem
    .toFixed(1)
    .padStart(4, "0")}`;
}

export function formatSignedDb(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} dB`;
}
