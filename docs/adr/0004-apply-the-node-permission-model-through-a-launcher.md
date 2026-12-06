# 0004. Apply the Node permission model through a launcher that re-executes the server

**Status:** accepted · **Date:** 2026-12-05 · **Decided by:** José Luis Santiago

## Context

The server must make no network calls, read only its own code and the base, and write only to the queue.
The Node permission model (`--permission`, "Stability: 2 – Stable") enforces this inside the process, but
only from Node 25 does it restrict network: `--allow-net` was added in v25.0.0, and on Node 24.19.0 an
HTTP request under `--permission` succeeded. Node >= 25 is therefore a hard requirement (decided
2026-12-05, no override flag).

The main threat the permission model covers is a **compromised dependency running inside the server**:
code that already executes with whatever the process is allowed to do.

The server is started by an MCP client as `npx @huichoman/scars …`. Asking every user to write
`npx --node-options="--permission --allow-fs-read=…"` with paths that differ per machine, in the npx cache,
leaves the protection to whoever configures it.

Two spikes on 2026-12-05 (Windows 11, Node 26.14.0) established these facts. "Confined" means running
with exactly the server's grants: `--permission`, read on the package folder and the bundle file, write on
the queue folder, and an empty environment.

| Fact | Evidence |
|---|---|
| Without `--allow-net`, network fails, DNS included | `getaddrinfo ERR_ACCESS_DENIED example.com`; `process.permission.has('net') = false` |
| A read grant on the package folder suffices when dependencies are bundled (ADR-0002) | The SDK answered `tools/list` under npx with read on its own folder only |
| Write access without read access can create a file | `writeFileSync(…, { flag: 'wx' })` succeeded; reading it back and listing the folder failed with `ERR_ACCESS_DENIED` |
| `permission.drop('fs.read', base)` works after loading | After the drop, `has = false` and reading the base fails with `ERR_ACCESS_DENIED` |
| A read grant can name a single file | With the grant on `base.json`, it was readable and a sibling file in the same folder was denied |
| Grants match paths as case-sensitive strings on Windows | A lowercase drive letter, other casing or an 8.3 short name are denied; `/` and `\`, a trailing separator and spaces are fine |
| `fs.realpathSync.native` canonicalizes all those forms | `c:\users\…`, `C:\USERS\…`, `C:/…/` and `ALIENW~1` all became `C:\Users\Alienware\dev\scars` |
| A junction inside a granted folder is followed outside the grant | Reading `base\junc\secret.txt` succeeded while reading the target directly was denied |
| `lstat` reports a junction as a symbolic link, but a hard link as a plain file | Junction: `isSymbolicLink=true`. Hard link: `isSymbolicLink=false`, `nlink=2` |
| A confined process cannot create links | `symlinkSync` (junction, `dir`, `file`, relative): `ERR_ACCESS_DENIED fs.symlink API requires full fs.read and fs.write permissions`. `linkSync` from a file outside, and from a queue file to outside: `ERR_ACCESS_DENIED` (read access needed) |
| A confined process cannot copy or move files from outside into the queue | `renameSync`, `copyFileSync`, `cpSync` from outside: `ERR_ACCESS_DENIED` |
| A confined process can create a folder inside the queue | `mkdirSync(queue\sub)`: OK |
| **A confined process writes outside the queue through a junction another process planted in it** | `writeFileSync(queue\pre-junction\planted-c.txt)`: OK; the file appeared in the junction's target |
| **A confined process overwrites a file outside the queue through a hard link another process planted in it** | Flags `w` and `a` on `queue\pre-hardlink`: OK; the outside file became `PWNED-wPWNED-a`. Flag `r+`: `ERR_ACCESS_DENIED` (needs read). Flag `wx`: `EEXIST` |
| `wx` on a slot name that already exists as a junction or a hard link fails | `EEXIST` for both |
| **`wx` on a slot name that is a dangling junction creates an empty folder at the junction's target**, outside the queue | `openSync(…, 'wx')` returned a descriptor whose `fstat` says `isDirectory=true`; the write then failed with `EISDIR`; the target folder now existed. The same happens unconfined, so it is Windows behavior that the permission model does not stop |
| `fstat` works on the server's own descriptor without read access | Own slot: `isFile=true`, `nlink=1`. Dangling junction: `isDirectory=true` |
| Home, the temp folder, the queue and the queue's parent are not readable | For each: `has('fs.read', path) = false`; `readdirSync`: `ERR_ACCESS_DENIED` |
| Every scope in the v26 docs is recognized and denied by default | `net`, `child`, `worker`, `inspector`, `wasi`, `addon`, `ffi`, `openssl.store`: `has() = true` with its `--allow-*` flag, `false` without. `fs`, `fs.read`, `fs.write` without a reference: `false`. The operations fail: `spawnSync`, `new Worker`, `inspector.Session.connect`, `inspector.open`, `new WASI`: `ERR_ACCESS_DENIED`; `process.dlopen`: `ERR_DLOPEN_DISABLED` |
| **`has()` returns `false` for a scope name it does not know** | `has('bogus-scope') = false`. Node 26.14.0 also has `--allow-fs-vfs`, for which `has('fs.vfs')` and `has('vfs')` are `false` even with the flag |
| `process.execArgv` shows every Node flag passed on the command line | An extra `--allow-fs-vfs` or `--allow-fs-read=<data folder>` appeared in it and the server refused |
| `NODE_OPTIONS` widens the child's grants | With `NODE_OPTIONS=--allow-net`, network was allowed; with `--allow-fs-read=*`, `C:\Windows\win.ini` was readable |
| A launcher started under the permission model detects it | With `node --permission …` and with `NODE_OPTIONS="--permission --allow-fs-read=*"`, `process.permission` existed and the launcher refused |
| On Windows, a child started with `env: {}` still receives 11 variables, copied from the parent | `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERDOMAIN`, `USERNAME`, `USERPROFILE`, `WINDIR`. Node adds them; passing a different `PATH` did not change the list |
| The server needs nothing more from the environment | Through the launcher with `env: {}`, the MCP round trip (`initialize`, `search`, `propose`) succeeded and the proposal was written to a slot |

## Decision

The package's `bin` is a **launcher**: a single file with no dependencies, importing only `node:` modules.
It is the only scars code that runs without the permission model, so it does nothing but this:

1. **Refuses Node < 25** with a clear message and a non-zero exit. No override flag.
2. **Refuses to start if it is already running under the permission model** (`process.permission`
   exists), whether through `--permission` or `NODE_OPTIONS`. There is no path that skips the re-execution.
3. **Canonicalizes every path** (package folder, base bundle, queue folder) with `fs.realpathSync.native`,
   and uses only the canonical forms from then on.
4. **Checks before granting:** the base bundle must not be a link; the queue folder must not be a link;
   every entry in the queue must be a plain file (not a link, not a folder) with exactly one hard link
   (`lstat`, `nlink === 1`). Anything else: refuse to start, naming the entry.
5. **Re-executes the server** with `process.execPath` and exactly these flags, passed as an argument array
   (no shell):
   `--permission --allow-fs-read=<package folder> --allow-fs-read=<base bundle> --allow-fs-write=<queue folder>`.
   No other flag.
6. **Starts the child with an explicit, empty environment** (`env: {}`): no variable is copied from the
   launcher's environment by name or by default. On Windows, Node adds the 11 variables listed above; none
   of them is read as a Node option. stdio is inherited.
7. Exits with the child's exit code.

The server, before serving anything, **fails closed** unless all of these hold:

- `process.permission` exists;
- `process.execArgv` is exactly the launcher's four flags, in that order. This catches flags that have no
  `has()` scope, such as `--allow-fs-vfs`, and flags a future Node adds;
- `NODE_OPTIONS` is not set;
- `has(scope)` is `false` for every scope the Node 26 docs list: `fs`, `fs.read`, `fs.write`, `child`,
  `worker`, `net`, `inspector`, `wasi`, `addon`, `ffi`, `openssl.store`;
- `has('fs.write', <base bundle>)` is `false`;
- `has('fs.read', <path>)` is `false` for the queue, the queue's parent folder, the home folder and the
  temp folder.

Then it loads the base (hash check, ADR-0006; validation, ADR-0003) and calls
`process.permission.drop('fs.read', <base bundle>)` before serving.

Because `has()` answers `false` for a name it does not recognize, a test runs each scope name with its
`--allow-*` flag and expects `true`. A scope Node renames or removes then fails that test instead of making
the startup check pass silently.

**Writing a proposal:** the server creates each slot at a flat name directly inside the queue folder,
never at a subpath, with the exclusive flag (`wx`). After creating it, it checks the descriptor with
`fstat`: a regular file with one link. If not, it closes the descriptor, refuses that proposal and every
later one in this process, and says why on stderr.

### Writes that can land outside the queue

The spike found two, and both require **another process to create a link inside the queue while the
server is running**. The launcher refuses links at start, and a confined process cannot create links.

1. A compromised dependency inside the server writes through a junction planted in the queue (to a path
   below it), or through a planted hard link (with the `w` or `a` flag), and the write lands outside.
2. The server's own `wx` on a slot name that is a dangling junction creates an empty folder at the
   junction's target, outside the queue.

**Mitigation:**

- the launcher's checks at every start (step 4), verified in the spike;
- the `fstat` check after creating a slot, which detects case 2 after the fact and stops proposals until
  restart; it does not prevent the empty folder;
- the remainder is accepted as residual risk and listed in [`SECURITY.md`](../../SECURITY.md): its
  precondition is a process of the same OS user creating links in the queue, and such a process can
  already write anywhere that user can.

## Alternatives discarded

- **Document `npx --node-options="--permission …"` for users:** the protection depends on each user's
  configuration, with machine-specific paths into the npx cache.
- **Ship a `node.config.json` and run with `--config-file`:** the grants are machine-specific paths, so a
  static file cannot hold them.
- **No launcher, only a startup check that refuses to run without `--permission`:** safe, but it pushes the
  same per-user configuration onto everyone.
- **If already under the permission model, run without re-executing:** the grants would be whatever the
  user's configuration chose, and the server would have to judge them. Refusing keeps a single path.
- **The parent's environment minus `NODE_OPTIONS`:** any other variable Node reads at startup would still
  reach the server.
- **No write grant for the server; proposals sent over an inherited pipe to the launcher, which writes
  them:** it would remove case 1, since a compromised dependency would have no write access at all. But
  untrusted bytes would then be handled by the unconfined launcher, and the launcher's own `wx` would
  still create the folder in case 2. Discarded for phase 1; reopening it means a new ADR.

## Consequences

- The launcher runs unconfined. It is kept small enough to read in one sitting, and any change to it is
  reviewed as security code.
- A compromised dependency can create a folder inside the queue. The next start then refuses until a person
  removes it: a denial of service that fails closed.
- On Windows the server receives 11 environment variables the launcher did not choose. On Linux and macOS,
  `env: {}` is expected to give an empty environment; that is untested.
- Symbolic links (as opposed to junctions) could not be created on the test machine (`EPERM` without admin
  or Developer Mode). The checks treat them the same way through `lstat`, but that path is untested on
  Windows. The launcher is also untested on Linux and macOS; both are recorded as debt, with a CI matrix as
  the trigger.
- The list of scopes is tied to the Node docs. Raising the pinned Node version (ADR-0007) means reading
  the permission docs again and rerunning the launcher and scope tests.
- The permission model has limits that this ADR does not remove (already-open file descriptors,
  `process._debugProcess`). [`SECURITY.md`](../../SECURITY.md) describes them as residual risk.
- `--allow-net` is itself "Stability: 1.1 – Active development".
