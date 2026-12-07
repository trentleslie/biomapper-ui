import { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createProviderKeyStore, type ProviderKeySnapshot, type ProviderKeyStore } from "@/lib/provider-key-store";

// One shared context holds the review assistant's provider keys in memory for the tab (design 8.2). Nothing here
// writes to browser storage or the URL (M1): a reload starts with no key.

const ProviderKeyContext = createContext<ProviderKeyStore | null>(null);

export function ProviderKeyProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createProviderKeyStore);
  return <ProviderKeyContext.Provider value={store}>{children}</ProviderKeyContext.Provider>;
}

export interface ProviderKeyValue extends ProviderKeySnapshot {
  hasKey: (provider: string | null | undefined) => boolean;
  keyFor: ProviderKeyStore["keyFor"];
  setKey: ProviderKeyStore["setKey"];
  clearKey: ProviderKeyStore["clearKey"];
  setProvider: ProviderKeyStore["setProvider"];
  setModel: ProviderKeyStore["setModel"];
}

export function useProviderKey(): ProviderKeyValue {
  const store = useContext(ProviderKeyContext);
  if (!store) throw new Error("useProviderKey must be used within a ProviderKeyProvider");
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return useMemo(
    () => ({
      ...snap,
      hasKey: (p) => !!p && snap.withKey.includes(p),
      keyFor: store.keyFor,
      setKey: store.setKey,
      clearKey: store.clearKey,
      setProvider: store.setProvider,
      setModel: store.setModel,
    }),
    [snap, store],
  );
}
