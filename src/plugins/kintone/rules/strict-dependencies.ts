// Restricts which files can import a module.
//
// Ported from eslint-plugin-strict-dependencies 1.3.35
// (https://github.com/knowledge-work/eslint-plugin-strict-dependencies)
// through `kintone/strict-dependencies` of @cybozu/eslint-config, so that the same options
// give the same reports in both configs. It also includes the upstream fix for `paths`
// without `baseUrl` (https://github.com/knowledge-work/eslint-plugin-strict-dependencies/pull/198).
//
// MIT License
//
// Copyright (c) 2021 Knowledge Work
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import fs from "node:fs";
import path from "node:path";
import isGlob from "is-glob";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import micromatch from "micromatch";
import type { Rule } from "../types.ts";

type Dependency = {
  module: string;
  allowReferenceFrom: string[];
  allowSameModule?: boolean;
  excludeTypeImportChecks?: boolean;
  targetMembers?: string[];
};

type Options = {
  resolveRelativeImport?: boolean;
  pathIndexMap?: Record<string, number>;
};

/**
 * Converts a path to a POSIX-style path without duplicate or trailing slashes.
 */
const normalizePath = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/$/, "") : normalized;
};

/**
 * Matches a glob pattern, or a prefix if the pattern is not a glob.
 * `is-glob` is used as in the original rule, since `micromatch.scan().isGlob`
 * differs from it for patterns such as `!src/foo.ts`, `src/a{b}` and `src/a?`.
 */
const isMatch = (str: string, pattern: string): boolean =>
  isGlob(pattern) ? micromatch.isMatch(str, pattern) : str.startsWith(pattern);

/**
 * Reads `compilerOptions.paths` of `tsconfig.json` in `cwd` and returns a map
 * from an import alias to the path it points to.
 * Like the original rule, `extends` is not followed, and a missing or broken
 * `tsconfig.json` is treated as having no aliases.
 */
const readImportAliasMap = (
  cwd: string,
  pathIndexMap: Record<string, number>,
): Record<string, string> => {
  const importAliasMap: Record<string, string> = {};
  // Invalid values such as `"paths": { "@/*": [null] }` can throw below, so ignore
  // them like the original rule instead of aborting the lint.
  try {
    // Comments and trailing commas are allowed as in `tsc`.
    // `jsonc-parser` returns the part it could parse even from broken JSON,
    // so check the errors to treat broken JSON as having no aliases.
    const errors: ParseError[] = [];
    const config = parseJsonc(
      fs.readFileSync(path.join(cwd, "tsconfig.json"), "utf8"),
      errors,
      { allowTrailingComma: true },
    );
    if (errors.length > 0) {
      return importAliasMap;
    }
    const compilerOptions = config?.compilerOptions;
    if (!compilerOptions?.paths) {
      return importAliasMap;
    }
    for (const [alias, paths] of Object.entries<unknown>(
      compilerOptions.paths,
    )) {
      if (!Array.isArray(paths) || paths.length === 0) {
        continue;
      }
      // Use the first path unless `pathIndexMap` specifies an existing index
      const pathValue = paths[pathIndexMap[alias] ?? 0] ?? paths[0];
      // Without `baseUrl`, `paths` are relative to `tsconfig.json` and start with `./`
      // (TypeScript 7 removed `baseUrl`). `path.join` drops the leading `./` so that
      // the resolved path matches `module` written without it.
      importAliasMap[alias] = path.join(compilerOptions.baseUrl || ".", pathValue);
    }
  } catch {
    return {};
  }
  return importAliasMap;
};

/**
 * Resolves an import path to a path relative to `cwd`.
 * Like the original rule, aliases are replaced as strings and files are not
 * looked up, so an extension or `index` is not complemented.
 * @param relativeFilePath The importing file, set only when `resolveRelativeImport` is enabled
 */
const resolveImportPath = (
  importPath: string,
  relativeFilePath: string | null,
  importAliasMap: Record<string, string>,
): string => {
  let resolved = importPath;
  if (
    relativeFilePath &&
    (resolved.startsWith("./") || resolved.startsWith("../"))
  ) {
    resolved = path.join(path.dirname(relativeFilePath), resolved);
  }
  for (const [alias, aliasPath] of Object.entries(importAliasMap)) {
    resolved = resolved.replace(
      alias.replace("*", ""),
      aliasPath.replace("*", ""),
    );
  }
  return normalizePath(resolved);
};

export const strictDependencies: Rule = {
  meta: {
    type: "suggestion",
    messages: {
      notAllowed: "import '{{importPath}}' is not allowed from {{filePath}}.",
      notAllowedMembers:
        "import specifier '{{members}}' is not allowed from {{filePath}}.",
    },
    schema: [
      {
        type: "array",
        items: {
          type: "object",
          properties: {
            module: { type: "string" },
            allowReferenceFrom: {
              type: "array",
              items: { type: "string" },
            },
            allowSameModule: { type: "boolean" },
            excludeTypeImportChecks: { type: "boolean" },
            targetMembers: {
              type: "array",
              items: { type: "string" },
            },
          },
          required: ["module", "allowReferenceFrom"],
          additionalProperties: false,
        },
      },
      {
        type: "object",
        properties: {
          resolveRelativeImport: { type: "boolean" },
          pathIndexMap: {
            type: "object",
            additionalProperties: { type: "integer", minimum: 0 },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const dependencies = (context.options[0] ?? []) as Dependency[];
    const { resolveRelativeImport = false, pathIndexMap = {} } = (context
      .options[1] ?? {}) as Options;
    const relativeFilePath = normalizePath(
      path.relative(context.cwd, context.filename),
    );
    // Read once per file instead of once per import declaration
    const importAliasMap = readImportAliasMap(context.cwd, pathIndexMap);

    return {
      ImportDeclaration(node) {
        const importPath = resolveImportPath(
          node.source.value,
          resolveRelativeImport ? relativeFilePath : null,
          importAliasMap,
        );
        const importedNames = node.specifiers.flatMap((specifier) => {
          if (specifier.type !== "ImportSpecifier") {
            return [];
          }
          return specifier.imported.type === "Identifier"
            ? [specifier.imported.name]
            : [specifier.imported.value];
        });

        for (const dependency of dependencies) {
          if (!isMatch(importPath, dependency.module)) {
            continue;
          }

          const isAllowed =
            dependency.allowReferenceFrom.some((allowPath) =>
              isMatch(relativeFilePath, allowPath),
            ) ||
            (dependency.allowSameModule &&
              isMatch(relativeFilePath, dependency.module)) ||
            // Only `import type ...`. `import { type ... }` is checked like the original rule
            (dependency.excludeTypeImportChecks && node.importKind === "type");
          if (isAllowed) {
            continue;
          }

          // With `targetMembers`, only importing one of them is reported
          if (dependency.targetMembers) {
            const members = dependency.targetMembers.filter((member) =>
              importedNames.includes(member),
            );
            if (members.length > 0) {
              context.report({
                node,
                messageId: "notAllowedMembers",
                data: {
                  members: members.join(", "),
                  filePath: relativeFilePath,
                },
              });
            }
            continue;
          }

          context.report({
            node,
            messageId: "notAllowed",
            data: { importPath, filePath: relativeFilePath },
          });
        }
      },
    };
  },
};
