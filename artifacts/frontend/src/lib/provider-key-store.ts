// The researcher's provider keys for the review assistant, held in memory for this tab only (design 8.2, M1).
//
// Never written anywhere: no localStorage, sessionStorage, IndexedDB, cookie, URL or log. A reload loses the keys, by
// design. The store holds at most one key per provider, so switching provider does not send one provider's key to
// another. Shared logic: teams use it through `useProviderKey`, they do not change it.

export interface ProviderKeySnapshot {
  /** Provider ids that have a key set. The keys themselves are read with `keyFor`, never put in a snapshot. */
  withKey: readonly string[];
  /** The provider and model the researcher chose (null until chosen). */
  provider: string | null;
  model: string | null;
}

export interface ProviderKeyStore {
  subscribe(fn: () => void): () => void;
  getSnapshot(): ProviderKeySnapshot;
  /** The key for a provider, or null. Pass it straight to the run request; do not keep it in component state. */
  keyFor(provider: string | null | undefined): string | null;
  /** Set or replace a provider's key. Blank input clears it. */
  setKey(provider: string, key: string): void;
  /** Clear one provider's key, or every key when no provider is named. */
  clearKey(provider?: string): void;
  setProvider(provider: string | null): void;
  setModel(model: string | null): void;
}

export function createProviderKeyStore(): ProviderKeyStore {
  const keys = new Map<string, string>();
  const listeners = new Set<() => void>();
  let snapshot: ProviderKeySnapshot = { withKey: [], provider: null, model: null };

  const emit = (patch: Partial<ProviderKeySnapshot>) => {
    snapshot = { ...snapshot, withKey: [...keys.keys()].sort(), ...patch };
    for (const fn of listeners) fn();
  };

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => snapshot,
    keyFor: (provider) => (provider ? keys.get(provider) ?? null : null),
    setKey(provider, key) {
      const k = key.trim();
      if (k) keys.set(provider, k);
      else keys.delete(provider);
      emit({});
    },
    clearKey(provider) {
      if (provider) keys.delete(provider);
      else keys.clear();
      emit({});
    },
    setProvider(provider) {
      emit({ provider, model: provider === snapshot.provider ? snapshot.model : null });
    },
    setModel(model) {
      emit({ model });
    },
  };
}
