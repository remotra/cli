// The frontmatter the CLI reads is what the source engine reads. The 23 probes, with the output of the engine 2.2.0's
// strict PyYAML recorded in `fixtures/yaml-probes.json` (the engine's canonical JSON, or the refusal code).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson, GraphError } from "../src/graph/markdown.ts";
import { loadFrontmatter } from "../src/graph/yaml.ts";

const probes = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "yaml-probes.json"), "utf8"),
) as Record<string, { yaml: string; json?: string; error?: string }>;

/** What the engine accepts on reading but then cannot write: the CLI refuses already on reading (accepted deviation). */
const ENGINE_TYPE_ERROR = "engine_type_error";

describe("o frontmatter, como o PyYAML estrito do motor", () => {
  it.each(Object.entries(probes))("%s", (_label, probe) => {
    let result: { json: string } | { error: string };
    try {
      result = { json: canonicalJson(loadFrontmatter(probe.yaml, "sonda")) };
    } catch (error) {
      result = { error: (error as GraphError).code };
    }
    const expected =
      probe.error === ENGINE_TYPE_ERROR
        ? { error: "yaml_invalid" }
        : probe.error
          ? { error: probe.error }
          : { json: probe.json };
    expect(result).toEqual(expected);
  });

  it("recusa o alias, a chave repetida pela igualdade do Python e a chave lista", () => {
    for (const text of ["a: &x 1\nb: *x", "1: a\ntrue: b", "1: a\n1.0: b", "? [a]\n: b"])
      expect(() => loadFrontmatter(text, "t")).toThrow(GraphError);
  });
});
