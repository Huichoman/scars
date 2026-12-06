// The compiled bundle the server reads (ADR-0003): {"format": 1, "entries": [ … ]}, every entry valid.
import { type Entry, validateEntry } from './entry.js';
import { Refusal } from './launcher.js';

const FORMAT = 1;

export function parseBundle(bytes: Buffer): Entry[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Refusal('the base bundle is not valid UTF-8');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Refusal(`the base bundle is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Refusal(`the base bundle must be an object with format ${String(FORMAT)}`);
  const record = data as Record<string, unknown>;
  if (record.format !== FORMAT) throw new Refusal(`the base bundle has format ${JSON.stringify(record.format)}; this version reads format ${String(FORMAT)}`);
  for (const key of Object.keys(record)) {
    if (key !== 'format' && key !== 'entries') throw new Refusal(`the base bundle has an unknown field: ${key}`);
  }
  if (!Array.isArray(record.entries)) throw new Refusal('the base bundle has no entries list');
  const seen = new Set<string>();
  record.entries.forEach((value: unknown, index) => {
    const id = (value as { id?: unknown } | null)?.id;
    const name = typeof id === 'string' && id !== '' ? id : `#${String(index + 1)}`;
    const errors = validateEntry(value);
    if (errors.length > 0) throw new Refusal(`entry ${name}: ${errors.join('; ')}`);
    if (seen.has(name)) throw new Refusal(`entry ${name}: duplicated id`);
    seen.add(name);
  });
  return record.entries as Entry[];
}
