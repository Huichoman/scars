# 0003. Write entries in a restricted YAML and serve a compiled, hashed bundle

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

The base is written and reviewed by people, one entry at a time, in pull requests. YAML is readable in a
diff, but its full grammar is a risk for untrusted input: aliases allow entity-expansion attacks, implicit
typing turns symptoms like `1.2`, `no` or `on` into numbers and booleans, and custom tags extend what the
parser builds. The server, meanwhile, should parse as little as possible at runtime, and it needs one
artifact whose integrity it can check against a pinned hash (ADR-0006).

What an entry contains and the rules for its text and commands are business rules: they live in
[`docs/specification.md`](../specification.md) §2, not here.

## Decision

- **Source:** one YAML file per entry, `entries/<tool>/<id>.yaml`, in the base repository.
- **Parser:** `yaml` 2.9.1 (eemeli/yaml), at an exact version, used **only at build time** (CI and the
  maintainer's machine), never by the server. It is called with:
  - `schema: 'failsafe'`: every scalar is a string; types come from the schema validation, not from YAML;
  - `maxAliasCount: 0`: anchors and aliases are rejected;
  - `merge: false`, no `customTags`, `strict: true`, `uniqueKeys: true`;
  - one document per file (`parseAllDocuments` must return exactly one);
  - **any warning is treated as an error.**
- **Build:** the build reads every entry, validates it against the entry schema and the rules in the
  specification, and only if every entry passes, writes a single JSON bundle and prints its SHA-256. One
  failing entry means no bundle.
- **Runtime:** the server reads only the bundle. It checks the bundle's hash (ADR-0006), parses it as
  JSON, and validates every entry again against the same schema and rules before serving anything.
- **Queue proposals are JSON**, written by the server, so the server needs no YAML serializer either. The
  review command writes YAML entries using only double-quoted scalars (JSON string syntax, which is valid
  YAML 1.2), so it needs no YAML library to write them.

## Alternatives discarded

- **The server parses the YAML at runtime:** puts the YAML parser on the attack surface of every user, and
  leaves no single artifact to hash.
- **The `core` schema:** implicit typing changes literal symptoms, which are the search key.
- **JSON as the source format:** safe to parse, but poor to review in a diff and to write by hand.
- **`js-yaml`:** it was not evaluated in depth; `yaml` has no dependencies and documents every option this
  ADR relies on.

## Consequences

- The `yaml` package is a development dependency only. It has no provenance attestation on npm, which
  matters less because it never reaches users.
- The schema and rules run twice, in the build and at server start. That costs little and means a
  hand-edited bundle that somehow matched a pinned hash would still be validated.
- Changing an entry needs a build to take effect. That is intended: what is served is exactly what CI
  checked.
