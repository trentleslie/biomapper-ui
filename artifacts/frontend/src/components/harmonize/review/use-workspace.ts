import { useCallback, useSyncExternalStore } from "react";
import { workspaceStore, type WorkspaceState } from "./workspace";

/** This run's workspace state (memory only, kept while the tab lives) and a patcher. */
export function useWorkspace(jobId: string): [WorkspaceState, (p: Partial<WorkspaceState> | ((s: WorkspaceState) => Partial<WorkspaceState>)) => void] {
  const get = useCallback(() => workspaceStore.get(jobId), [jobId]);
  const state = useSyncExternalStore(workspaceStore.subscribe, get, get);
  const patch = useCallback((p: Partial<WorkspaceState> | ((s: WorkspaceState) => Partial<WorkspaceState>)) => workspaceStore.patch(jobId, p), [jobId]);
  return [state, patch];
}
