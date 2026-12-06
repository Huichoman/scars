# 0005. Publish with npm trusted publishing, stage-only, approved with 2FA

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

A package run with `npx` executes on the user's machine with the user's rights before the permission model
applies (the launcher, ADR-0004, runs unconfined). Whoever can publish `@huichoman/scars` can run code on
every user's machine, so the publishing path is part of the attack surface.

What the npm documentation says (read 2026-12-05):

- Trusted publishing uses OIDC from the CI provider instead of long-lived tokens. It requires npm CLI
  >= 11.5.1 and Node >= 22.14.0. Node 26.14.0 ships npm 11.21.3.
- Publishing through trusted publishing from GitHub Actions generates provenance automatically when the
  repository and the package are both public. This repository is public.
- A trusted publisher can be limited to `npm stage publish`. A staged package becomes public only when a
  maintainer approves it with 2FA (`npm stage approve`, or on npmjs.com). The docs call stage-only plus
  "disallow tokens" "the maximum security posture".
- "Disallow tokens" affects only traditional tokens; trusted publishers keep working.
- A trusted publisher is configured from the package's settings on npmjs.com. A new configuration expires
  if it has not completed a publish within 2 days.
- If a package does not exist yet, staging it publishes a public placeholder version.
- A scoped package needs `--access public` on its first publish.
- Managing dist-tags over OIDC needs npm >= 11.21.0, and is a separate permission.

## Decision

- **One workflow publishes:** `.github/workflows/publish.yml`, triggered by a version tag, running on the
  pinned Node version. Its job has `permissions: id-token: write` and nothing broader than it needs.
- **Every action in `publish.yml` is pinned by its full commit SHA**, with the version it corresponds to in
  a comment (`uses: actions/checkout@<40-character SHA> # vX.Y.Z`). A tag or branch name, which its owner
  can move, is never used. Updates to the pins arrive as reviewed pull requests from the dependency bot
  (ADR-0002).
- **The release tags are protected:** a repository ruleset on the version tags lets only maintainers
  create them, and nobody update or delete them. Since a tag starts the publish, whoever could push or move
  one could start a release from any commit.
- The job runs, in order: `npm ci --ignore-scripts`, the full verification, `npm audit signatures`, the
  bundle checks from ADR-0002, `npm stage publish`. Any failure stops it.
- **The trusted publisher is stage-only:** `npm stage publish` allowed, `npm publish` and `npm dist-tag`
  not allowed.
- **Every release is approved by a maintainer with 2FA** after reviewing the staged tarball. In phase 1 the
  only maintainer is José Luis Santiago, with the npm account `huichoman`.
- **The package's access setting is "Require two-factor authentication and disallow tokens".** No npm
  token for this package exists anywhere, in CI or elsewhere.
- **The first publish** follows whatever the npm docs require when it is carried out, which is still open
  (below). The trusted publisher configuration is created only when the first publish is ready, so it does
  not expire unused.

## Alternatives discarded

- **Trusted publishing allowed to `npm publish` directly:** a compromised workflow or a malicious merged
  change publishes without a person seeing it.
- **A classic token with `--provenance`:** a long-lived secret that can leak, and that the "disallow
  tokens" setting would have to allow.
- **Publishing from a maintainer's machine:** no provenance tied to this repository, and the release
  depends on the state of one laptop.

## Consequences

- No release reaches users without a person approving it with 2FA. The cost is a manual step per release,
  including SDK security releases (ADR-0002).
- Still open: whether a trusted publisher can be configured before the package exists. The docs only imply
  it cannot. If not, the first version is published manually by the maintainer with 2FA and
  `--access public`, or as a staged placeholder, and the trusted publisher is configured right after.
  Recorded as debt, with the first publish as the trigger.
- Depends on the npm account `huichoman` with 2FA, which José Luis Santiago will create (debt, trigger:
  before the first publish).
- The tag ruleset is a repository setting, outside the code: it is created by a repository administrator
  before the first release tag is pushed (debt, depends on José Luis Santiago).
