import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { grantFlags, packageRoot, Refusal, REFUSED } from '../src/launcher.js';
import { checkConfinement, type ConfinementInput, FLAGS_WITHOUT_SCOPE, type PermissionApi, SCOPES } from '../src/startup.js';
import { type Fixture, makeFixture, runNode, serverPath } from './helpers.js';

function nodeEval(flags: readonly string[], code: string): string {
  const r = spawnSync(process.execPath, [...flags, '-e', code], { encoding: 'utf8', env: {}, timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

describe('startup: the scope list', () => {
  it('covers every --allow-* flag this Node has, or lists it as having no scope', () => {
    const r = spawnSync(process.execPath, ['--help'], { encoding: 'utf8' });
    const flags = [...new Set(r.stdout.match(/--allow-[a-z-]+/g) ?? [])];
    assert.ok(flags.length > 0, 'no --allow-* flags found in node --help');
    const covered = new Set([...SCOPES.flatMap((s) => s.grant.map((g) => g.split('=')[0])), ...FLAGS_WITHOUT_SCOPE]);
    assert.deepEqual(flags.filter((flag) => !covered.has(flag)), []);
  });

  for (const { scope, grant } of SCOPES) {
    it(`Node recognizes the scope '${scope}': has() is true with ${grant.join(' ')} and false without`, () => {
      const code = `process.stdout.write(String(process.permission.has(${JSON.stringify(scope)})))`;
      assert.equal(nodeEval(['--permission', ...grant], code), 'true');
      assert.equal(nodeEval(['--permission'], code), 'false');
    });
  }
});

describe('startup: confinement rules', () => {
  const pkg = 'P';
  const base = 'D/base.json';
  const queue = 'D/queue';
  const deny: PermissionApi = { has: () => false };
  const valid: ConfinementInput = {
    permission: deny, execArgv: grantFlags(pkg, base, queue), nodeOptions: undefined,
    pkg, base, queue, home: 'H', tmp: 'T',
  };
  const refuses = (input: ConfinementInput, message: RegExp): void => {
    assert.throws(() => { checkConfinement(input); }, (e: unknown) => e instanceof Refusal && message.test(e.message));
  };

  it('accepts the launcher\'s exact grants', () => {
    assert.doesNotThrow(() => { checkConfinement(valid); });
  });

  it('refuses without the permission model', () => {
    refuses({ ...valid, permission: undefined }, /not running under the Node permission model/);
  });

  it('refuses Node flags other than the launcher\'s', () => {
    refuses({ ...valid, execArgv: [...valid.execArgv, '--allow-fs-vfs'] }, /unexpected Node flags/);
    refuses({ ...valid, execArgv: valid.execArgv.slice(0, 3) }, /unexpected Node flags/);
  });

  it('refuses when NODE_OPTIONS is set', () => {
    refuses({ ...valid, nodeOptions: '' }, /NODE_OPTIONS is set/);
  });

  for (const { scope } of SCOPES) {
    it(`refuses when scope '${scope}' is granted`, () => {
      refuses({ ...valid, permission: { has: (s, ref) => s === scope && ref === undefined } }, new RegExp(`scope ${scope.replace('.', '\\.')} is granted`));
    });
  }

  it('refuses a writable bundle', () => {
    refuses({ ...valid, permission: { has: (s, ref) => s === 'fs.write' && ref === base } }, /the base bundle is writable/);
  });

  for (const [label, path] of [['the queue', queue], ['the queue\'s parent folder', dirname(queue)], ['the home folder', 'H'], ['the temp folder', 'T']] as const) {
    it(`refuses when ${label} is readable`, () => {
      refuses({ ...valid, permission: { has: (s, ref) => s === 'fs.read' && ref === path } }, /is readable/);
    });
  }
});

describe('startup: the server process', () => {
  let f: Fixture;
  beforeEach(() => { f = makeFixture(); });
  afterEach(() => { f.cleanup(); });

  const serverArgs = (hash: string): string[] => ['--base', f.base, '--base-sha256', hash, '--queue', f.queue];
  const exact = (): string[] => grantFlags(packageRoot(), f.base, f.queue);

  it('starts with the exact grants and the right hash', () => {
    const r = runNode(serverPath, serverArgs(f.hash), { nodeFlags: exact(), env: {} });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /scars: ready/);
  });

  it('refuses to run without the permission model', () => {
    const r = runNode(serverPath, serverArgs(f.hash), { env: {} });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /not running under the Node permission model/);
  });

  const extras: readonly [string, () => string][] = [
    ['--allow-net', () => '--allow-net'],
    ['--allow-wasi', () => '--allow-wasi'],
    ['--allow-fs-vfs', () => '--allow-fs-vfs'],
    ['read on the queue\'s parent folder', () => `--allow-fs-read=${dirname(f.queue)}`],
  ];
  for (const [label, extra] of extras) {
    it(`refuses an extra grant: ${label}`, () => {
      const r = runNode(serverPath, serverArgs(f.hash), { nodeFlags: [...exact(), extra()], env: {} });
      assert.equal(r.status, REFUSED, r.stderr);
      assert.match(r.stderr, /^scars: refusing to start: /m);
    });
  }

  it('refuses when NODE_OPTIONS is set', () => {
    const r = runNode(serverPath, serverArgs(f.hash), { nodeFlags: exact(), env: { NODE_OPTIONS: '--max-old-space-size=256' } });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /NODE_OPTIONS is set/);
  });

  it('refuses a bundle whose hash differs, printing both hashes', () => {
    const wrong = 'a'.repeat(64);
    const r = runNode(serverPath, serverArgs(wrong), { nodeFlags: exact(), env: {} });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, new RegExp(`base hash mismatch: expected ${wrong}, found ${f.hash}`));
  });

  it('refuses a --base-sha256 that is not 64 hexadecimal characters', () => {
    for (const bad of ['abc', 'g'.repeat(64), `${f.hash}0`]) {
      const r = runNode(serverPath, serverArgs(bad), { nodeFlags: exact(), env: {} });
      assert.equal(r.status, REFUSED, `${bad}: ${r.stderr}`);
      assert.match(r.stderr, /--base-sha256 must be 64 hexadecimal characters/);
    }
  });
});
