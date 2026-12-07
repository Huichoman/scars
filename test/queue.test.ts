import assert from 'node:assert/strict';
import { existsSync, linkSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LIMITS } from '../src/limits.js';
import { NODE_FILES, Queue, type SlotFiles, type Written } from '../src/queue.js';
import { type Fixture, makeFixture } from './helpers.js';

const slotName = (n: number): string => `${String(n).padStart(4, '0')}.json`;
const bytes = Buffer.from('{"format":1}');
const reasonOf = (result: Written): string => {
  if (result.ok) assert.fail(`expected a refusal, got ${JSON.stringify(result)}`);
  return result.reason;
};

describe('queue: the first free slot receives the proposal (spec §5.1)', () => {
  let f: Fixture | undefined;
  afterEach(() => { f?.cleanup(); f = undefined; });
  const reports: string[] = [];
  const queueOf = (folder: string, files: SlotFiles = NODE_FILES): Queue => new Queue(folder, (m) => { reports.push(m); }, files);

  it('writes to 0001.json in an empty queue', () => {
    f = makeFixture();
    assert.deepEqual(queueOf(f.queue).write(bytes), { ok: true, slot: '0001.json' });
    assert.equal(readFileSync(join(f.queue, '0001.json'), 'utf8'), bytes.toString());
  });

  it('writes to 0004.json when 0001 to 0007 are taken and 0004 was freed', () => {
    f = makeFixture();
    for (const n of [1, 2, 3, 5, 6, 7]) writeFileSync(join(f.queue, slotName(n)), 'TAKEN');
    assert.deepEqual(queueOf(f.queue).write(bytes), { ok: true, slot: '0004.json' });
    assert.equal(readFileSync(join(f.queue, '0005.json'), 'utf8'), 'TAKEN');
  });

  it(`refuses when all queueSlots (${String(LIMITS.queueSlots)}) are taken, and overwrites nothing`, () => {
    f = makeFixture();
    for (let n = 1; n <= LIMITS.queueSlots; n++) writeFileSync(join(f.queue, slotName(n)), 'TAKEN');
    const written = queueOf(f.queue).write(bytes);
    assert.equal(written.ok, false);
    assert.match(reasonOf(written), /queue full/);
    assert.equal(readdirSync(f.queue).length, LIMITS.queueSlots);
    assert.ok(readdirSync(f.queue).every((name) => readFileSync(join(f?.queue ?? '', name), 'utf8') === 'TAKEN'));
  });

  it('skips a slot planted as a hard link to a file outside the queue, and leaves that file alone', () => {
    f = makeFixture();
    const victim = join(f.outside, 'victim.txt');
    linkSync(victim, join(f.queue, '0001.json'));
    assert.deepEqual(queueOf(f.queue).write(bytes), { ok: true, slot: '0002.json' });
    assert.equal(readFileSync(victim, 'utf8'), 'ORIGINAL');
  });

  it('handles a slot planted as a dangling link the way ADR-0004 recorded for this system', () => {
    f = makeFixture();
    const target = join(f.outside, 'made-by-open');
    symlinkSync(target, join(f.queue, '0001.json'), 'junction');
    const queue = queueOf(f.queue);
    const written = queue.write(bytes);
    if (process.platform === 'win32') {
      // Windows follows the junction and creates an empty folder at its target: refuse, and stop.
      assert.equal(written.ok, false, JSON.stringify(written));
      assert.match(reasonOf(written), /not a regular file/);
      assert.equal(queue.write(bytes).ok, false, 'later proposals are refused until restart');
    } else {
      // O_CREAT | O_EXCL fails on any existing link, dangling or not.
      assert.deepEqual(written, { ok: true, slot: '0002.json' });
      assert.equal(existsSync(target), false);
    }
  });
});

describe('queue: the check after creating a slot (spec §5.1, item 4)', () => {
  const opened: number[] = [];
  const closed: number[] = [];
  const fake = (overrides: Partial<SlotFiles>): SlotFiles => ({
    openSync: () => { opened.push(7); return 7; },
    fstatSync: () => ({ isFile: () => true, isDirectory: () => false, nlink: 1 }),
    writeSync: (_fd, _buffer, _offset, length) => length,
    closeSync: (fd) => { closed.push(fd); },
    ...overrides,
  });
  afterEach(() => { opened.length = 0; closed.length = 0; });

  it('refuses a slot that turned out to be a file with more than one link, reports it, and refuses every later proposal', () => {
    const reports: string[] = [];
    const queue = new Queue('q', (m) => { reports.push(m); }, fake({ fstatSync: () => ({ isFile: () => true, isDirectory: () => false, nlink: 2 }) }));
    const first = queue.write(bytes);
    assert.equal(first.ok, false);
    assert.match(reasonOf(first), /not a regular file with a single link/);
    assert.deepEqual(closed, [7], 'the descriptor is closed');
    assert.equal(reports.length, 1);
    assert.match(reports[0] ?? '', /0001\.json/);
    const second = queue.write(bytes);
    assert.equal(second.ok, false);
    assert.match(reasonOf(second), /until the server restarts/);
    assert.deepEqual(opened, [7], 'no slot is opened once proposals are stopped');
  });

  it('writes every byte even when the system writes them in parts', () => {
    const parts: number[] = [];
    const queue = new Queue('q', () => undefined, fake({ writeSync: (_fd, _buffer, offset, length) => { parts.push(offset); return Math.min(length, 5); } }));
    assert.deepEqual(queue.write(bytes), { ok: true, slot: '0001.json' });
    assert.deepEqual(parts, [0, 5, 10]);
    assert.deepEqual(closed, [7]);
  });

  it('says so when a write fails halfway, naming the slot that may hold a partial proposal, and closes it', () => {
    const queue = new Queue('q', () => undefined, fake({ writeSync: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } }));
    const written = queue.write(bytes);
    assert.equal(written.ok, false);
    assert.match(reasonOf(written), /0001\.json.*partial/);
    assert.deepEqual(closed, [7]);
  });

  it('stops at an error other than an existing slot, instead of trying the next slot', () => {
    const queue = new Queue('q', () => undefined, fake({ openSync: () => { opened.push(1); throw Object.assign(new Error('denied'), { code: 'EACCES' }); } }));
    const written = queue.write(bytes);
    assert.equal(written.ok, false);
    assert.match(reasonOf(written), /EACCES/);
    assert.equal(opened.length, 1);
  });
});
