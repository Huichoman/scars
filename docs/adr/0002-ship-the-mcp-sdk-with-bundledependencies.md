# 0002. Ship the MCP SDK inside the package with `bundleDependencies`

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

scars is an MCP server run with `npx`. It needs the MCP protocol over stdio, in both eras the clients
speak today: the 2025 handshake (`initialize`) and the stateless 2026-07-28 revision. The official SDK,
`@modelcontextprotocol/server` 2.4.0, serves both from `serveStdio`, and its dependency tree is three
packages (`server`, `core`, `zod`), all published with SLSA provenance.

Two requirements constrain how that code reaches the user:

- **Pinned versions.** The user must run exactly the dependency tree that was tested and published.
- **Read access only to the package's own folder** under the Node permission model (ADR-0004).

A spike on 2026-12-05 (Windows, Node 26.14.0, npm 11.21.3) showed that an ordinary dependency meets
neither:

- Installed through `npx`, npm places the SDK *next to* the package in the npx cache's `node_modules`, not
  inside it. With read access on the package folder only, the server fails with `ERR_ACCESS_DENIED` on
  `…\_npx\<hash>\node_modules\@modelcontextprotocol\server\package.json`.
- Transitive ranges resolve at install time: the SDK declares `zod ^4.2.0`, and npx installed 4.6.7.
- `npm-shrinkwrap.json` does not fix it: shipped inside the tarball and pinning zod 4.2.0, npx still
  installed 4.6.7. npm 12.0.0 (2026-07-08) removed shrinkwrap support altogether and its changelog says
  to use `bundleDependencies` to ship a locked tree.

With `bundleDependencies: ["@modelcontextprotocol/server"]`, npx installed the SDK, `core` and zod inside
the package's own `node_modules`, at the locked versions (zod 4.2.0 in the test), and the server answered
`tools/list` with read access on its own folder only.

## Decision

- `@modelcontextprotocol/server` is a dependency at an **exact** version and is listed in
  `bundleDependencies`. Its whole tree (`core`, `zod`) travels inside the published tarball.
- **The publish workflow builds the bundle from the lockfile**: `npm ci --ignore-scripts`, then
  `npm audit signatures`, and only if both pass, `npm pack` / `npm stage publish` (ADR-0005). A failed
  signature check stops the release.
- **Every SDK or zod security fix means a scars release.** Users no longer get dependency fixes on their
  own, because the tree is frozen inside the package. Dependabot or Renovate is configured from day one, in
  the same change that creates `package.json`, so that upstream fixes arrive as PRs.
- **Each bundled package keeps its `LICENSE` and, if it has one, its `NOTICE`** inside the tarball.
  `@modelcontextprotocol/server` and `core` are Apache-2.0 (with code still under MIT during their
  relicensing), which requires the license to travel with redistributed code; zod is MIT. At 2.4.0 none
  of the three ships a `NOTICE`. The publish workflow fails if a bundled package's `LICENSE` is missing
  from the tarball, or if a `NOTICE` present in `node_modules` is missing from it.
- **The README credits the bundled packages** by name, version and license.
- scars has no other runtime dependency. Anything else a future change needs is either bundled under this
  same ADR or justified in a new one.

## Alternatives discarded

- **Ordinary dependency:** the tree resolves at install time, and the read grant would have to cover the
  whole npx `node_modules` (or, on a global install, every globally installed package).
- **Ordinary dependency with `npm-shrinkwrap.json`:** ignored by npx in the spike, and no longer supported
  from npm 12.
- **A bundler producing a single file:** smaller, but it adds a bundler to the supply chain, hides the
  upstream package boundaries, and the licenses have to be carried by hand.
- **Implementing the protocol ourselves:** two protocol eras to keep up with spec changes, for three
  methods, with our own parsing bugs instead of a maintained implementation.

## Consequences

- The package is larger: about 15 MB unpacked across some 840 files at SDK 2.4.0.
- The npm provenance users can check is scars' own: it attests that this repository's workflow built the
  tarball, bundled code included. The upstream attestations are checked by `npm audit signatures` at
  build time, not by the user.
- Releases follow upstream security fixes. A Dependabot or Renovate PR on the SDK or zod is a release
  trigger, not a routine update.
