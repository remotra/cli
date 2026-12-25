// How a local server's address reaches the browser. The address carries the secret of the run, and the arguments of the
// program that opens the browser are seen by every user of the computer; so what is opened is a small page in the local
// state of the copy, which only the user reads and which sends the browser on. Its path says nothing. The server erases
// it a minute later, and when it ends.
import { statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { removeInside, writeInside } from "../inside.ts";

/** Long enough for a browser that is still closed to start. */
export const OPENING_MS = 60_000;

const attribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const pageOf = (address: string): string => `<!doctype html>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${attribute(address)}">
<title>Remotra</title>
<a href="${attribute(address)}">${attribute(new URL(address).host)}</a>
`;

/** Opens `address` in the browser through the page at `file`, a path of the project's local state. */
export async function openPrivately(
  root: string,
  file: string,
  address: string,
  openBrowser: (url: string) => Promise<boolean>,
): Promise<boolean> {
  writeInside(root, file, pageOf(address), { mode: 0o600 });
  const opened = await openBrowser(pathToFileURL(join(root, file)).href);
  if (!opened) removeInside(root, file);
  return opened;
}

/** Erases the page of an opening that is over: past its minute, or all the same when the server ends. */
export function endOpening(root: string, file: string, always = false): void {
  try {
    if (always || Date.now() - statSync(join(root, file)).mtimeMs > OPENING_MS)
      removeInside(root, file);
  } catch {
    // there is none
  }
}
