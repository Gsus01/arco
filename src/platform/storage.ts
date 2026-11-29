export function readNumberPref(
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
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

export function readStringPref<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T
): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null && (allowed as readonly string[]).includes(raw)) {
      return raw as T;
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function readJsonPref<T>(key: string): Partial<T> | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) return JSON.parse(raw) as Partial<T>;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function readRawPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}
