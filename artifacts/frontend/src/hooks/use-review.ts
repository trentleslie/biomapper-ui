import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getGetHarmonizeReviewItemCandidatesQueryKey,
  getListHarmonizeAssistantProvidersQueryKey,
  getListHarmonizeDecisionsQueryKey,
  getListHarmonizeSuggestionsQueryKey,
  listHarmonizeReviewItems,
  useBulkHarmonizeDecisions,
  useClearHarmonizeDecisions,
  useGetHarmonizeReviewItemCandidates,
  useListHarmonizeAssistantProviders,
  useListHarmonizeDecisions,
  useListHarmonizeSuggestions,
  useSetHarmonizeDecision,
  type HarmonizeReviewItemSummary,
  type ReviewBulkDecisionRequest,
  type ReviewDecision,
  type ReviewDecisionRequest,
  type ReviewSuggestion,
} from "@workspace/api-client-react";
import { errorMessage } from "@/lib/harmonize";
import { byRef, chunkRefs } from "@/lib/review-decisions";

// Hooks over the review routes (design 8.4). Shared logic: teams use them, they do not change them.
// Refs and run ids are URL-encoded here, since the generated client puts path parameters in the URL as they are.

const enc = encodeURIComponent;

/**
 * A batched write (bulk decide or clear) that failed part way: the batches before the failing one are saved. `done`
 * lists the refs of those batches (for a bulk decide with useSuggestion, `skipped` names those of them that had no
 * suggestion and so were not decided); `remaining` lists the refs not written, to retry (issue #64).
 */
export class BatchWriteError extends Error {
  readonly done: string[];
  readonly remaining: string[];
  readonly skipped: string[];
  readonly failure: unknown;
  constructor(done: string[], remaining: string[], failure: unknown, skipped: string[] = []) {
    super(errorMessage(failure));
    this.name = "BatchWriteError";
    this.done = done;
    this.remaining = remaining;
    this.skipped = skipped;
    this.failure = failure;
  }
}

/** Send `refs` in request-sized batches, one after another; on a failure, throw a BatchWriteError naming what was written. */
export async function sendInBatches<T>(refs: readonly string[], send: (part: string[]) => Promise<T>, skippedOf?: (r: T) => string[]): Promise<T[]> {
  const parts = chunkRefs(refs);
  const out: T[] = [];
  const done: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    try {
      out.push(await send(parts[i]));
    } catch (err) {
      throw new BatchWriteError(done, parts.slice(i).flat(), err, skippedOf ? out.flatMap(skippedOf) : []);
    }
    done.push(...parts[i]);
  }
  return out;
}

/** The server's provider and model list, the 50-item limit and the message limit. */
export function useAssistantProviders() {
  return useListHarmonizeAssistantProviders({
    query: { queryKey: getListHarmonizeAssistantProvidersQueryKey(), staleTime: 5 * 60_000 },
  });
}

export function reviewItemsQueryKey(jobId: string) {
  return ["harmonize-review-items-all", jobId] as const;
}

/** Every review item of a run, in the package's impact order (fetched 50 at a time). */
export function useAllReviewItems(jobId: string, enabled = true) {
  return useQuery({
    queryKey: reviewItemsQueryKey(jobId),
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const items: HarmonizeReviewItemSummary[] = [];
      let offset: number | null | undefined = 0;
      let total = 0;
      let counts: Record<string, number> = {};
      while (offset != null) {
        const page = await listHarmonizeReviewItems(enc(jobId), { offset, limit: 50 });
        items.push(...page.items);
        total = page.total;
        counts = page.counts ?? {};
        offset = page.nextOffset;
      }
      return { items, total, counts };
    },
  });
}

/** A row item's stored candidates (at most 10). Null ref: nothing is fetched. */
export function useReviewCandidates(jobId: string, ref: string | null) {
  const r = ref ?? "";
  return useGetHarmonizeReviewItemCandidates(enc(jobId), enc(r), {
    query: { queryKey: getGetHarmonizeReviewItemCandidatesQueryKey(enc(jobId), enc(r)), enabled: !!ref, staleTime: Infinity },
  });
}

/** The current suggestion per item, with who made it. */
export function useReviewSuggestions(jobId: string) {
  const q = useListHarmonizeSuggestions(enc(jobId), {
    query: { queryKey: getListHarmonizeSuggestionsQueryKey(jobId) },
  });
  const byItem = useMemo(() => byRef<ReviewSuggestion>(q.data?.suggestions), [q.data]);
  return { ...q, byRef: byItem };
}

/**
 * The researcher's decisions on a run, and set, bulk-set and clear. Each write refreshes the list. A decision is a
 * record only: it changes no identifier, link or flag (M13).
 */
export function useReviewDecisions(jobId: string) {
  const queryClient = useQueryClient();
  const queryKey = getListHarmonizeDecisionsQueryKey(jobId);
  const q = useListHarmonizeDecisions(enc(jobId), { query: { queryKey } });
  const byItem = useMemo(() => byRef<ReviewDecision>(q.data?.decisions), [q.data]);
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const setOne = useSetHarmonizeDecision({ mutation: { onSettled: refresh } });
  const bulk = useBulkHarmonizeDecisions({ mutation: { onSettled: refresh } });
  const clear = useClearHarmonizeDecisions({ mutation: { onSettled: refresh } });

  return {
    ...q,
    byRef: byItem,
    /** Set (or replace) the decision on one item. */
    setDecision: (ref: string, data: ReviewDecisionRequest) => setOne.mutateAsync({ jobId: enc(jobId), ref: enc(ref), data }),
    /**
     * One decision on many items; with useSuggestion, each takes its current suggestion (items without one are
     * skipped). Sends large selections in request-sized batches (the route takes at most 500 refs); a failure after
     * the first batch throws a BatchWriteError naming what was saved and what remains.
     */
    bulkDecide: async (data: ReviewBulkDecisionRequest) => {
      const parts = await sendInBatches(
        data.refs,
        (refs) => bulk.mutateAsync({ jobId: enc(jobId), data: { ...data, refs } }),
        (p) => p.skipped,
      );
      return { jobId, decisions: parts.flatMap((p) => p.decisions), skipped: parts.flatMap((p) => p.skipped) };
    },
    /**
     * Clear the decisions on these items, or every decision of the caller on the run when refs is omitted. In batches
     * like bulkDecide, with the same BatchWriteError on a failure part way.
     */
    clearDecisions: async (refs?: string[]) => {
      if (!refs) return clear.mutateAsync({ jobId: enc(jobId), data: { refs: null } });
      const parts = await sendInBatches(refs, (part) => clear.mutateAsync({ jobId: enc(jobId), data: { refs: part } }));
      return parts[parts.length - 1];
    },
    writing: setOne.isPending || bulk.isPending || clear.isPending,
    writeError: setOne.error ?? bulk.error ?? clear.error ?? null,
  };
}
