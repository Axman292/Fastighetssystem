'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Filter som sparas i adressen (?periodFrom=2026-12&periodTo=2027-02), så att en
 * filtrerad lista kan bokmärkas, delas och finns kvar vid "tillbaka" i webbläsaren.
 * Tomma värden och standardvärden skrivs inte ut. `ready` blir sant när adressen
 * är inläst, så att listan inte hämtas två gånger.
 */
export function useUrlFilters<T extends Record<string, string>>(defaults: T) {
  const [filters, setFilters] = useState<T>(defaults);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const next = { ...defaults };
    for (const k of Object.keys(defaults) as (keyof T)[]) {
      const v = params.get(k as string);
      if (v !== null) next[k] = v as T[keyof T];
    }
    setFilters(next);
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(filters)) {
      if (v && v !== defaults[k]) params.set(k, v);
      else params.delete(k);
    }
    const qs = params.toString();
    const url = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, '', url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, ready]);

  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => setFilters((f) => ({ ...f, [key]: value })), []);
  const reset = useCallback((keep: Partial<T> = {}) => setFilters({ ...defaults, ...keep }), [defaults]);
  return { filters, set, setFilters, reset, ready };
}

/** Värde som sparas i webbläsaren, t.ex. valda kolumner. Tål att lagringen saknas. */
export function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) setValue(JSON.parse(raw) as T);
    } catch {
      // ingen lagring, använd standard
    }
  }, [key]);
  const save = useCallback(
    (v: T) => {
      setValue(v);
      try {
        window.localStorage.setItem(key, JSON.stringify(v));
      } catch {
        // ignoreras
      }
    },
    [key],
  );
  return [value, save];
}
