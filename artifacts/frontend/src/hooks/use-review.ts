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
import { byRef, chunkRefs } from "@/lib/review-decisions";

// Hooks over the review routes (design 8.4). Shared logic: teams use them, they do not change them.
// Refs and run ids are URL-encoded here, since the generated client puts path parameters in the URL as they are.

const enc = encodeURIComponent;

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
    /** One decision on many items; with useSuggestion, each takes its current suggestion (items without one are skipped). */
    /** Sends large selections in request-sized batches (the route takes at most 500 refs). */
    bulkDecide: async (data: ReviewBulkDecisionRequest) => {
      const parts = [];
      for (const refs of chunkRefs(data.refs)) parts.push(await bulk.mutateAsync({ jobId: enc(jobId), data: { ...data, refs } }));
      return { jobId, decisions: parts.flatMap((p) => p.decisions), skipped: parts.flatMap((p) => p.skipped) };
    },
    /** Clear the decisions on these items, or every decision of the caller on the run when refs is omitted. */
    clearDecisions: async (refs?: string[]) => {
      if (!refs) return clear.mutateAsync({ jobId: enc(jobId), data: { refs: null } });
      let last;
      for (const part of chunkRefs(refs)) last = await clear.mutateAsync({ jobId: enc(jobId), data: { refs: part } });
      return last;
    },
    writing: setOne.isPending || bulk.isPending || clear.isPending,
    writeError: setOne.error ?? bulk.error ?? clear.error ?? null,
  };
}
