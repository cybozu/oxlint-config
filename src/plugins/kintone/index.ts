import { requireIdentifierPrefix } from "./rules/require-identifier-prefix.ts";
import { strictDependencies } from "./rules/strict-dependencies.ts";
import type { Plugin } from "./types.ts";

// JS plugin for oxlint that provides custom rules for developing kintone.
// Rules are written with the ESLint-compatible API.
const plugin: Plugin = {
  meta: { name: "kintone" },
  rules: {
    "require-identifier-prefix": requireIdentifierPrefix,
    "strict-dependencies": strictDependencies,
  },
};

export default plugin;
