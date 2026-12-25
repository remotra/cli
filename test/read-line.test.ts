// The reader of `remotra legal open`'s code, driven through a stream. The command's tests inject a fake reader, so this
// code never ran in them, and in the author's rehearsal the code typed right was lost: closing the reader before
// answering settled the answer as "no line".
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_LINE_TIMEOUT_MS, readLine } from "../src/read-line.ts";

/** The reader's answer as it stands: "pending" until it settles. */
function watch(answer: Promise<string | null>): { value: string | null } {
  const state: { value: string | null } = { value: "pending" };
  void answer.then((value) => {
    state.value = value;
  });
  return state;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Q-AH-16 (a): readLine returns the line the person typed", () => {
  it("a typed line resolves to that line, with the input still open (a terminal)", async () => {
    const input = new PassThrough();
    const answer = readLine(input);
    input.write("Z4JR\n");
    expect(await answer, "Q-AH-16: the typed line is the answer").toBe("Z4JR");
  });

  it("a line typed before the reader starts counts too", async () => {
    const input = new PassThrough();
    input.write("Z4JR\n");
    expect(await readLine(input)).toBe("Z4JR");
  });

  it("the input closing without a line resolves null", async () => {
    const input = new PassThrough();
    const answer = readLine(input);
    input.end();
    expect(await answer).toBeNull();
  });

  it("only the first line counts", async () => {
    const together = new PassThrough();
    const first = readLine(together);
    together.write("AB12\nZZZZ\n");
    expect(await first).toBe("AB12");
    const apart = new PassThrough();
    const answer = readLine(apart);
    apart.write("AB12\n");
    apart.write("ZZZZ\n");
    apart.end();
    expect(await answer).toBe("AB12");
  });

  it("two minutes without a line resolve null, and a line after that changes nothing", async () => {
    vi.useFakeTimers();
    const input = new PassThrough();
    const state = watch(readLine(input));
    await vi.advanceTimersByTimeAsync(READ_LINE_TIMEOUT_MS - 1);
    expect(state.value).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(state.value).toBeNull();
    input.write("Z4JR\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(state.value).toBeNull();
  });
});
