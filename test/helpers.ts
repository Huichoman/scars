import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const launcherPath = resolve(here, '..', 'src', 'launcher.js');
export const serverPath = resolve(here, '..', 'src', 'server.js');

export interface Fixture {
  readonly root: string;
  readonly base: string;
  readonly queue: string;
  readonly outside: string;
  readonly hash: string;
  cleanup(): void;
}

export function makeFixture(entries: readonly unknown[] = []): Fixture {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scars-test-')));
  const data = join(root, 'data');
  const queue = join(data, 'queue');
  const outside = join(root, 'outside');
  mkdirSync(queue, { recursive: true });
  mkdirSync(outside);
  const base = join(data, 'base.json');
  const content = JSON.stringify({ format: 1, entries });
  writeFileSync(base, content);
  writeFileSync(join(outside, 'victim.txt'), 'ORIGINAL');
  const hash = createHash('sha256').update(content).digest('hex');
  return { root, base, queue, outside, hash, cleanup: () => { removeTree(root); } };
}

// Removes a tree without following links: a junction or symbolic link is unlinked, never descended into.
export function removeTree(path: string): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) {
    try { rmdirSync(path); } catch { unlinkSync(path); }
  } else if (st.isDirectory()) {
    for (const name of readdirSync(path)) removeTree(join(path, name));
    rmdirSync(path);
  } else {
    unlinkSync(path);
  }
}

export function launcherArgs(f: Fixture, hash = f.hash): string[] {
  return ['--base', f.base, '--base-sha256', hash, '--queue', f.queue];
}

export interface RunOptions {
  readonly nodeFlags?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export function runNode(script: string, args: readonly string[], options: RunOptions = {}): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [...(options.nodeFlags ?? []), script, ...args], {
    encoding: 'utf8',
    input: '',
    env: options.env ?? withoutNodeOptions(process.env),
    timeout: 30_000,
  });
}

export function withoutNodeOptions(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy.NODE_OPTIONS;
  return copy;
}
