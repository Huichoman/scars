// The build of docs/specification.md §3: entries/<tool>/<id>.yaml to one JSON bundle (ADR-0003).
// It runs in CI and on the maintainer's machine, never in the published package, which is why it lives
// outside src/: the yaml parser must not reach users.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, type Stats, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isAlias, isNode, parseAllDocuments, visit } from 'yaml';
import { parseBundle } from '../src/bundle.js';
import { type Entry, validateEntry } from '../src/entry.js';

export interface SourceFile { readonly tool: string; readonly name: string; readonly bytes: Uint8Array }

export type Parsed = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly errors: readonly string[] };
export type Compiled = { readonly ok: true; readonly bytes: Buffer; readonly sha256: string } | { readonly ok: false; readonly errors: readonly string[] };
export type Read = { readonly ok: true; readonly files: readonly SourceFile[] } | { readonly ok: false; readonly errors: readonly string[] };

const FORMAT = 1;
const EXTENSION = '.yaml';

// yaml's messages carry a source excerpt after the first line; the first line already has the position.
const firstLine = (message: string): string => message.split('\n', 1)[0] ?? message;

export function parseEntry(bytes: Uint8Array): Parsed {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, errors: ['not valid UTF-8'] };
  }
  const documents = parseAllDocuments(text, { schema: 'failsafe', merge: false, strict: true, uniqueKeys: true });
  const [document] = documents;
  if (documents.length !== 1 || document === undefined) {
    return { ok: false, errors: [`must hold exactly one document, found ${String(documents.length)}`] };
  }
  const errors = [...document.errors, ...document.warnings].map((e) => firstLine(e.message));
  // maxAliasCount: 0 below refuses aliases; anchors are refused here too, so nothing is ever shared.
  visit(document, (_key, node) => {
    if (isAlias(node)) errors.push(`alias *${node.source}: aliases are not allowed`);
    else if (isNode(node) && node.anchor !== undefined) errors.push(`anchor &${node.anchor}: anchors are not allowed`);
  });
  if (errors.length > 0) return { ok: false, errors };
  try {
    return { ok: true, value: document.toJS({ maxAliasCount: 0 }) };
  } catch (e) {
    return { ok: false, errors: [firstLine((e as Error).message)] };
  }
}

// Keys in the order of spec §2.1, so that reordering keys in a YAML file does not change the bundle.
function canonical(entry: Entry): Entry {
  const { id, tool, symptom, cause, fix, commands, trust, updated } = entry;
  return {
    id, tool, symptom, cause, fix,
    ...(commands === undefined ? {} : {
      commands: commands.map((c) => ({ program: c.program, args: c.args.map((a) => (typeof a === 'string' ? a : { placeholder: a.placeholder })) })),
    }),
    trust, updated,
  };
}

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function compile(files: readonly SourceFile[]): Compiled {
  const errors: string[] = [];
  const entries: Entry[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const path = `${file.tool}/${file.name}`;
    const fail = (message: string): void => { errors.push(`${path}: ${message}`); };
    if (!file.name.endsWith(EXTENSION)) { fail(`the file name must end in ${EXTENSION}`); continue; }
    const parsed = parseEntry(file.bytes);
    if (!parsed.ok) { parsed.errors.forEach(fail); continue; }
    const problems = validateEntry(parsed.value);
    if (problems.length > 0) { problems.forEach(fail); continue; }
    const entry = parsed.value as Entry;
    const stem = file.name.slice(0, -EXTENSION.length);
    const before = errors.length;
    if (entry.id !== stem) fail(`id ${entry.id} does not match the file name ${stem}`);
    if (entry.tool !== file.tool) fail(`tool ${entry.tool} does not match the folder ${file.tool}`);
    const other = seen.get(entry.id);
    if (other !== undefined) fail(`duplicated id ${entry.id}, also in ${other}`);
    if (errors.length > before) continue;
    seen.set(entry.id, path);
    entries.push(canonical(entry));
  }
  if (errors.length > 0) return { ok: false, errors };
  entries.sort((a, b) => byCodeUnits(a.tool, b.tool) || byCodeUnits(a.id, b.id));
  const bytes = Buffer.from(JSON.stringify({ format: FORMAT, entries }), 'utf8');
  // The server's own checks, on the exact bytes it will read: a bundle it would refuse is never written.
  try {
    parseBundle(bytes);
  } catch (e) {
    return { ok: false, errors: [`the bundle does not pass the server's checks: ${(e as Error).message}`] };
  }
  return { ok: true, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// The build runs on pull requests from anyone, so it reads nothing through a link: a link in the base
// could put a file from outside the base into the bundle.
export function readEntries(root: string): Read {
  const errors: string[] = [];
  const files: SourceFile[] = [];
  const statOf = (path: string, label: string): Stats | undefined => {
    try {
      return lstatSync(path);
    } catch (e) {
      errors.push(`${label}: cannot read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
      return undefined;
    }
  };
  const rootLabel = basename(root);
  const rootStats = statOf(root, rootLabel);
  if (rootStats === undefined) return { ok: false, errors };
  if (rootStats.isSymbolicLink()) return { ok: false, errors: [`${rootLabel}: is a link; links are not allowed in the base`] };
  if (!rootStats.isDirectory()) return { ok: false, errors: [`${rootLabel}: not a folder`] };
  for (const tool of readdirSync(root).sort(byCodeUnits)) {
    const folder = join(root, tool);
    const stats = statOf(folder, tool);
    if (stats === undefined) continue;
    if (stats.isSymbolicLink()) { errors.push(`${tool}: is a link; links are not allowed in the base`); continue; }
    if (!stats.isDirectory()) { errors.push(`${tool}: not a folder; the entries folder holds one folder per tool`); continue; }
    for (const name of readdirSync(folder).sort(byCodeUnits)) {
      const label = `${tool}/${name}`;
      const path = join(folder, name);
      const fileStats = statOf(path, label);
      if (fileStats === undefined) continue;
      if (fileStats.isSymbolicLink()) errors.push(`${label}: is a link; links are not allowed in the base`);
      else if (fileStats.isDirectory()) errors.push(`${label}: a folder; a tool folder holds only <id>${EXTENSION} files`);
      else if (!fileStats.isFile()) errors.push(`${label}: not a file`);
      else if (!name.endsWith(EXTENSION)) errors.push(`${label}: not a ${EXTENSION} file`);
      else files.push({ tool, name, bytes: readFileSync(path) });
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, files };
}

const USAGE = 2;
const FAILED = 1;

function main(argv: readonly string[]): number {
  let values;
  try {
    ({ values } = parseArgs({ args: [...argv], options: { entries: { type: 'string' }, out: { type: 'string' } }, strict: true, allowPositionals: false }));
  } catch (e) {
    process.stderr.write(`scars-build: ${(e as Error).message}\n`);
    return USAGE;
  }
  const { entries, out } = values;
  if (entries === undefined || out === undefined) {
    process.stderr.write('scars-build: --entries and --out are required: --entries <entries folder> --out <bundle file>\n');
    return USAGE;
  }
  const read = readEntries(entries);
  const compiled = read.ok ? compile(read.files) : read;
  if (!compiled.ok) {
    for (const error of compiled.errors) process.stderr.write(`scars-build: ${error}\n`);
    process.stderr.write(`scars-build: no bundle written (${String(compiled.errors.length)} errors)\n`);
    return FAILED;
  }
  // Written beside the target and then renamed, so an interrupted build never leaves a partial bundle there.
  const partial = `${out}.partial`;
  writeFileSync(partial, compiled.bytes);
  renameSync(partial, out);
  process.stdout.write(`${compiled.sha256}  ${out}\n`);
  return 0;
}

function isEntryPoint(): boolean {
  const invoked = process.argv[1];
  return invoked !== undefined && realpathSync.native(invoked) === realpathSync.native(fileURLToPath(import.meta.url));
}

if (isEntryPoint()) process.exitCode = main(process.argv.slice(2));
