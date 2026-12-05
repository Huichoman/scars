# 0001. Record architecture decisions as ADRs

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

An architecture decision that lives only in a conversation gets lost, and one that is edited after it was
made erases the reason it was made. Months later, we need to know what was decided, why, and what was
discarded.

## Decision

- Every architecture decision is written as an ADR in `docs/adr/`, numbered, in the shape of
  [the template](template.md), and listed in the [index](README.md).
- **An accepted ADR is not edited.** If the decision changes, a new one is written that says which one it
  supersedes, and the old one becomes "superseded by NNNN" —the only change it accepts—.
- The test for whether something is an ADR: *if you changed language, cloud and tools, would it still be
  true?* If it would, it is a business rule and does not go here.

## Alternatives discarded

- **Decisions in the README or in a single document that gets edited:** loses the history and the reason.
- **No record:** every decision gets reopened whenever someone was not there.

## Consequences

Writing an ADR takes minutes and avoids reopening what was decided. `session-close` checks that no
accepted ADR has been edited.
