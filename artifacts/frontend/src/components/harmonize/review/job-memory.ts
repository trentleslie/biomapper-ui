// Work in progress on the review table (filters, sort, checked rows, the open row, drafts) kept in this tab's
// memory per run, so leaving the tab or the stage and coming back finds it as it was. Memory only, like the key:
// a reload starts the view afresh, while decisions live on the server and survive it.

import { useCallback, useState } from "react";

const memory = new Map<string, unknown>();

/** For tests. */
export function forgetJobMemory() {
  memory.clear();
}

export function useJobMemory<T>(jobId: string, name: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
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
