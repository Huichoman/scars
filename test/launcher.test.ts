import assert from 'node:assert/strict';
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { once } from 'node:events';
import { linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkNodeVersion, grantFlags, packageRoot, Refusal, REFUSED } from '../src/launcher.js';
import { type Fixture, launcherArgs, launcherPath, makeFixture, runNode, withoutNodeOptions } from './helpers.js';

describe('launcher: Node version', () => {
  it('refuses Node 24 with the message from the specification', () => {
    assert.throws(() => { checkNodeVersion('v24.19.0'); }, (e: unknown) =>
      e instanceof Refusal && e.message === 'scars needs Node.js 25 or newer (found v24.19.0)');
  });

  it('accepts Node 25 and 26', () => {
    assert.doesNotThrow(() => { checkNodeVersion('v25.0.0'); });
    assert.doesNotThrow(() => { checkNodeVersion('v26.14.0'); });
  });
});

describe('launcher: grants', () => {
  it('grants exactly read on the package and the bundle, and write on the queue', () => {
    assert.deepEqual(grantFlags('P', 'B', 'Q'), [
      '--permission', '--allow-fs-read=P', '--allow-fs-read=B', '--allow-fs-write=Q',
    ]);
  });

  it('takes the package root as the folder holding this package\'s package.json', () => {
    const manifest = JSON.parse(readFileSync(join(packageRoot(), 'package.json'), 'utf8')) as { name?: unknown };
    assert.equal(manifest.name, '@huichoman/scars');
    assert.equal(packageRoot(), realpathSync.native(packageRoot()), 'the package root is not canonical');
  });
});

describe('launcher: start', () => {
  let f: Fixture;
  beforeEach(() => { f = makeFixture(); });
  afterEach(() => { f.cleanup(); });

  it('starts the server under the permission model when everything is in order', () => {
    const r = runNode(launcherPath, launcherArgs(f));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /scars: ready/);
  });

  it('refuses to start when already running under the permission model (--permission)', () => {
    const r = runNode(launcherPath, launcherArgs(f), { nodeFlags: ['--permission', `--allow-fs-read=${packageRoot()}`] });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /already running under the Node permission model/);
  });

  it('refuses to start when already running under the permission model (NODE_OPTIONS)', () => {
    const r = runNode(launcherPath, launcherArgs(f), { env: { ...process.env, NODE_OPTIONS: '--permission --allow-fs-read=*' } });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /already running under the Node permission model/);
  });

  it('gives the server an empty environment: a NODE_OPTIONS in its own does not reach the server', () => {
    // The server refuses to start if NODE_OPTIONS is set, so a clean start proves it was not passed on.
    const r = runNode(launcherPath, launcherArgs(f), { env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=256' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /scars: ready/);
  });

  it('refuses missing or unknown arguments', () => {
    for (const args of [['--base', f.base, '--base-sha256', f.hash], ['--queue', f.queue, '--base-sha256', f.hash], [...launcherArgs(f), '--allow-net']]) {
      const r = runNode(launcherPath, args);
      assert.equal(r.status, REFUSED, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /^scars: refusing to start: /m);
    }
  });

  it('refuses a queue folder that is a link', () => {
    const linked = join(f.root, 'queue-link');
    symlinkSync(f.queue, linked, 'junction');
    const r = runNode(launcherPath, ['--base', f.base, '--base-sha256', f.hash, '--queue', linked]);
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /the queue folder is a link/);
  });

  it('refuses a queue that contains a link', () => {
    symlinkSync(f.outside, join(f.queue, '0001.json'), 'junction');
    const r = runNode(launcherPath, launcherArgs(f));
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /the queue contains a link: 0001\.json/);
  });

  it('refuses a queue that contains a folder', () => {
    mkdirSync(join(f.queue, 'sub'));
    const r = runNode(launcherPath, launcherArgs(f));
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /the queue contains a folder: sub/);
  });

  it('refuses a queue that contains a file with more than one hard link', () => {
    linkSync(join(f.outside, 'victim.txt'), join(f.queue, '0001.json'));
    const r = runNode(launcherPath, launcherArgs(f));
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /the queue contains a file with more than one hard link: 0001\.json/);
  });

  it('accepts a queue holding plain proposal files', () => {
    writeFileSync(join(f.queue, '0001.json'), '{}');
    const r = runNode(launcherPath, launcherArgs(f));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /scars: ready/);
  });

  it('refuses a bundle that is a symbolic link', (t) => {
    const linked = join(f.root, 'base-link.json');
    try {
      symlinkSync(f.base, linked, 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') { t.skip('creating symbolic links needs admin rights or Developer Mode here'); return; }
      throw e;
    }
    const r = runNode(launcherPath, ['--base', linked, '--base-sha256', f.hash, '--queue', f.queue]);
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /the base bundle is a link/);
  });

  it('exits with the server\'s exit code when the server refuses', () => {
    const r = runNode(launcherPath, launcherArgs(f, '0'.repeat(64)), { env: withoutNodeOptions(process.env) });
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /base hash mismatch/);
  });
});

describe('launcher: the server\'s lifetime follows its stdin', () => {
  let f: Fixture;
  beforeEach(() => { f = makeFixture(); });
  afterEach(() => { f.cleanup(); });

  const start = (): ChildProcessByStdio<Writable, null, Readable> =>
    spawn(process.execPath, [launcherPath, ...launcherArgs(f)], { stdio: ['pipe', 'ignore', 'pipe'], env: withoutNodeOptions(process.env) });
  const ready = (stderr: Readable): Promise<void> => new Promise((resolve, reject) => {
    let text = '';
    stderr.on('data', (chunk: Buffer) => { text += chunk.toString(); if (text.includes('scars: ready')) resolve(); });
    stderr.once('end', () => { reject(new Error(`stderr ended before ready: ${text}`)); });
  });
  // The server inherits the stderr pipe, so the pipe ends only when the server, and not just the launcher, is gone.
  const serverGone = (stderr: Readable): Promise<void> => new Promise((resolve) => {
    if (stderr.readableEnded) { resolve(); return; }
    stderr.once('end', () => { resolve(); });
  });

  it('keeps the server running while stdin is open, and ends it when stdin closes', async () => {
    const child = start();
    await ready(child.stderr);
    await delay(1000);
    assert.equal(child.exitCode, null, 'the server exited while its stdin was still open');
    const exited = once(child, 'exit');
    child.stdin.end();
    const [code] = await Promise.race([exited, delay(10_000).then(() => { throw new Error('still running 10 s after stdin closed'); })]) as [number | null];
    assert.equal(code, 0);
  });

  // Whether the server outlives a killed launcher is not something scars controls or relies on: in CI it
  // was gone within a second on Windows, Linux and macOS, for reasons not established. Either way, no
  // server may remain once stdin closes. The diagnostic records what each system does.
  it('leaves no server running once the launcher is killed and stdin closes', async (t) => {
    const child = start();
    await ready(child.stderr);
    const gone = serverGone(child.stderr);
    child.kill();
    await once(child, 'exit');
    const before = await Promise.race([gone.then(() => 'gone'), delay(1000).then(() => 'alive')]);
    t.diagnostic(`${process.platform}: one second after the launcher was killed, the server was ${before}`);
    child.stdin.end();
    const after = await Promise.race([gone.then(() => 'gone'), delay(10_000).then(() => 'alive')]);
    assert.equal(after, 'gone', 'the server was still running 10 s after its stdin closed');
  });
});
