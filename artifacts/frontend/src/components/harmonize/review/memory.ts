// Work in progress that should survive switching tabs or stages, kept in this tab's memory only (a module-level
// map: nothing is written to browser storage or the URL). A reload starts fresh, like the key; decisions themselves
// live on the server. Never holds the provider key.

import { useCallback, useState } from "react";

const memory = new Map<string, unknown>();

/** Like useState, but the value is remembered per run and name until the tab reloads. */
export function useRemembered<T>(jobId: string, name: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const key = `${jobId}\u0000${name}`;
  const [value, setValue] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : initial));
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        memory.set(key, v);
        return v;
      });
    },
    [key],
  );
  return [value, set];
}

/** For tests. */
export function forgetAll(): void {
  memory.clear();
}
