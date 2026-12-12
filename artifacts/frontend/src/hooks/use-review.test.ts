import { describe, expect, it } from "vitest";
import { BatchWriteError, sendInBatches } from "./use-review";

const refs = (n: number) => Array.from({ length: n }, (_, i) => `ref-${i}`);

describe("sendInBatches (issue #64)", () => {
  it("sends batches of at most 500 in order and returns every answer", async () => {
    const sizes: number[] = [];
    const out = await sendInBatches(refs(1201), async (part) => {
      sizes.push(part.length);
      return part.length;
    });
    expect(sizes).toEqual([500, 500, 201]);
    expect(out).toEqual([500, 500, 201]);
  });

  it("on a failure part way, names what was written and what remains", async () => {
    let calls = 0;
    const err = await sendInBatches(
      refs(1200),
      async (part) => {
        calls += 1;
        if (calls === 2) throw new Error("The server stopped answering.");
        return { skipped: part.slice(0, 3) };
      },
      (r) => r.skipped,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BatchWriteError);
    const e = err as BatchWriteError;
    expect(e.done).toEqual(refs(500));
    expect(e.remaining).toEqual(refs(1200).slice(500));
    expect(e.skipped).toEqual(["ref-0", "ref-1", "ref-2"]);
    expect(e.message).toBe("The server stopped answering.");
  });

  it("a failure on the first batch has written nothing", async () => {
    const err = (await sendInBatches(refs(3), async () => {
      throw new Error("No.");
    }).catch((e: unknown) => e)) as BatchWriteError;
    expect(err.done).toEqual([]);
    expect(err.remaining).toEqual(refs(3));
  });
});
