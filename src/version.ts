// The version of this `remotra` CLI (sent in the `cli/1` envelope as `cli_version`) and the current minimum Node
// (the oldest supported LTS on the release day).
export const CLI_VERSION = "1.0.0";
export const MINIMUM_NODE_MAJOR = 22;

/** `true` if the Node version (`process.versions.node`, without the `v`) is not below the minimum. */
export function isNodeSupported(version: string): boolean {
  const major = Number(/^(\d+)\./.exec(version)?.[1] ?? Number.NaN);
  return Number.isInteger(major) && major >= MINIMUM_NODE_MAJOR;
}
