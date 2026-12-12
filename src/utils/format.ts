export const TRACK_COLORS = [
  "#62c6fa",
  "#5bd6b1",
  "#f2b66e",
  "#c29afa",
  "#fc8f9c",
  "#b1d979",
] as const;

export function formatTime(secs: number): string {
  const neg = secs < 0;
  const abs = Math.round(Math.abs(secs) * 10) / 10;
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

export function linearToDb(v: number): number {
  if (v <= 1e-3) return -60;
  return Math.max(-60, Math.min(0, 20 * Math.log10(v)));
}

export function formatDbfs(v: number): string {
  const db = linearToDb(v);
  if (db <= -59.5) return "-∞ dB";
  return `${db.toFixed(1)} dBFS`;
}
