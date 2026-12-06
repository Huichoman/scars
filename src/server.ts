// The server: started only by the launcher, under the permission model (ADR-0004).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { packageRoot, Refusal, REFUSED } from './launcher.js';
import { checkConfinement } from './startup.js';

function parse(argv: readonly string[]): { base: string; queue: string; hash: string } {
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
  if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw new Refusal('--base-sha256 must be 64 hexadecimal characters');
  return { base, queue, hash: hash.toLowerCase() };
}

function start(): void {
  const { base, queue, hash } = parse(process.argv.slice(2));
  // @types/node declares process.permission as always present; it is undefined without --permission.
  const permission = process.permission as typeof process.permission | undefined;
  checkConfinement({
    permission, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS,
    pkg: packageRoot(), base, queue, home: homedir(), tmp: tmpdir(),
  });
  const found = createHash('sha256').update(readFileSync(base)).digest('hex');
  if (found !== hash) throw new Refusal(`base hash mismatch: expected ${hash}, found ${found}`);
  process.permission.drop('fs.read', base);
  if (process.permission.has('fs.read', base)) throw new Refusal('could not drop read access to the base bundle');
  process.stderr.write('scars: ready (startup checks passed; no tools yet)\n');
  // The session lasts as long as the client's stdin. This is also what ends the server when the launcher
  // is killed: on Windows killing a process does not kill its children, and the launcher forwards no
  // signals, but the server holds the client's stdin and sees it close.
  process.stdin.once('end', () => { process.exit(0); });
  process.stdin.resume();
}

try {
  start();
} catch (e) {
  if (!(e instanceof Refusal)) throw e;
  process.stderr.write(`scars: refusing to start: ${e.message}\n`);
  process.exit(REFUSED);
}
