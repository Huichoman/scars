# 0006. Pin the trusted base hash where the base cannot change it

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

The server serves a compiled bundle of the base (ADR-0003) and checks its SHA-256 before loading it. A hash
proves integrity only if the expected value comes from somewhere an attacker who can change the bundle
cannot also change. A manifest that sits next to the bundle, written by the same process, proves nothing.

In phase 1 the engine is public and the base is private: it lives on the maintainer's machine and in a
private repository, and is not published. In phase 2 a public base will be published.

## Decision

- **Phase 1: the expected hash is pinned in the user's MCP client configuration**, next to the bundle's
  path: `--base <path> --base-sha256 <64 hex characters>`. The server refuses to start if the argument is
  missing or malformed, or if the bundle's hash does not match.
- **Phase 2: the expected hash of each public base release ships inside the published package**, so it
  inherits the trust of the package's npm provenance (ADR-0005). A user who points the server at their own
  base still pins its hash in the configuration as in phase 1.
- **A signed manifest is left for later.** It would let a base be updated without an engine release, at
  the cost of signature verification code and key management. It will be revisited with its own ADR if
  base updates between engine releases become necessary.

## Alternatives discarded

- **A manifest file next to the bundle:** the same write access that changes the bundle changes the
  manifest.
- **No hash, only the permission model:** the permission model stops the server from writing the base, but
  not another process, a sync tool or a mistaken copy from changing it.

## Consequences

- In phase 1, the trust boundary is the MCP configuration file. Anyone who can edit it can already change
  the command the client runs, so pinning the hash there adds no new party to trust.
- Updating the base means updating the pinned hash on purpose. That friction is the point: a base never
  changes under a running configuration without someone deciding it.
- The build prints the bundle's SHA-256 so the maintainer can paste it into the configuration.
