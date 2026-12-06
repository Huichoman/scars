# 0007. Build with TypeScript 6, node:test and ESLint, on a pinned Node 26

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

scars needs a language, a test runner, a linter and a Node version for development and CI. Two
constraints come from earlier decisions: users run it on Node >= 25 (ADR-0004), and every runtime
dependency is bundled into the package, so each one adds to what users download and what has to be
audited (ADR-0002). Development tools are not bundled, but they run in CI before every publish.

What the documentation said when this was decided (2026-12-05):

- Node 26.14.0 is an LTS release ("Lithium"): LTS from 2026-10-28, maintenance from 2027-10-20, end of
  life 2029-04-30. It ships npm 11.21.3, which is enough for trusted publishing (ADR-0005).
- Node strips TypeScript types natively, but refuses to do so for files inside `node_modules`, which is
  where npx installs the package.
- TypeScript 7.0.2 is not supported by typescript-eslint 8.74; TypeScript 6.0.3 is.

## Decision

- **Node 26.14.0 is pinned for development, CI and publishing**, in a `.node-version` file that the
  workflows read. Users still need only Node >= 25, which the launcher enforces (ADR-0004). The pinned
  version is raised on purpose, after rerunning the launcher's permission tests (ADR-0004).
- **TypeScript 6.0.3**, compiled with `tsc` to ES modules. The package ships the compiled JavaScript, not
  the TypeScript sources, because Node does not strip types inside `node_modules`.
- **Tests use `node:test`**, run with `node --test` on the compiled output. No test framework dependency.
- **Linting uses ESLint 10.16 with typescript-eslint 8.74**, with type-aware rules.
- Every development dependency is pinned to an exact version and installed with `npm ci --ignore-scripts`,
  as in publishing (ADR-0002, ADR-0005).

## Alternatives discarded

- **TypeScript 7.0.2:** typescript-eslint 8.74 does not support it. It will be reconsidered when
  typescript-eslint does.
- **Shipping TypeScript sources and relying on type stripping:** Node refuses to strip types inside
  `node_modules`.
- **A test framework such as Vitest or Jest:** more development dependencies to install and audit, for
  features `node:test` already covers here.
- **Plain JavaScript:** the validation rules of the specification are easier to keep exact with types
  checked by the compiler.

## Consequences

- The build has two steps that must stay in agreement: `tsc` produces what is tested, and what is tested
  is what is packed.
- `verify` in `superdev.json` is set when `package.json` is created: lint, compile and test.
- A Node or TypeScript upgrade is a reviewed change of its own, never a side effect of another change.
