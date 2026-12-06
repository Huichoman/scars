// The server's fail-closed checks before it serves anything (ADR-0004).
import { dirname } from 'node:path';
import { grantFlags, Refusal } from './launcher.js';

export interface Scope { readonly scope: string; readonly grant: readonly string[] }

// Every scope the Node 26 permission docs list for has() and drop(), with the flags that grant it.
// has() answers false for a name it does not know, so a test checks that each one answers true when
// granted, and that every --allow-* flag of the running Node is covered here or in FLAGS_WITHOUT_SCOPE.
export const SCOPES: readonly Scope[] = [
  { scope: 'fs', grant: ['--allow-fs-read=*', '--allow-fs-write=*'] },
  { scope: 'fs.read', grant: ['--allow-fs-read=*'] },
  { scope: 'fs.write', grant: ['--allow-fs-write=*'] },
  { scope: 'child', grant: ['--allow-child-process'] },
  { scope: 'worker', grant: ['--allow-worker'] },
  { scope: 'net', grant: ['--allow-net'] },
  { scope: 'inspector', grant: ['--allow-inspector'] },
  { scope: 'wasi', grant: ['--allow-wasi'] },
  { scope: 'addon', grant: ['--allow-addons'] },
  { scope: 'ffi', grant: ['--allow-ffi'] },
  { scope: 'openssl.store', grant: ['--allow-openssl-store'] },
];

// Flags that has() cannot see. The exact-flags check is what catches them.
export const FLAGS_WITHOUT_SCOPE: readonly string[] = ['--allow-fs-vfs'];

export interface PermissionApi { has(scope: string, reference?: string): boolean }

export interface ConfinementInput {
  readonly permission: PermissionApi | undefined;
  readonly execArgv: readonly string[];
  readonly nodeOptions: string | undefined;
  readonly pkg: string;
  readonly base: string;
  readonly queue: string;
  readonly home: string;
  readonly tmp: string;
}

export function checkConfinement(input: ConfinementInput): void {
  const { permission, base, queue } = input;
  if (permission === undefined) throw new Refusal('not running under the Node permission model');
  const expected = grantFlags(input.pkg, base, queue);
  if (input.execArgv.length !== expected.length || input.execArgv.some((flag, i) => flag !== expected[i])) {
    throw new Refusal(`unexpected Node flags: ${JSON.stringify(input.execArgv)}`);
  }
  if (input.nodeOptions !== undefined) throw new Refusal('NODE_OPTIONS is set');
  for (const { scope } of SCOPES) {
    if (permission.has(scope)) throw new Refusal(`scope ${scope} is granted`);
  }
  if (permission.has('fs.write', base)) throw new Refusal('the base bundle is writable');
  const mustNotRead: readonly [string, string][] = [
    ['the queue', queue], ['the queue\'s parent folder', dirname(queue)], ['the home folder', input.home], ['the temp folder', input.tmp],
  ];
  for (const [label, path] of mustNotRead) {
    if (permission.has('fs.read', path)) throw new Refusal(`${label} is readable: ${path}`);
  }
}
