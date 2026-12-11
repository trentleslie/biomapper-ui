import { describe, expect, it, vi } from "vitest";
import { createProviderKeyStore } from "./provider-key-store";
import { watchUserChange } from "./user-change";

describe("watchUserChange", () => {
  it("fires on sign-out and on a different account, not on the first report or a repeat", () => {
    const onChange = vi.fn();
    const report = watchUserChange(onChange);
    report("user-a");
    report("user-a");
    expect(onChange).not.toHaveBeenCalled();
    report(null);
    expect(onChange).toHaveBeenCalledTimes(1);
    report("user-b");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("drops the previous user's provider keys when the account switches in the same tab", () => {
    const keys = createProviderKeyStore();
    const report = watchUserChange(() => keys.clearKey());
    report("user-a");
    keys.setKey("anthropic", "dummy-key-user-a");
    report("user-b");
    expect(keys.keyFor("anthropic")).toBeNull();
    expect(keys.getSnapshot().withKey).toEqual([]);
  });
});
