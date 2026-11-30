import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";
import { strictDependencies } from "./strict-dependencies.ts";

RuleTester.describe = describe;
RuleTester.it = it;

// `tsconfig.json` is read from `cwd`, so each test group uses its own directory
const tmpDirs: string[] = [];
const makeCwd = (tsconfig?: string): string => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "strict-dependencies-"));
  tmpDirs.push(cwd);
  if (tsconfig !== undefined) {
    fs.writeFileSync(path.join(cwd, "tsconfig.json"), tsconfig);
  }
  return cwd;
};
after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const repositories = {
  module: "src/repositories",
  allowReferenceFrom: ["src/pages"],
  allowSameModule: true,
};

describe("strict-dependencies", () => {
  const cwd = makeCwd();
  const file = (relativePath: string) => path.join(cwd, relativePath);
  const ruleTester = new RuleTester({
    cwd,
    languageOptions: { sourceType: "module" },
  });

  ruleTester.run("strict-dependencies", strictDependencies, {
    valid: [
      {
        code: `import { fetchApp } from "src/repositories/app";`,
        filename: file("src/pages/index.js"),
        options: [[repositories]],
      },
      // allowSameModule
      {
        code: `import { fetchApp } from "src/repositories/app";`,
        filename: file("src/repositories/record.js"),
        options: [[repositories]],
      },
      // Glob patterns
      {
        code: `import { Foo } from "src/features/foo/Foo";`,
        filename: file("src/pages/foo/index.js"),
        options: [
          [
            {
              module: "src/features/*/**/*",
              allowReferenceFrom: ["src/pages/**/*"],
            },
          ],
        ],
      },
      // Relative imports are resolved only with `resolveRelativeImport`
      {
        code: `import { fetchApp } from "../repositories/app";`,
        filename: file("src/models/app.js"),
        options: [[repositories]],
      },
      // excludeTypeImportChecks
      {
        code: `import type { App } from "src/repositories/app";`,
        filename: file("src/models/app.ts"),
        options: [[{ ...repositories, excludeTypeImportChecks: true }]],
      },
      // targetMembers: other names can be imported
      {
        code: `import { App } from "src/repositories/app";`,
        filename: file("src/models/app.js"),
        options: [[{ ...repositories, targetMembers: ["fetchApp"] }]],
      },
      // Negated patterns are matched as globs, like the original rule
      {
        code: `import { fetchApp } from "src/repositories/app";`,
        filename: file("src/models/app.js"),
        options: [
          [
            {
              module: "src/repositories",
              allowReferenceFrom: ["!src/legacy.js"],
            },
          ],
        ],
      },
    ],
    invalid: [
      {
        code: `import { fetchApp } from "src/repositories/app";`,
        filename: file("src/legacy.js"),
        options: [
          [
            {
              module: "src/repositories",
              allowReferenceFrom: ["!src/legacy.js"],
            },
          ],
        ],
        errors: [{ messageId: "notAllowed" }],
      },
      {
        code: `import { fetchApp } from "src/repositories/app";`,
        filename: file("src/models/app.js"),
        options: [[repositories]],
        errors: [
          {
            messageId: "notAllowed",
            data: {
              importPath: "src/repositories/app",
              filePath: "src/models/app.js",
            },
          },
        ],
      },
      {
        code: `import { fetchApp } from "../repositories/app";`,
        filename: file("src/models/app.js"),
        options: [[repositories], { resolveRelativeImport: true }],
        errors: [
          {
            messageId: "notAllowed",
            data: {
              importPath: "src/repositories/app",
              filePath: "src/models/app.js",
            },
          },
        ],
      },
      // `import { type ... }` is not excluded, like the original rule
      {
        code: `import { type App } from "src/repositories/app";`,
        filename: file("src/models/app.ts"),
        options: [[{ ...repositories, excludeTypeImportChecks: true }]],
        errors: [{ messageId: "notAllowed" }],
      },
      {
        code: `import { App, fetchApp } from "src/repositories/app";`,
        filename: file("src/models/app.js"),
        options: [[{ ...repositories, targetMembers: ["fetchApp"] }]],
        errors: [
          {
            messageId: "notAllowedMembers",
            data: { members: "fetchApp", filePath: "src/models/app.js" },
          },
        ],
      },
      // Every matching restriction is checked
      {
        code: `import { Foo } from "src/features/foo/index.ts";`,
        filename: file("src/pages/foo.js"),
        options: [
          [
            {
              module: "src/features/foo/**/*",
              allowReferenceFrom: ["src/features/foo/**/*"],
            },
            {
              module: "src/features/foo/index.ts",
              allowReferenceFrom: ["src/pages/**/*"],
            },
          ],
        ],
        errors: [{ messageId: "notAllowed" }],
      },
    ],
  });
});

describe("strict-dependencies with tsconfig.json", () => {
  const notAllowed = {
    messageId: "notAllowed",
    data: { importPath: "src/repositories/app", filePath: "src/models/app.js" },
  };

  /**
   * Checks that `import ... from "<importPath>"` in `src/models/app.js` is reported
   * as an import of `src/repositories/app` with `tsconfig` in `cwd`.
   */
  const runWithTsconfig = (
    name: string,
    tsconfig: string,
    importPath: string,
    options: { pathIndexMap?: Record<string, number> } = {},
  ) => {
    const cwd = makeCwd(tsconfig);
    new RuleTester({ cwd }).run(name, strictDependencies, {
      valid: [],
      invalid: [
        {
          code: `import { fetchApp } from "${importPath}";`,
          filename: path.join(cwd, "src/models/app.js"),
          options: [[repositories], options],
          errors: [notAllowed],
        },
      ],
    });
  };

  runWithTsconfig(
    "replaces aliases of compilerOptions.paths with comments and trailing commas",
    `{
      // Comments and trailing commas are allowed
      "compilerOptions": {
        "baseUrl": ".",
        "paths": { "@/*": ["src/*"], },
      },
    }`,
    "@/repositories/app",
  );

  runWithTsconfig(
    "resolves compilerOptions.paths starting with ./ without baseUrl",
    `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
    "@/repositories/app",
  );

  runWithTsconfig(
    "uses the path specified by pathIndexMap",
    `{ "compilerOptions": { "paths": { "@/*": ["./lib/*", "./src/*"] } } }`,
    "@/repositories/app",
    { pathIndexMap: { "@/*": 1 } },
  );

  // The import path is checked as it is, so `src/repositories/app` is still reported
  runWithTsconfig(
    "ignores broken tsconfig.json",
    `{ "compilerOptions": { "paths": { "src/*": ["./lib/*"] } }`,
    "src/repositories/app",
  );

  runWithTsconfig(
    "ignores invalid compilerOptions.paths instead of crashing",
    `{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": [null] } } }`,
    "src/repositories/app",
  );
});
