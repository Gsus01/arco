import { useMemo, useSyncExternalStore } from "react";

/** Live `matchMedia` result, so JS layout decisions follow the same breakpoints as CSS. */
export function useMediaQuery(query: string): boolean {
  const media = useMemo(() => {
    const mql = window.matchMedia(query);
    return {
      subscribe(onChange: () => void) {
        mql.addEventListener("change", onChange);
        return () => mql.removeEventListener("change", onChange);
      },
      matches: () => mql.matches,
    };
  }, [query]);
  return useSyncExternalStore(media.subscribe, media.matches, () => false);
}
