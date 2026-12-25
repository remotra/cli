// The record schema check lives in the CLI source (the `pre-commit` hook uses it); the tests import it from here.
export { operationErrors, reviewV3Errors, validate } from "../src/graph/record-schema.ts";
