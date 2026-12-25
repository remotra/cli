import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// The CLI tests that use no private data (the parity of the facts with the graph engine is checked in the private repository).
export default defineConfig({
  resolve: {
    alias: {
      "@remotra/shared/excerpt": fileURLToPath(new URL("./shared/excerpt.ts", import.meta.url)),
      "@remotra/shared/folder": fileURLToPath(new URL("./shared/folder.ts", import.meta.url)),
    },
  },
  test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 30_000 },
});
