#!/usr/bin/env node
// The only scars code that runs without the Node permission model (ADR-0004). It imports only node:
// modules, checks what it is about to grant, and re-executes the server confined. Review any change to
// this file as security code.
import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const REFUSED = 78;
const MIN_NODE_MAJOR = 25;

export class Refusal extends Error {}

export function checkNodeVersion(version: string): void {
  const major = Number(/^v(\d+)\./.exec(version)?.[1]);
  if (!(major >= MIN_NODE_MAJOR)) {
    throw new Refusal(`scars needs Node.js ${String(MIN_NODE_MAJOR)} or newer (found ${version})`);
  }
}

// This file is compiled to <package>/dist/src/launcher.js.
export function packageRoot(): string {
  return realpathSync.native(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'));
}

export function grantFlags(pkg: string, base: string, queue: string): string[] {
  return ['--permission', `--allow-fs-read=${pkg}`, `--allow-fs-read=${base}`, `--allow-fs-write=${queue}`];
}

interface Arguments { readonly base: string; readonly queue: string; readonly rest: readonly string[] }

function parse(argv: readonly string[]): Arguments {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { base: { type: 'string' }, 'base-sha256': { type: 'string' }, queue: { type: 'string' }, serve: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new Refusal((e as Error).message);
  }
  const { base, queue } = values;
  const hash = values['base-sha256'];
  if (base === undefined || queue === undefined || hash === undefined) {
    throw new Refusal('--base, --base-sha256 and --queue are required');
  }
  return { base, queue, rest: ['--base-sha256', hash, ...(values.serve === undefined ? [] : ['--serve', values.serve])] };
}

// lstat does not follow the last component, and reports a Windows junction as a symbolic link. A hard
// link looks like a plain file, so only its link count gives it away.
function lstatOrRefuse(path: string, what: string): Stats {
  try {
    return lstatSync(path);
  } catch (e) {
    throw new Refusal(`cannot read ${what} at ${path}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
}

function checkBase(base: string): void {
  const st = lstatOrRefuse(base, 'the base bundle');
  if (st.isSymbolicLink()) throw new Refusal('the base bundle is a link');
  if (!st.isFile()) throw new Refusal('the base bundle is not a file');
}

function checkQueue(queue: string): void {
  const st = lstatOrRefuse(queue, 'the queue folder');
  if (st.isSymbolicLink()) throw new Refusal('the queue folder is a link');
  if (!st.isDirectory()) throw new Refusal('the queue is not a folder');
  for (const name of readdirSync(queue)) {
    const entry = lstatSync(join(queue, name));
    if (entry.isSymbolicLink()) throw new Refusal(`the queue contains a link: ${name}`);
    if (entry.isDirectory()) throw new Refusal(`the queue contains a folder: ${name}`);
    if (!entry.isFile()) throw new Refusal(`the queue contains something that is not a file: ${name}`);
    if (entry.nlink !== 1) throw new Refusal(`the queue contains a file with more than one hard link: ${name}`);
  }
}

function main(): void {
  checkNodeVersion(process.version);
  // @types/node declares process.permission as always present; it is undefined without --permission.
  if ((process.permission as typeof process.permission | undefined) !== undefined) {
    throw new Refusal('already running under the Node permission model; start scars without --permission or NODE_OPTIONS');
  }
  const args = parse(process.argv.slice(2));
  checkBase(args.base);
  checkQueue(args.queue);
  // Grants are matched as case-sensitive strings, even on Windows: grant only canonical paths.
  const pkg = packageRoot();
  const base = realpathSync.native(args.base);
  const queue = realpathSync.native(args.queue);
  const child = spawn(
    process.execPath,
    [...grantFlags(pkg, base, queue), join(pkg, 'dist', 'src', 'server.js'), '--base', base, '--queue', queue, ...args.rest],
    // An empty environment, so NODE_OPTIONS or any other variable Node reads cannot widen the grants.
    { env: {}, stdio: 'inherit' },
  );
  child.on('error', (e) => {
    process.stderr.write(`scars: could not start the server: ${e.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code) => { process.exit(code ?? 1); });
}

function isEntryPoint(): boolean {
  const invoked = process.argv[1];
  return invoked !== undefined && realpathSync.native(invoked) === realpathSync.native(fileURLToPath(import.meta.url));
}

if (isEntryPoint()) {
  try {
    main();
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`scars: refusing to start: ${e.message}\n`);
    process.exit(REFUSED);
  }
}
