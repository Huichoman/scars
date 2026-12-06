# Architecture decisions

Every architecture decision in the project, with its context and consequences. The rule is in
[ADR-0001](0001-record-architecture-decisions.md); the shape of a new one, in [the template](template.md).

| # | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions as ADRs | accepted |
| [0002](0002-ship-the-mcp-sdk-with-bundledependencies.md) | Ship the MCP SDK inside the package with `bundleDependencies` | accepted |
| [0003](0003-write-entries-in-yaml-and-serve-a-compiled-bundle.md) | Write entries in a restricted YAML and serve a compiled, hashed bundle | accepted |
| [0004](0004-apply-the-node-permission-model-through-a-launcher.md) | Apply the Node permission model through a launcher that re-executes the server | accepted |
| [0005](0005-publish-with-npm-trusted-publishing-stage-only.md) | Publish with npm trusted publishing, stage-only, approved with 2FA | accepted |
| [0006](0006-pin-the-trusted-base-hash-outside-the-base.md) | Pin the trusted base hash where the base cannot change it | accepted |
| [0007](0007-build-with-typescript-6-node-test-and-eslint-on-node-26.md) | Build with TypeScript 6, `node:test` and ESLint, on a pinned Node 26 | accepted |
