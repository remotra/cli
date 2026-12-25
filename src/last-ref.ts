// `remotra sync --last`: the `facts_ref` of the last upload, whoever ran it (the agent or the
// hooks), without the network and without another upload. In the first real use the agent opened the local state by hand
// to get it. It comes only while the folder is what that upload sent; otherwise the answer is to run `remotra sync`.
import { planBatches } from "./facts.ts";
import type { PreparedFacts } from "./graph/outline.ts";
import type { LocalState } from "./state.ts";

/** The reference the folder still has, or `null`: never sent, or something changed since. */
export function lastReference(
  facts: PreparedFacts,
  state: LocalState,
): NonNullable<LocalState["facts_ref"]> | null {
  // a state from an earlier CLI does not say what the lists were: nothing can be said of them
  if (!state.facts_ref || !state.lists) return null;
  // an upload was sent and never answered: the server may have published it, and this would not be its reference
  if (state.unconfirmed) return null;
  const plan = planBatches(facts, {
    generation: state.facts_ref.generation,
    files: state.files,
    ...(state.meta ? { meta: state.meta } : {}),
    ...(state.headers ? { headers: state.headers } : {}),
  });
  return plan.outlines === 0 && plan.removed.length === 0 && plan.lists === state.lists
    ? state.facts_ref
    : null;
}
