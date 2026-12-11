# Tool stumbles

Tool and stack errors that already cost time once, with what solves them. **Read before starting, not
when you trip**: before a task, the sections for the tools it touches; before pushing a branch, the ones
for git and the secret scan. An hour lost on a command is cheap the first time and expensive the third,
and some stumbles give no warning locally.

**How to search:** by the **literal symptom** —the error message or what shows on screen—. That is why
each entry starts there and not with the explanation.

**How to write an entry:** only once the problem is solved and verified, under its tool, with three
fields and nothing else: symptom, cause, fix. Without narrating the session it happened in: **each entry
reads on its own and can be taken to another project**. The `log-stumble` skill writes it in this shape.

**What does not go here:** architecture decisions (`docs/adr/`), business rules (specification and
tests), and defects in the project's code, which get fixed, not documented.

---

## Node.js permission model

### An HTTP request succeeds under `node --permission`

**Cause:** before Node.js 25 the permission model does not restrict network access; `--allow-net` and the
`net` scope were added in v25.0.0 (seen on 24.19.0).

**Fix:** run on Node.js 25 or newer. Without `--allow-net` the request then fails with
`getaddrinfo ERR_ACCESS_DENIED`, and `process.permission.has('net')` is `false` (verified on 26.14.0).

### `ERR_ACCESS_DENIED` on Windows for a path that is inside `--allow-fs-read` or `--allow-fs-write`

**Cause:** grants are matched as case-sensitive strings, even on Windows. A lowercase drive letter
(`c:\`), different casing or an 8.3 short name (`ALIENW~1`) does not match the granted path. Forward
slashes, a trailing separator and spaces are fine.

**Fix:** canonicalize every path with `fs.realpathSync.native(path)` before building the grant flags, and
use only the canonical form from then on.

### A file outside `--allow-fs-read` or `--allow-fs-write` is read or written through a junction or symbolic link

**Cause:** the permission model checks the path as given and follows links even outside the grants. On
Windows a junction behaves like a symbolic link here, for reads and for writes.

**Fix:** before starting the confined process, refuse granted paths that are links or contain links
(`fs.lstatSync(p).isSymbolicLink()` is `true` for junctions too), and grant single files instead of folders
where possible. A confined process cannot create links itself: `fs.symlink` needs full read and write.

### A process started with `--permission` has network access or reads any file

**Cause:** `NODE_OPTIONS` from the parent's environment adds flags such as `--allow-net`,
`--allow-fs-read=*` or `--allow-child-process` to the child.

**Fix:** start the child with an explicit environment instead of the parent's
(`spawn(process.execPath, args, { env: {} })`), and have the child refuse to run if
`process.env.NODE_OPTIONS` is set.

### `process.permission.has()` returns `false` but the capability is granted

**Cause:** `has()` returns `false` for any scope name it does not recognize (`has('bogus') === false`), and
some flags have no scope at all (`--allow-fs-vfs` in Node 26.14.0). A misspelled or renamed scope, or a flag
without a scope, passes a check that only asks `has()`.

**Fix:** also compare `process.execArgv` with the exact list of expected flags, and keep a test that
starts Node with each `--allow-*` flag and expects `has(scope) === true` for its scope.

### `EISDIR: illegal operation on a directory, write` right after `fs.openSync(path, 'wx')` succeeded, on Windows

**Cause:** `path` is a dangling junction. Opening it with `wx` follows the junction and creates an empty
folder at its target instead of failing with `EEXIST`; the descriptor points to that folder. It happens
with or without the permission model, and `fs.constants.O_NOFOLLOW` does not exist on Windows.

**Fix:** it cannot be prevented through the open itself. Refuse folders that contain links before using
them, and after creating a file check the descriptor (`fs.fstatSync(fd).isFile()`), which works without
read permission, then close and stop if it is not a regular file.

### Writing a file under a write-only grant changes a file outside the granted folder

**Cause:** the file is a hard link to a file elsewhere. `lstat` reports a hard link as a plain file
(`isSymbolicLink() === false`), so a symbolic-link check misses it. Flags `w` and `a` write through it
with write permission alone; `r+` needs read permission; `wx` fails with `EEXIST`.

**Fix:** refuse files whose link count is above one before granting (`fs.lstatSync(p).nlink > 1`), and
check `fs.fstatSync(fd).nlink === 1` on files the process creates.

## Node.js on Windows

### A child started with `env: {}` still has `PATH`, `SYSTEMROOT`, `USERPROFILE` and other variables

**Cause:** on Windows, Node adds 11 variables copied from the parent to every child's environment:
`HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERDOMAIN`,
`USERNAME`, `USERPROFILE`, `WINDIR`. Passing a different value for one of them does not remove the others.

**Fix:** nothing in `child_process` removes them. Do not assume the child's environment is empty on
Windows; check in the child the variables that matter (for example, that `NODE_OPTIONS` is not set).

### `EPERM: operation not permitted, symlink` on Windows

**Cause:** creating a symbolic link on Windows requires administrator rights or Developer Mode, for both
`'dir'` and `'file'` links.

**Fix:** for a directory, create a junction instead: `fs.symlinkSync(target, path, 'junction')` works
without elevation. There is no unprivileged equivalent for a file link.

## npm and npx

### npx installs dependency versions other than those pinned in `npm-shrinkwrap.json`

**Cause:** when npx installs a package into its cache, it does not use the package's
`npm-shrinkwrap.json`, even when the file is included in the tarball. npm 12 removes shrinkwrap support
altogether.

**Fix:** to ship exact dependency versions, list them in `bundleDependencies` so they travel inside the
tarball, pinned to exact versions in `dependencies`.

### `npx` with a path to a `.tgz` on Windows does nothing and prints no error

**Cause:** a Windows path with backslashes is not taken as a package specifier for a local tarball.

**Fix:** pass it as a `file:` specifier with forward slashes and name the binary:
`npx --yes --package="file:C:/path/to/pkg.tgz" -- <bin> <args>`.

## Git Bash

### Backslashes vanish from a Windows path passed through Git Bash (`Cannot find module 'C:\…\pkgserver.mjs'`)

**Cause:** Git Bash treats `\` as an escape character in arguments and inline code, so a path built with
backslashes in `node -e "…"` or inline in a shell command loses its separators.

**Fix:** write the code to a script file, build paths in it with `path.join`, and pass paths to it as
arguments.

## typescript-eslint

### `Promises must be awaited, end with a call to .catch, …` (`@typescript-eslint/no-floating-promises`) on every `describe` and `it` from `node:test`

**Cause:** `describe` and `it` from `node:test` return promises, which the test runner awaits itself; the
type-checked rule cannot know that (seen with typescript-eslint 8.74 and `strictTypeChecked`).

**Fix:** for the test files only, mark them as known-safe calls:
`'@typescript-eslint/no-floating-promises': ['error', { allowForKnownSafeCalls: [{ from: 'package', name: ['describe', 'it'], package: 'node:test' }] }]`.

### `Unnecessary conditional, the types have no overlap` (`@typescript-eslint/no-unnecessary-condition`) on `process.permission !== undefined`

**Cause:** `@types/node` declares `process.permission` as always present, but at runtime it is
`undefined` unless Node was started with `--permission` (seen with `@types/node` 26.6).

**Fix:** widen the type where the check happens:
`(process.permission as typeof process.permission | undefined) !== undefined`.

### `Unnecessary conditional, value is always falsy` (`@typescript-eslint/no-unnecessary-condition`) on a check right after `assert.equal(x.ok, false)`

**Cause:** in `node:assert/strict`, `assert.equal` is an assertion function (`asserts actual is T`), so it
narrows `x`, and a later `x.ok ? … : …` can take only one branch (seen with typescript-eslint 8.74 and
`@types/node` 26.6).

**Fix:** read the failure through a helper that narrows with a plain `if`, and drop the ternary:
`const reasonOf = (r) => { if (r.ok) assert.fail(JSON.stringify(r)); return r.reason; };`.

<!--
## <Tool>

### <The literal symptom: the error message or what you see>

**Cause:** <why it happens>.

**Fix:** <the command or change that solves it, verified>.
-->
