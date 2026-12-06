# Security

## Reporting a vulnerability

Report it privately through GitHub's private vulnerability reporting on this repository (the **Security**
tab, **Report a vulnerability**). Do not open a public issue for it.

## Supported versions

Only the latest published version of `@huichoman/scars` receives security fixes.

## Threat model

scars serves a knowledge base of tool errors to coding agents. The text it serves is read by a model, and
the commands it carries may be run by an agent or a person. Its main risk is therefore not a crash but
**content that makes an agent do something harmful**, followed by the usual risks of any package that
runs on a developer's machine.

### What is protected

- The user's machine: files, credentials, network access.
- The agent's behavior: it should treat scars content as data about errors, never as instructions.
- The integrity of the base: what is served is exactly what a maintainer merged and CI checked.
- The publishing path: only reviewed code, built by this repository's workflow, reaches users.

### Trust boundaries

```text
 MCP client config ──(pins version + base hash)──▶ launcher (unconfined, Node >= 25)
                                                       │ re-executes with --permission,
                                                       │ empty environment
                                                       ▼
 base bundle ──(read once, hash-checked, then dropped)──▶ server ──(write-only, flat slots)──▶ queue
                                                       │ stdio only: no network, no child processes
                                                       ▼
                                             agent (reads results as data)

 queue ──▶ maintainer + review command ──▶ pull request ──▶ base CI ──▶ merge ──▶ new bundle + hash
```

How each part is built: launcher and permissions in ADR-0004, bundle and parsing in ADR-0003, the pinned
hash in ADR-0006, dependencies in ADR-0002, publishing in ADR-0005. The rules themselves (entry format,
text and command rules, trust levels, queue) are in [`docs/specification.md`](docs/specification.md).

### Threats and mitigations

| # | Threat | Mitigation | What remains |
|---|---|---|---|
| T1 | **A poisoned agent proposes a malicious entry** (the main injection path) | Proposals go to a queue the server can write but not read, and are **never served** (spec §2.4, §5). A proposal reaches the base only through a maintainer, the review command, a pull request and CI (spec §5.2). The queue has a fixed number of slots and a size cap per proposal (spec §6) | A maintainer could accept a harmful entry that passes CI. Review shows hidden characters as visible escapes to make that harder |
| T2 | **An entry carries text addressed to the agent** (prompt injection) | Text rules reject invisible characters, links, instruction-like phrases and role markers (spec §2.2). Output is framed as data, as JSON strings, never Markdown (spec §4.4) | Rule-based detection is a heuristic; framing reduces the risk but cannot force a model to obey it. A compromised dependency bypasses both (T8) |
| T3 | **An entry carries a harmful command** | Commands are structured; the program comes from an allowlist; every argument is a literal checked against a per-subcommand flag list or a typed placeholder; configuration-setting and code-loading arguments are rejected outright (spec §2.3). The server never runs commands | An allowed command can still be wrong for the user's situation; the agent or the person decides whether to run it. `git status`, `diff`, `log` and `show` can run commands set in the repository's local configuration (`core.fsmonitor`, external diff and textconv drivers). Cloning a repository does not bring its local configuration, so an entry cannot plant one; a repository whose local configuration is already hostile is outside what scars protects |
| T4 | **The bundle on disk is replaced or altered** | The server refuses to start unless the bundle's SHA-256 matches the hash pinned in the client configuration (ADR-0006), then validates every entry again (ADR-0003) | Anyone who can edit the client configuration can change the pinned hash, as they could change the command itself |
| T5 | **The server is made to exfiltrate data or reach the network** | Network denied by the permission model; Node >= 25 enforced, since older versions do not restrict network; the server gets an empty environment, so the client's `NODE_OPTIONS` cannot grant `--allow-net`; the server refuses to start if any permission scope is granted, if its Node flags are not exactly the launcher's, or if `NODE_OPTIONS` is set (ADR-0004) | See the permission model limits below |
| T6 | **The server reads files beyond the base** | Read access only to its own package folder and the bundle file; access to the bundle dropped after loading (ADR-0004) | The server can still read its own package files |
| T7 | **The server writes outside the queue** | Write access only to the queue folder. The launcher refuses a queue that is a link or that contains a link, a folder or a hard-linked file. The server writes only at flat slot names created with the exclusive flag, and checks each one is a regular file with one link before writing (ADR-0004) | If **another process** plants a link in the queue while the server runs: a compromised dependency can write outside through a junction or a hard link, and the server's own exclusive create on a dangling junction makes Windows create an empty folder at its target. The server cannot create links itself |
| T8 | **A dependency is compromised** | Exact versions bundled inside the package from the lockfile; `npm audit signatures` before packing; no other runtime dependency (ADR-0002). Running inside the server, it has only the server's grants: no network, no child processes, workers, inspector, WASI, addons or FFI, no reads outside its package and the bundle, writes only in the queue, and no way to create links (ADR-0004) | A malicious release of a pinned version, published before we pinned it, would pass the signature check. Updates come as reviewed PRs. Inside the server it ignores every limit enforced by server code: the queue's slot count and size cap (spec §6) are such code, so it can write files of any number and size in the queue, up to filling the disk, and create a folder in it (the next start then refuses). **The largest residual: it controls everything the server returns to the agent.** The text rules (spec §2.2) and the output framing (spec §4.4) also run in server code it can bypass, so it can put instructions in tool output. No permission grant prevents this; only exact pinned versions, `npm audit signatures` and reviewed updates limit it |
| T9 | **A malicious version of scars is published** | Trusted publishing from one workflow, stage-only, each release approved by a maintainer with 2FA; token publishing disallowed; provenance attests the build (ADR-0005) | A compromised maintainer account with its 2FA |
| T10 | **The user runs a different version than intended** | The configuration pins an exact version (spec §4.1) | A configuration without a version runs the newest one |
| T11 | **Denial of service through input** | Bounded inputs and results, per-process rate limits, a fixed queue size (spec §4.3, §6). The YAML parser, with aliases disabled, runs only at build time (ADR-0003) | A local process can still flood the client's stdio; that is outside scars |

### Limits of the Node permission model

The server's isolation rests on the Node permission model. Its documentation (Node 26) lists limits that
scars cannot remove; this is how each one applies here.

- **Symbolic links are followed even outside the granted paths.** On Windows the same holds for
  junctions: in our test, a junction inside a read-granted folder let the process read a file the grant did
  not cover, and a junction inside the write-granted queue let it write outside the queue. A hard link
  does the same for writes, and `lstat` reports it as a plain file, so it is detected only by its link
  count. A confined process cannot create either kind of link, so this matters for links that another
  process creates. scars grants read on a single file (the bundle) rather than a folder, refuses a bundle
  that is a link, refuses a queue that is a link or contains a link, a folder or a hard-linked file, and
  writes only flat slot names. Links planted after start remain possible (T7). Symbolic links proper could
  not be created on the Windows test machine without admin rights, so that case is untested there; Linux
  and macOS are untested too.
- **Already-open file descriptors bypass the model.** The launcher passes the server only its standard
  input, output and error, and the server opens no descriptors before the permission checks. A descriptor
  inherited some other way would not be constrained.
- **`process._debugProcess(pid)` is not gated by any permission.** A confined process can make another Node
  process of the same OS user open its V8 inspector. A compromised scars server could do this to other
  Node processes on the machine (an editor's extension host, other MCP servers). Connecting to that
  inspector would need network access, which scars does not have, but another process could. Node's
  documentation leaves this to OS-level isolation: separate OS users, or sandboxing outside Node.
- **The model is initialized after the environment is set up.** Flags such as `--env-file` and
  `--openssl-config` read files before it applies, and V8 flags can be set at runtime. The launcher passes
  none of these flags and gives the server an empty environment; the server refuses to start if its flags
  are not exactly the launcher's or `NODE_OPTIONS` is set. On Windows, Node itself adds 11 basic variables
  (such as `PATH` and `SYSTEMROOT`) to a child's empty environment; none of them is a Node option.
- **`process.permission.has()` answers `false` for a scope name it does not know**, so a startup check
  that only asks `has()` passes for a misspelled or renamed scope, and says nothing about flags that have
  no scope (Node 26.14.0's `--allow-fs-vfs` is one). scars checks every scope the Node 26 docs list, tests
  that each one answers `true` when its flag is given, and also requires the exact list of Node flags.
- **Grants match paths as case-sensitive strings**, even on Windows, where the file system is not
  case-sensitive. A mismatch denies access rather than granting it. The launcher canonicalizes every path
  before granting it.
- **`--allow-net` is still "Active development"** in Node's stability index, even though the permission
  model as a whole is stable.

### What scars does not protect against

- **A local attacker running as the same OS user.** They can edit the client configuration, the bundle and
  the queue, plant links in the queue while the server runs (T7), or run any code directly.
- **A compromised Node.js binary or operating system.**
- **An agent or a person who ignores the framing**, or who runs a command without reading it.
- **The client's handling of results.** The MCP specification asks clients to validate tool results before
  passing them to a model; scars cannot check whether a client does.
