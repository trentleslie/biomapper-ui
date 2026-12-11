import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListHarmonizeDecisionsQueryKey,
  getListHarmonizeSuggestionsQueryKey,
  type AssistantRunRequest,
} from "@workspace/api-client-react";
import { useEnv } from "@/contexts/env-context";
import { useProviderKey } from "@/contexts/provider-key-context";
import { AssistantRunController, isActive, type AssistantRunState } from "@/lib/assistant-stream";

export interface UseAssistantRun extends AssistantRunState {
  /** True while a run is starting, running or stopping. */
  active: boolean;
  /**
   * Start a run on this job. The key for `request.provider` is read from the shared key context at this moment and
   * sent in the request header only. Ignored while a run is active.
   */
  start: (request: AssistantRunRequest) => void;
  /** Ask the server to stop; the stream ends with done (reason stopped). */
  stop: () => void;
  /** Close the connection now (the server cancels the run). */
  cancel: () => void;
  /** Clear the last run's events. */
  reset: () => void;
}

/**
 * Start, follow and stop the review assistant on one finished run. Events arrive as they happen; progress is
 * handled of listed; `beyond` counts matching items left out by the 50-item limit. Leaving the page closes the
 * connection, which cancels the run. Cached suggestions and decisions are refreshed as suggestions arrive.
 */
export function useAssistantRun(jobId: string): UseAssistantRun {
  const queryClient = useQueryClient();
  const { env } = useEnv();
  const keys = useProviderKey();
  const jobRef = useRef(jobId);
  jobRef.current = jobId;
  const [controller] = useState(
    () =>
      new AssistantRunController({
        onSuggestion: () => {
          void queryClient.invalidateQueries({ queryKey: getListHarmonizeSuggestionsQueryKey(jobRef.current) });
        },
        onEnd: () => {
          void queryClient.invalidateQueries({ queryKey: getListHarmonizeSuggestionsQueryKey(jobRef.current) });
          void queryClient.invalidateQueries({ queryKey: getListHarmonizeDecisionsQueryKey(jobRef.current) });
        },
      }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);

  useEffect(() => () => controller.cancel(), [controller]);

  const { keyFor } = keys;
  const start = useCallback(
    (request: AssistantRunRequest) => {
      void controller.start({ jobId, request, providerKey: keyFor(request.provider), env });
    },
    [controller, jobId, env, keyFor],
  );
  const stop = useCallback(() => void controller.stop(), [controller]);
  const cancel = useCallback(() => controller.cancel(), [controller]);
  const reset = useCallback(() => controller.reset(), [controller]);

  return { ...state, active: isActive(state.status), start, stop, cancel, reset };
}
