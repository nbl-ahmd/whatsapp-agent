"use client";

/**
 * Minimal read hook for authenticated GET endpoints.
 *
 * Every page in the app lists one resource, so the loading/error/reload dance
 * lives here instead of in each page. Loading is derived from whether the state
 * on hand belongs to the current path, so the effect never sets state
 * synchronously; a background refresh (refreshMs) keeps the last data on screen,
 * also when the server is briefly unreachable. `keepPrevious` does the same while
 * a changed path (a new search) loads.
 */

import { useCallback, useEffect, useState } from "react";
import { api, isTemporary } from "@/lib/api";

export function useResource(path, { enabled = true, refreshMs = 0, keepPrevious = false } = {}) {
  const [state, setState] = useState({ key: null, data: null, error: null });
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!enabled || !path) return undefined;

    let active = true;

    api
      .get(path)
      .then((result) => {
        if (active) setState({ key: path, data: result, error: null });
      })
      .catch((caught) => {
        if (!active) return;
        setState((current) => ({
          key: path,
          data: current.key === path && isTemporary(caught) ? current.data : null,
          error: caught,
        }));
      });

    // A tab in the background does not need fresh data until someone looks at it.
    const refresh = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = refreshMs ? setInterval(refresh, refreshMs) : null;
    if (refreshMs) document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path, enabled, refreshMs, nonce, reload]);

  const settled = Boolean(enabled && path) && state.key === path;

  return {
    data: settled || keepPrevious ? state.data : null,
    error: settled ? state.error : null,
    loading: Boolean(enabled && path) && !settled,
    reload,
  };
}
