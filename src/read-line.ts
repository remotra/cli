// One line the person types in the terminal: the answer to `remotra legal open`'s code. The input is a parameter, so
// the tests drive the real reader through a stream, never a fake of it.
import { createInterface } from "node:readline";

/** How long the command waits for the person: past it, nobody is there. */
export const READ_LINE_TIMEOUT_MS = 120_000;

/** The first line typed on `input`; null when the input closes before a line or after `timeoutMs`. */
export const readLine = (
  input: NodeJS.ReadableStream,
  timeoutMs: number = READ_LINE_TIMEOUT_MS,
): Promise<string | null> =>
  new Promise((done) => {
    const lines = createInterface({ input, terminal: false });
    let settled = false;
    // settles once, and answers before closing: close() emits "close" at once, whose handler would answer null first
    const finish = (line: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(line);
      lines.close();
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    lines.once("line", finish);
    lines.once("close", () => finish(null));
  });
