import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile, type Compiled, type Parsed, parseEntry, type Read, readEntries, type SourceFile } from '../build/compile.js';
import { parseBundle } from '../src/bundle.js';
import { validEntry } from './fixtures.js';
import { launcherPath, removeTree, runNode } from './helpers.js';

const compilePath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'compile.js');

const errorsOf = (result: Parsed | Compiled | Read): readonly string[] => {
  if (result.ok) assert.fail(`expected errors, got ${JSON.stringify(result)}`);
  return result.errors;
};
const assertError = (result: Parsed | Compiled | Read, pattern: RegExp): void => {
  const errors = errorsOf(result);
  assert.ok(errors.some((e) => pattern.test(e)), `expected ${String(pattern)}, got ${JSON.stringify(errors)}`);
};

const commands = [{ program: 'node', args: ['--version'] }];
const expected = { ...validEntry, commands };
// The example of spec §2.1, as written there.
const example = [
  'id: "node-permission-network-before-25"',
  'tool: "node"',
  'symptom: "HTTP request succeeds under node --permission"',
  'cause: "Before Node.js 25 the permission model does not restrict network access."',
  'fix: "Use Node.js 25 or newer: network is then denied unless --allow-net is passed."',
  'commands:',
  '  - program: "node"',
  '    args: ["--version"]',
  'trust: "verified"',
  'updated: "2026-12-05"',
  '',
].join('\n');

const yamlOf = (entry: Record<string, unknown>): string =>
  `${Object.entries(entry).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n`;
const source = (tool: string, name: string, text: string): SourceFile => ({ tool, name, bytes: Buffer.from(text, 'utf8') });
const exampleSource = source('node', 'node-permission-network-before-25.yaml', example);

describe('build: parsing one entry under the restrictions of ADR-0003', () => {
  it('parses the example of spec §2.1', () => {
    const parsed = parseEntry(Buffer.from(example));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.deepEqual(parsed.value, expected);
  });

  for (const scalar of ['1.2', 'yes', 'no', 'true', 'null', '~', '0x10', '2026-12-05']) {
    it(`keeps the plain scalar ${scalar} as text (failsafe schema)`, () => {
      const parsed = parseEntry(Buffer.from(`symptom: ${scalar}\n`));
      assert.ok(parsed.ok, JSON.stringify(parsed));
      assert.deepEqual(parsed.value, { symptom: scalar });
    });
  }

  it('rejects an alias', () => { assertError(parseEntry(Buffer.from('cause: &c "x"\nfix: *c\n')), /alias|anchor/i); });
  it('rejects an anchor even when nothing refers to it', () => { assertError(parseEntry(Buffer.from('cause: &c "x"\n')), /anchor/i); });
  it('rejects a duplicated key', () => { assertError(parseEntry(Buffer.from('id: "a"\nid: "b"\n')), /unique/i); });
  it('rejects a file with two documents', () => {
    assertError(parseEntry(Buffer.from('id: "a"\n---\nid: "b"\n')), /exactly one document/);
  });
  it('rejects an empty file', () => { assertError(parseEntry(Buffer.from('')), /exactly one document/); });
  it('rejects a custom tag: a warning is an error', () => { assertError(parseEntry(Buffer.from('symptom: !js/function "x"\n')), /tag/i); });
  it('rejects bytes that are not UTF-8', () => { assertError(parseEntry(Buffer.from([0x69, 0x64, 0x3a, 0x20, 0xff, 0x0a])), /UTF-8/); });
});

describe('build: compiling the base into the bundle (spec §3)', () => {
  it('writes the bundle the server reads, and its SHA-256', () => {
    const compiled = compile([exampleSource]);
    assert.ok(compiled.ok, JSON.stringify(compiled));
    assert.deepEqual(JSON.parse(compiled.bytes.toString('utf8')), { format: 1, entries: [expected] });
    assert.equal(compiled.sha256, createHash('sha256').update(compiled.bytes).digest('hex'));
    assert.deepEqual(parseBundle(compiled.bytes), [expected]);
  });

  it('refuses an id that differs from the file name', () => {
    assertError(compile([source('node', 'other-name.yaml', example)]), /node\/other-name\.yaml: id .*file name/);
  });
  it('refuses a tool that differs from the folder name', () => {
    assertError(compile([source('git', 'node-permission-network-before-25.yaml', example)]), /git\/node-permission-network-before-25\.yaml: tool .*folder/);
  });
  it('refuses trust proposed: an entry in the base is never proposed (spec §2.4)', () => {
    assertError(compile([source('node', `${validEntry.id}.yaml`, yamlOf({ ...validEntry, trust: 'proposed' }))]), /trust/);
  });
  it('refuses a merge key: it is only an unknown field', () => {
    assertError(compile([source('node', `${validEntry.id}.yaml`, `${yamlOf(validEntry)}<<: { fix: "x" }\n`)]), /<<: unknown field/);
  });
  it('refuses an entry that breaks the text rules', () => {
    assertError(compile([source('node', `${validEntry.id}.yaml`, yamlOf({ ...validEntry, fix: 'See https://example.com' }))]), /fix: rule 3/);
  });
  it('refuses the same id in two folders', () => {
    const other = source('git', `${validEntry.id}.yaml`, yamlOf({ ...validEntry, tool: 'git' }));
    assertError(compile([exampleSource, other]), /duplicated id/);
  });
  it('writes no bundle if one entry fails, and names every file that fails', () => {
    const bad = (id: string): SourceFile => source('node', `${id}.yaml`, yamlOf({ ...validEntry, id, cause: '' }));
    const errors = errorsOf(compile([exampleSource, bad('bad-one'), bad('bad-two')]));
    assert.ok(errors.some((e) => e.startsWith('node/bad-one.yaml: ')), JSON.stringify(errors));
    assert.ok(errors.some((e) => e.startsWith('node/bad-two.yaml: ')), JSON.stringify(errors));
    assert.ok(!errors.some((e) => e.includes(validEntry.id)), JSON.stringify(errors));
  });
  it('refuses a file whose name does not end in .yaml', () => {
    assertError(compile([source('node', `${validEntry.id}.yml`, example)]), /\.yaml/);
  });

  it('gives the same bytes whatever the order of files and keys, sorted by tool and then id', () => {
    const git = { ...validEntry, id: 'git-crlf', tool: 'git' };
    const nodeB = { ...validEntry, id: 'b-entry' };
    const files = [exampleSource, source('git', 'git-crlf.yaml', yamlOf(git)), source('node', 'b-entry.yaml', yamlOf(nodeB))];
    const reversedKeys = (entry: Record<string, unknown>): string => yamlOf(Object.fromEntries(Object.entries(entry).reverse()));
    const shuffled = [source('node', 'b-entry.yaml', reversedKeys(nodeB)), source('git', 'git-crlf.yaml', reversedKeys(git)), exampleSource];
    const first = compile(files);
    const second = compile(shuffled);
    assert.ok(first.ok && second.ok, JSON.stringify([first, second]));
    assert.equal(first.bytes.toString('utf8'), second.bytes.toString('utf8'));
    const ids = (JSON.parse(first.bytes.toString('utf8')) as { entries: { id: string }[] }).entries.map((e) => e.id);
    assert.deepEqual(ids, ['git-crlf', 'b-entry', validEntry.id]);
  });
});

describe('build: reading entries/<tool>/<id>.yaml', () => {
  let root: string | undefined;
  afterEach(() => { if (root !== undefined) removeTree(root); root = undefined; });
  const makeEntries = (): string => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scars-build-')));
    const entries = join(root, 'entries');
    mkdirSync(join(entries, 'node'), { recursive: true });
    writeFileSync(join(entries, 'node', `${validEntry.id}.yaml`), example);
    return entries;
  };

  it('reads every entry file with its folder and file name', () => {
    const entries = makeEntries();
    mkdirSync(join(entries, 'git'));
    writeFileSync(join(entries, 'git', 'git-crlf.yaml'), 'id: "git-crlf"\n');
    const read = readEntries(entries);
    assert.ok(read.ok, JSON.stringify(read));
    assert.deepEqual(read.files.map((f) => `${f.tool}/${f.name}`).sort(), ['git/git-crlf.yaml', `node/${validEntry.id}.yaml`]);
    assert.equal(Buffer.from(read.files.find((f) => f.tool === 'node')?.bytes ?? []).toString('utf8'), example);
  });

  it('refuses anything else in the folder, naming each', () => {
    const entries = makeEntries();
    writeFileSync(join(entries, 'README.md'), 'x');
    writeFileSync(join(entries, 'node', 'notes.txt'), 'x');
    mkdirSync(join(entries, 'node', 'nested'));
    const errors = errorsOf(readEntries(entries));
    for (const name of ['README.md', 'node/notes.txt', 'node/nested']) {
      assert.ok(errors.some((e) => e.startsWith(`${name}: `)), `${name}: ${JSON.stringify(errors)}`);
    }
  });

  it('refuses a folder link, which could pull files from outside the base into the bundle', () => {
    const entries = makeEntries();
    const outside = join(root ?? '', 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(entries, 'linked'), 'junction');
    assertError(readEntries(entries), /^linked: .*link/);
  });

  it('refuses a file link', (t) => {
    const entries = makeEntries();
    const outside = join(root ?? '', 'outside.yaml');
    writeFileSync(outside, example);
    try {
      symlinkSync(outside, join(entries, 'node', 'linked.yaml'), 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') { t.skip('creating symbolic links needs admin rights or Developer Mode here'); return; }
      throw e;
    }
    assertError(readEntries(entries), /^node\/linked\.yaml: .*link/);
  });

  it('refuses a missing folder', () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scars-build-')));
    assertError(readEntries(join(root, 'entries')), /^entries: .*ENOENT/);
  });
});

describe('build: the command', () => {
  let root: string | undefined;
  afterEach(() => { if (root !== undefined) removeTree(root); root = undefined; });
  const setUp = (files: Record<string, string>): { entries: string; out: string; queue: string } => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scars-build-')));
    const entries = join(root, 'entries');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(entries, path)), { recursive: true });
      writeFileSync(join(entries, path), text);
    }
    const queue = join(root, 'queue');
    mkdirSync(queue);
    return { entries, out: join(root, 'scars-base.json'), queue };
  };

  it('writes the bundle, prints its SHA-256, and the server starts with that bundle and hash', () => {
    const { entries, out, queue } = setUp({ [`node/${validEntry.id}.yaml`]: example });
    const r = runNode(compilePath, ['--entries', entries, '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(out), `no bundle written; stdout: ${r.stdout}`);
    const hash = createHash('sha256').update(readFileSync(out)).digest('hex');
    assert.equal(r.stdout, `${hash}  ${out}\n`);
    const server = runNode(launcherPath, ['--base', out, '--base-sha256', hash, '--queue', queue]);
    assert.equal(server.status, 0, server.stderr);
    assert.match(server.stderr, /ready \(1 entries\)/);
  });

  it('exits non-zero, names the failing file and writes no bundle when an entry fails', () => {
    const { entries, out } = setUp({ [`node/${validEntry.id}.yaml`]: example, 'node/bad-one.yaml': yamlOf({ ...validEntry, id: 'bad-one', cause: '' }) });
    const r = runNode(compilePath, ['--entries', entries, '--out', out]);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /node\/bad-one\.yaml: cause: empty/);
    assert.equal(r.stdout, '');
    assert.equal(existsSync(out), false);
  });

  it('exits with a usage error without --entries and --out', () => {
    const r = runNode(compilePath, []);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /--entries and --out are required/);
  });
});
