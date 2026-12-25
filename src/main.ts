// The entry point of the `remotra` CLI. The Node check comes first: on a Node below the minimum, the CLI only
// prints the minimum and exits. Then the install check: a CLI that is not running from a verified install runs nothing.
import { run } from "./cli.ts";
import { checkInstall } from "./install-check.ts";
import { isNonProduction } from "./login.ts";
import { readLine } from "./read-line.ts";

const result = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  nodeVersion: process.versions.node,
  write: (text) => process.stdout.write(text),
  interactive: process.stdout.isTTY === true,
  personTerminal: process.stdin.isTTY === true,
  readLine: () => readLine(process.stdin),
  ...(process.argv[1] ? { cliPath: process.argv[1] } : {}),
  // the running file must be a verified install of this version; a development run, only with
  // REMOTRA_API_URL naming a non-production API in this run (never the origin of a past login, which an agent's
  // staging rehearsal leaves behind)
  install: checkInstall(process.argv[1], isNonProduction(process.env)),
  stdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  },
});
process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
